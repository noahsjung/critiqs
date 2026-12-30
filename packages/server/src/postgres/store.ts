import { AsyncLocalStorage } from "node:async_hooks";
import type { Plan } from "../limits.ts";
import type { ServerRecords, ServerStore, StoredFile } from "../server-store.ts";
import { type Dialect, ID_PATTERN, type MessageRow, newId, type Sql, type SqlParam, sqlServerRecords, sqlStore } from "../sql-store.ts";
import type { Store } from "../store.ts";
import { finish, guard, join, type OpenTransaction } from "../transactions.ts";
import { type PgDriver, type PgQueryClient, serializableTransaction, sqlState } from "./driver.ts";

// Critiqs's server rules on Postgres, for a server that runs as several
// instances, or beside other services, on one database. Every operation runs
// in a serializable transaction on its own connection, retried when another
// transaction's writes conflict with it, so instances never see half of each
// other's work and never claim the same background job twice.

/** Schema version this code writes. Each migration below moves one version forward. */
export const SCHEMA_VERSION = 7;

// The schema version advances in the same transaction as the grants. After that,
// a missing grant can mean revocation, even for a creator who is still a member.
export const BACKFILL_CREATOR_MEMBERSHIPS = `
  INSERT INTO project_memberships (id, organization_id, project_id, user_id, added_by, created_at)
    SELECT 'M_' || pg_catalog.md5(p.id || ':' || p.created_by), p.organization_id, p.id, p.created_by, p.created_by, p.created_at
    FROM projects_with_access p
    JOIN memberships_with_scope m ON m.organization_id = p.organization_id AND m.user_id = p.created_by
    WHERE p.organization_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM critiqs_meta WHERE key = 'schema_version' AND value::integer >= 6)
    ON CONFLICT (project_id, user_id) DO NOTHING
`;

/**
 * The tables match SQLite's at its version 31, so the shared store's queries
 * run unchanged: times and counts are `BIGINT` milliseconds, flags are 0 or
 * 1, and lists and objects are JSON text. Search folds case and accents and
 * splits on punctuation, as SQLite's FTS5 tokenizer does.
 */
export const MIGRATIONS: string[] = [
  String.raw`
  CREATE TABLE users (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT,
    image_url TEXT,
    profile_version BIGINT,
    plan TEXT,
    home_organization_id TEXT,
    role TEXT,
    team_size TEXT
  );
  CREATE INDEX users_by_email ON users (email);
  CREATE TABLE organizations (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    plan TEXT,
    overage_cap TEXT,
    extra_storage_units BIGINT
  );
  CREATE TABLE memberships (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX memberships_by_organization_user ON memberships (organization_id, user_id);
  CREATE INDEX memberships_by_user ON memberships (user_id, seq);
  CREATE INDEX memberships_by_organization_role ON memberships (organization_id, role, seq);
  CREATE TABLE invites (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    invited_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    accepted_at BIGINT
  );
  CREATE INDEX invites_by_organization_email ON invites (organization_id, email);
  CREATE INDEX invites_by_email ON invites (email);
  CREATE TABLE projects (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    tags TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    review_url TEXT,
    organization_id TEXT,
    onboarding TEXT,
    review_access TEXT NOT NULL DEFAULT 'anyone',
    connected_at BIGINT,
    connected_origin TEXT,
    thumbnail_file TEXT,
    thumbnail_at BIGINT,
    thumbnail_source TEXT,
    installs TEXT
  );
  CREATE INDEX projects_by_creator ON projects (created_by, seq);
  CREATE INDEX projects_by_organization ON projects (organization_id, seq);
  CREATE INDEX projects_by_creator_organization ON projects (created_by, organization_id, seq);
  CREATE INDEX projects_by_thumbnail_file ON projects (thumbnail_file);
  CREATE TABLE project_creations (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  CREATE INDEX project_creations_by_user_time ON project_creations (user_id, created_at);
  CREATE TABLE project_addresses (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    address TEXT NOT NULL,
    key TEXT NOT NULL,
    position BIGINT NOT NULL,
    name TEXT,
    hidden INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX project_addresses_by_project ON project_addresses (project_id, position);
  CREATE INDEX project_addresses_by_project_key ON project_addresses (project_id, key);
  CREATE INDEX project_addresses_by_organization_key ON project_addresses (organization_id, key, seq);
  CREATE TABLE opened_projects (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    opened_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX opened_projects_by_user_project ON opened_projects (user_id, project_id);
  CREATE INDEX opened_projects_by_user_time ON opened_projects (user_id, opened_at);
  CREATE TABLE threads (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    anchor TEXT NOT NULL,
    tags TEXT NOT NULL,
    capture TEXT NOT NULL,
    capture_file TEXT,
    created_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    last_message_at BIGINT NOT NULL,
    message_count BIGINT NOT NULL,
    status_changed_by TEXT,
    status_changed_at BIGINT,
    reattachment TEXT,
    edit_count BIGINT NOT NULL DEFAULT 0,
    text_tags TEXT,
    followers_ready INTEGER,
    page_key TEXT,
    made_with TEXT
  );
  CREATE INDEX threads_visible_by_project ON threads (project_id, seq) WHERE status <> 'deleted';
  CREATE INDEX threads_recent_by_project ON threads (project_id, last_message_at) WHERE status <> 'deleted';
  CREATE INDEX threads_by_capture_file ON threads (capture_file);
  CREATE UNIQUE INDEX threads_by_page_key ON threads (page_key) WHERE page_key IS NOT NULL;
  CREATE TABLE messages (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    edited_at BIGINT,
    revision TEXT,
    mentions TEXT,
    project_id TEXT,
    hashtags TEXT,
    via TEXT
  );
  CREATE INDEX messages_by_thread ON messages (thread_id, created_at, seq);
  CREATE INDEX messages_by_project ON messages (project_id, created_at);
  CREATE FUNCTION critiqs_search_vector(body TEXT) RETURNS tsvector
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $$
      SELECT pg_catalog.to_tsvector('pg_catalog.simple'::pg_catalog.regconfig, pg_catalog.lower(pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(pg_catalog.normalize(body, 'NFD'), '[̀-ͯ]', '', 'g'),
        '[!-/:-@\[-\x60{-~]', ' ', 'g')))
    $$;
  CREATE INDEX messages_search ON messages USING GIN (critiqs_search_vector(body));
  CREATE TABLE reactions (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    emoji TEXT NOT NULL
  );
  CREATE INDEX reactions_by_thread ON reactions (thread_id, seq);
  CREATE UNIQUE INDEX reactions_by_message_user_emoji ON reactions (message_id, user_id, emoji);
  CREATE TABLE read_states (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    last_read_at BIGINT NOT NULL,
    manual_unread INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX read_states_by_user_thread ON read_states (user_id, thread_id);
  CREATE TABLE files (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    content_type TEXT,
    size BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    data BYTEA NOT NULL
  );
  CREATE TABLE participants (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_active_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX participants_by_project_user ON participants (project_id, user_id);
  CREATE INDEX participants_by_project_activity ON participants (project_id, last_active_at);
  CREATE TABLE deliveries (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    recipient_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts BIGINT NOT NULL,
    due_at BIGINT NOT NULL,
    claim_token TEXT,
    lease_until BIGINT,
    message TEXT,
    payload TEXT,
    created_at BIGINT NOT NULL,
    finished_at BIGINT,
    reason TEXT
  );
  CREATE INDEX deliveries_by_status_due ON deliveries (status, due_at);
  CREATE INDEX deliveries_by_status_lease ON deliveries (status, lease_until);
  CREATE INDEX deliveries_by_recipient_thread ON deliveries (recipient_id, thread_id, status);
  CREATE INDEX deliveries_by_finished ON deliveries (finished_at);
  CREATE TABLE notifications (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    delivery_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    kind TEXT
  );
  CREATE INDEX notifications_by_delivery ON notifications (delivery_id, seq);
  CREATE TABLE preferences (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL UNIQUE,
    mention_emails INTEGER NOT NULL,
    reply_emails INTEGER,
    muted_projects TEXT NOT NULL
  );
  CREATE TABLE thread_followers (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    since BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX thread_followers_by_thread_user ON thread_followers (thread_id, user_id);
  CREATE INDEX thread_followers_by_thread_seq ON thread_followers (thread_id, seq);
  CREATE TABLE reply_email_jobs (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    position BIGINT NOT NULL,
    stage TEXT NOT NULL,
    cursor TEXT
  );
  CREATE INDEX reply_email_jobs_by_age ON reply_email_jobs (created_at, seq);
  CREATE TABLE usage (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL UNIQUE,
    count BIGINT NOT NULL
  );
  CREATE TABLE usage_members (
    key TEXT NOT NULL,
    member TEXT NOT NULL,
    PRIMARY KEY (key, member)
  );
  CREATE TABLE credit_holds (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    credits BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX credit_holds_by_scope ON credit_holds (scope, expires_at);
  CREATE TABLE plan_alerts (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    month TEXT NOT NULL,
    plan TEXT NOT NULL,
    plan_label TEXT NOT NULL,
    included BIGINT NOT NULL,
    overage TEXT,
    project_id TEXT,
    status TEXT NOT NULL,
    attempts BIGINT NOT NULL,
    due_at BIGINT NOT NULL,
    claim_token TEXT,
    lease_until BIGINT,
    created_at BIGINT NOT NULL,
    finished_at BIGINT,
    reason TEXT
  );
  CREATE UNIQUE INDEX plan_alerts_by_organization_kind_month_plan ON plan_alerts (organization_id, kind, month, plan);
  CREATE INDEX plan_alerts_by_status_due ON plan_alerts (status, due_at);
  CREATE INDEX plan_alerts_by_status_lease ON plan_alerts (status, lease_until);
  CREATE TABLE tags (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    key TEXT NOT NULL,
    label TEXT NOT NULL,
    first_used_at BIGINT NOT NULL,
    last_used_at BIGINT NOT NULL,
    group_ids TEXT NOT NULL,
    grouping TEXT NOT NULL,
    epoch BIGINT NOT NULL,
    attempts BIGINT NOT NULL,
    next_attempt_at BIGINT NOT NULL,
    claim_token TEXT,
    lease_until BIGINT,
    last_error TEXT
  );
  CREATE UNIQUE INDEX tags_by_project_key ON tags (project_id, key);
  CREATE INDEX tags_by_project_used ON tags (project_id, last_used_at);
  CREATE INDEX tags_due ON tags (grouping, next_attempt_at);
  CREATE INDEX tags_due_in_project ON tags (project_id, grouping, next_attempt_at);
  CREATE TABLE tag_groups (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    origin TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX tag_groups_by_name ON tag_groups (project_id, name_key);
  CREATE TABLE thread_tags (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    key TEXT NOT NULL
  );
  CREATE INDEX thread_tags_by_thread ON thread_tags (thread_id);
  CREATE INDEX thread_tags_by_key ON thread_tags (project_id, key, seq);
  CREATE TABLE ai_settings (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL,
    mode TEXT NOT NULL,
    managed_model TEXT,
    provider TEXT,
    model TEXT,
    models TEXT,
    base_url TEXT,
    secret TEXT,
    epoch BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    updated_by TEXT NOT NULL,
    last_test TEXT,
    rule TEXT,
    allowed_models TEXT
  );
  CREATE TABLE personal_ai_settings (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL,
    mode TEXT NOT NULL,
    managed_model TEXT,
    provider TEXT,
    model TEXT,
    models TEXT,
    base_url TEXT,
    secret TEXT,
    epoch BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    last_test TEXT
  );
  CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count BIGINT NOT NULL, expires_at BIGINT NOT NULL);
  CREATE INDEX rate_limits_by_expiry ON rate_limits (expires_at);
  CREATE TABLE developer_sends (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    email TEXT NOT NULL,
    sent_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    reserved_at BIGINT NOT NULL,
    email_number BIGINT NOT NULL,
    attempts TEXT NOT NULL,
    message TEXT,
    resends BIGINT NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX developer_sends_by_project_email ON developer_sends (project_id, email);
  CREATE TABLE email_suppressions (inbox TEXT PRIMARY KEY, created_at BIGINT NOT NULL);
  CREATE TABLE sign_in_attempts (
    key_hash TEXT PRIMARY KEY,
    binding_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    email TEXT,
    generation BIGINT NOT NULL DEFAULT 0,
    code_digest TEXT,
    code_expires_at BIGINT,
    guesses BIGINT NOT NULL DEFAULT 0,
    verified BIGINT NOT NULL DEFAULT 0,
    expires_at BIGINT NOT NULL
  );
  CREATE TABLE sign_in_counters (key TEXT PRIMARY KEY, count BIGINT NOT NULL, expires_at BIGINT NOT NULL);
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    created_at BIGINT NOT NULL,
    ends_at BIGINT NOT NULL
  );
  CREATE INDEX sessions_by_user ON sessions (user_id);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- The version clients poll is the sum of these counts. A change adds one to a bucket in its own transaction, so
  -- the new version and the change commit together; spread over buckets by connection, so changes on different
  -- connections rarely wait on each other. It starts at the current time, as SQLite's does.
  CREATE TABLE change_buckets (bucket SMALLINT PRIMARY KEY, n BIGINT NOT NULL DEFAULT 0);
  INSERT INTO change_buckets (bucket) SELECT pg_catalog.generate_series(0, 63);
  UPDATE change_buckets SET n = (extract(epoch FROM pg_catalog.clock_timestamp()) * 1000)::bigint WHERE bucket = 0;
  `,
  // Project soft deletion: deleted timestamp, actor, and purge deadline, plus indexes for deleted listings, purge queries, and email cancellation.
  `
  ALTER TABLE projects ADD COLUMN deleted_at BIGINT;
  ALTER TABLE projects ADD COLUMN deleted_by TEXT;
  ALTER TABLE projects ADD COLUMN purge_after BIGINT;
  CREATE INDEX projects_by_organization_deleted ON projects (organization_id, deleted_at, seq);
  CREATE INDEX projects_by_creator_deleted ON projects (created_by, deleted_at, seq);
  CREATE INDEX projects_by_purge_after ON projects (purge_after) WHERE purge_after IS NOT NULL;
  CREATE INDEX deliveries_by_project_status ON deliveries (project_id, status);
  CREATE INDEX reply_email_jobs_by_project ON reply_email_jobs (project_id);
  `,
  // Indexes for paginated hard-purge of expired soft-deleted projects across all project-scoped tables.
  `
  CREATE INDEX threads_deleted_by_project ON threads (project_id, seq) WHERE status = 'deleted';
  CREATE INDEX opened_projects_by_project ON opened_projects (project_id);
  CREATE INDEX project_creations_by_project ON project_creations (project_id);
  CREATE INDEX read_states_by_thread ON read_states (thread_id);
  CREATE INDEX plan_alerts_by_project ON plan_alerts (project_id);
  `,
  // Outgoing agent webhooks and project @agent handles: agent mentions on messages, project_agents, webhooks, and webhook_deliveries outbox.
  `
  ALTER TABLE messages ADD COLUMN agent_mentions TEXT;
  CREATE TABLE project_agents (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (project_id, handle)
  );
  CREATE INDEX project_agents_by_project ON project_agents (project_id, handle, seq);
  CREATE TABLE webhooks (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    triggers TEXT NOT NULL,
    secret_id TEXT NOT NULL,
    secret TEXT NOT NULL,
    secret_rotated_at BIGINT NOT NULL,
    created_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE INDEX webhooks_by_project ON webhooks (project_id, created_at, seq);
  CREATE TABLE webhook_deliveries (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL,
    event TEXT NOT NULL,
    thread_id TEXT,
    message_id TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    max_attempts INTEGER NOT NULL,
    due_at BIGINT NOT NULL,
    claim_token TEXT,
    lease_until BIGINT,
    http_status INTEGER,
    response_snippet TEXT,
    error TEXT,
    duration_ms BIGINT,
    payload_json TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    last_attempt_at BIGINT,
    finished_at BIGINT
  );
  CREATE INDEX webhook_deliveries_by_webhook ON webhook_deliveries (webhook_id, created_at DESC, seq DESC);
  CREATE INDEX webhook_deliveries_by_status_due ON webhook_deliveries (status, due_at, seq);
  CREATE INDEX webhook_deliveries_by_status_lease ON webhook_deliveries (status, lease_until, seq);
  CREATE INDEX webhook_deliveries_by_project_status ON webhook_deliveries (project_id, status);
  CREATE INDEX webhook_deliveries_by_finished ON webhook_deliveries (finished_at) WHERE finished_at IS NOT NULL;
  `,
  // Project-wide default Critiqs startup visibility (null means "remember").
  `
  ALTER TABLE projects ADD COLUMN startup_visibility TEXT;
  `,
  // 5 → 6: project-level access scopes, explicit project memberships, and project-scoped invitations.
  `
  -- Servers already running the previous schema never recheck its version.
  -- Retire their table names so they cannot read a restricted project as open
  -- or accept a scoped invitation as organization-wide access.
  ALTER TABLE projects RENAME TO projects_with_access;
  ALTER TABLE memberships RENAME TO memberships_with_scope;
  ALTER TABLE invites RENAME TO invites_with_scope;
  ALTER TABLE memberships_with_scope ADD COLUMN project_scope TEXT NOT NULL DEFAULT 'all';
  ALTER TABLE invites_with_scope ADD COLUMN project_scope TEXT NOT NULL DEFAULT 'all';
  CREATE TABLE project_memberships (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    added_by TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX project_memberships_by_project_user ON project_memberships (project_id, user_id);
  CREATE INDEX project_memberships_by_project ON project_memberships (project_id, seq);
  CREATE INDEX project_memberships_by_organization_user ON project_memberships (organization_id, user_id, seq);
  CREATE INDEX project_memberships_by_user ON project_memberships (user_id, seq);
  CREATE TABLE project_invites (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    email TEXT NOT NULL,
    invited_by TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    accepted_at BIGINT
  );
  CREATE INDEX project_invites_by_project_email ON project_invites (project_id, email);
  CREATE INDEX project_invites_by_project_pending ON project_invites (project_id, accepted_at, seq);
  CREATE INDEX project_invites_by_organization_pending ON project_invites (organization_id, accepted_at, seq);
  CREATE INDEX project_invites_by_email_pending ON project_invites (email, accepted_at, seq);
  ${BACKFILL_CREATOR_MEMBERSHIPS};
  `,
  // Retiring the table name fences running servers that would still accept expired invitations.
  `
  ALTER TABLE project_invites RENAME TO project_invites_with_expiry;
  ALTER TABLE project_invites_with_expiry ADD COLUMN expires_at BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE project_invites_with_expiry ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
  UPDATE project_invites_with_expiry SET expires_at = created_at + 604800000;
  DROP INDEX project_invites_by_project_pending;
  DROP INDEX project_invites_by_organization_pending;
  DROP INDEX project_invites_by_email_pending;
  CREATE INDEX project_invites_by_project_pending ON project_invites_with_expiry (project_id, accepted_at, expires_at, seq);
  CREATE INDEX project_invites_by_organization_pending ON project_invites_with_expiry (organization_id, accepted_at, expires_at, seq);
  CREATE INDEX project_invites_by_email_pending ON project_invites_with_expiry (email, accepted_at, expires_at, seq);
  `,
];

/** Identifies a Postgres schema name in SQL. */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * The search path for Critiqs's statements: its schema, then temporary tables. Named last, temporary tables can't
 * stand in for Critiqs's own; left out, Postgres would look in them first, such as an app's on a shared connection.
 */
function searchPath(schema: string): string {
  return `${quoteIdent(schema)}, pg_temp`;
}

/** The schema Critiqs's tables live in unless a store names another. */
export const DEFAULT_SCHEMA = "critiqs";

/**
 * Creates or upgrades Critiqs's tables in `schema`, creating the schema when
 * missing, in one transaction that holds an advisory lock, so servers starting
 * together never migrate twice. Refuses a database written by a newer Critiqs.
 */
export async function migrate(driver: PgDriver, schema = DEFAULT_SCHEMA): Promise<void> {
  await driver.transaction(async (client) => {
    // Each statement sees what committed before it, even where the database's default isolation is stricter, so a
    // server that waited for the lock sees the schema the server before it created.
    await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    // Verify the driver returns BIGINT columns as numbers (on Bun 1.4.2, Bun.SQL needs `{ bigint: true }`).
    const [probe] = await client.query<{ one: unknown }>("SELECT 1::bigint AS one");
    if (typeof probe?.one !== "number") {
      throw new Error(
        "Critiqs's Postgres driver must return BIGINT columns as numbers. With Bun.SQL, pass `new Bun.SQL({ url, bigint: true })` to `bunPgDriver`, or pass the URL directly to `createCritiqsHandler`.",
      );
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`critiqs:migrate:${schema}`]);
    // Created only when missing, so a schema made ahead of time needs no right to create schemas.
    const [exists] = await client.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [schema]);
    if (exists === undefined) await client.query(`CREATE SCHEMA ${quoteIdent(schema)}`);
    await client.query(`SET LOCAL search_path TO ${searchPath(schema)}`);
    await client.query("CREATE TABLE IF NOT EXISTS critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const [row] = await client.query<{ value: string }>("SELECT value FROM critiqs_meta WHERE key = 'schema_version'");
    const version = row === undefined ? 0 : Number(row.value);
    if (version > SCHEMA_VERSION) {
      throw new Error(`This Critiqs database uses schema version ${version}; upgrade Critiqs to read it.`);
    }
    for (let next = version; next < SCHEMA_VERSION; next++) await client.query(MIGRATIONS[next]!);
    if (version < SCHEMA_VERSION) {
      await client.query(
        "INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        [String(SCHEMA_VERSION)],
      );
    }
  });
}

/** Options for a Postgres store. */
export interface PostgresOptions {
  /** Critiqs Cloud's plans, to limit usage, as on SQLite; a self-hosted deployment has none. */
  plans?: Record<string, Plan>;
  /**
   * The schema holding Critiqs's tables, created when missing; `critiqs` when
   * left out. Its own schema lets Critiqs share a database with the app, whose
   * tables may have the same names (`users`, `projects`, `sessions`).
   */
  schema?: string;
}

interface Transaction extends OpenTransaction {
  sql: Sql;
  /** The store and records as this transaction's operation sees them. */
  store: Store;
  records: ServerRecords;
}

/**
 * Error codes after which an operation runs again from the start: a
 * serialization failure or a deadlock. A duplicate key that a concurrent
 * transaction inserted after this one looked for it is a serialization
 * failure too; any other fails the same way every time, so it isn't retried.
 */
const RETRY = new Set(["40001", "40P01"]);
const ATTEMPTS = 16;

/** `?` parameters as Postgres's `$1`, `$2`, …, leaving quoted text and identifiers alone. */
export function numberParameters(query: string): string {
  let n = 0;
  return query.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\?/g, (match) => (match === "?" ? `$${++n}` : match));
}

/** Search for Postgres: the GIN index over each message's words, folded as `critiqs_search_vector` folds them. */
const dialect: Dialect = {
  searchMessages: async (sql, projectId, words, limit) => {
    const query = searchQuery(words);
    if (query === null) return [];
    return await sql.all<MessageRow>(
      `SELECT * FROM messages
       WHERE project_id = ? AND critiqs_search_vector(body) @@ to_tsquery('simple', ?)
       ORDER BY ts_rank(critiqs_search_vector(body), to_tsquery('simple', ?)) DESC, seq LIMIT ?`,
      [projectId, query, query, limit],
    );
  },
};

/**
 * A `tsquery` matching any of `terms`: each word, or the start of a word; a
 * term with spaces is a phrase, as written. Terms are reduced to letters and
 * digits, so search syntax in them is only text. Null when no term has a word.
 */
export function searchQuery(terms: string[]): string | null {
  const parts = terms.flatMap((term) => {
    const words = term
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu);
    if (words === null) return [];
    const prefix = /\s/.test(term) ? "" : ":*";
    return [`(${words.map((word, index) => `'${word}'${index === words.length - 1 ? prefix : ""}`).join(" <-> ")})`];
  });
  return parts.length === 0 ? null : parts.join(" | ");
}

/**
 * Postgres text can't hold the NUL character, which SQLite and Convex store,
 * such as in a name someone typed. Text is stored with NUL as U+E000 then
 * "0", and U+E000 itself doubled, and read back as it was written.
 */
const ESCAPE = "\uE000";
const NEEDS_ESCAPE = /[\u0000\uE000]/;
const TO_ESCAPE = /[\u0000\uE000]/g;
const ESCAPED = /\uE000([\s\S])/g;
export const storedText = (text: string) => (NEEDS_ESCAPE.test(text) ? text.replace(TO_ESCAPE, (char) => (char === "\u0000" ? `${ESCAPE}0` : `${ESCAPE}${ESCAPE}`)) : text);
export const readText = (text: string) => (text.includes(ESCAPE) ? text.replace(ESCAPED, (_, char: string) => (char === "0" ? "\u0000" : ESCAPE)) : text);

/**
 * A transaction's connection, as the shared store's queries. A query that
 * conflicted with another transaction marks the attempt for a retry, even if
 * the operation catches its error: Postgres refuses the rest of the attempt.
 */
function connectionSql(client: PgQueryClient, attempt: { conflicted: boolean }): Sql {
  const query = async <T>(text: string, params: SqlParam[] = []) => {
    try {
      const rows = await client.query<Record<string, unknown>>(
        numberParameters(text),
        params.map((param) => (typeof param === "string" ? storedText(param) : param)),
      );
      for (const row of rows) for (const [column, value] of Object.entries(row)) if (typeof value === "string") row[column] = readText(value);
      return rows as T[];
    } catch (error) {
      if (RETRY.has(sqlState(error) ?? "")) attempt.conflicted = true;
      throw error;
    }
  };
  return {
    run: async (text, params) => void (await query(text, params)),
    get: async <T>(text: string, params?: SqlParam[]) => (await query<T>(text, params))[0],
    all: (text, params) => query(text, params),
  };
}

/** A Postgres database holding Critiqs's data, shared safely by any number of servers. */
export class PostgresStore implements ServerStore {
  private readonly active = new AsyncLocalStorage<Transaction>();
  private migrated: Promise<void> | null = null;
  private readonly schema: string;
  /** The table whose counts add up to the version clients poll, named in the store's schema. */
  private readonly changeBuckets: string;

  constructor(
    private readonly driver: PgDriver,
    private readonly options: PostgresOptions = {},
  ) {
    this.schema = options.schema ?? DEFAULT_SCHEMA;
    this.changeBuckets = `${quoteIdent(this.schema)}.change_buckets`;
  }

  /** A store on `driver`, once its schema is created or upgraded. */
  static async open(driver: PgDriver, options: PostgresOptions = {}): Promise<PostgresStore> {
    const store = new PostgresStore(driver, options);
    await store.migrate();
    return store;
  }

  /** Creates or upgrades the schema once; every transaction waits for it. */
  migrate(): Promise<void> {
    this.migrated ??= migrate(this.driver, this.schema).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  /**
   * Runs one operation in its own serializable transaction on one connection;
   * a thrown error rolls back everything it wrote. When another transaction's
   * writes conflict with it, it rolls back and runs again from the start, so
   * operations must only read and write the store. Called from within an
   * operation, it joins that operation's transaction, which must await it. A
   * store kept after its transaction ended refuses every call.
   */
  transaction<T>(operation: (store: Store) => Promise<T>): Promise<T> {
    return this.run((transaction) => operation(transaction.store));
  }

  /** Runs work on the HTTP server's own records beside the store, in one transaction. */
  withServer<T>(work: (records: ServerRecords, store: Store) => Promise<T>): Promise<T> {
    return this.run((transaction) => work(transaction.records, transaction.store));
  }

  private async run<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    const current = this.active.getStore();
    if (current?.open === true) return await join(current, () => work(current));
    await this.migrate();
    for (let attempt = 1; ; attempt++) {
      const state = { conflicted: false };
      try {
        return await serializableTransaction(this.driver, async (client) => {
          await client.query(`SET LOCAL search_path TO ${searchPath(this.schema)}`);
          const sql = connectionSql(client, state);
          const innerStore = sqlStore(sql, dialect, this.options);
          const transaction: Transaction = { open: true, joined: [], sql, store: undefined!, records: undefined! };
          transaction.store = guard(innerStore, () => transaction.open);
          transaction.records = guard(sqlServerRecords(sql, innerStore), () => transaction.open);
          return await this.active.run(transaction, () => finish(transaction, () => work(transaction)));
        });
      } catch (error) {
        const retry = state.conflicted || RETRY.has(sqlState(error) ?? "");
        if (!retry || attempt >= ATTEMPTS) throw error;
        // Wait a little, longer each time, so conflicting servers don't collide again at once.
        await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(200, 5 * 2 ** attempt)));
      }
    }
  }

  /** Stores an uploaded file and returns its ID. */
  saveFile(data: Uint8Array, contentType: string | null): Promise<string> {
    return this.run(async (transaction) => {
      const id = newId("files");
      await transaction.sql.run("INSERT INTO files (id, content_type, size, created_at, data) VALUES (?, ?, ?, ?, ?)", [
        id,
        contentType,
        data.byteLength,
        Date.now(),
        data,
      ]);
      return id;
    });
  }

  /** A stored file's bytes and type, or null when there is none; read in the current transaction, or its own. */
  async readFile(fileId: string): Promise<StoredFile | null> {
    if (!ID_PATTERN.test(fileId)) return null;
    return await this.run(async (transaction) => {
      const row = await transaction.sql.get<{ data: Uint8Array; content_type: string | null }>("SELECT data, content_type FROM files WHERE id = ?", [fileId]);
      return row === undefined ? null : { data: row.data, contentType: row.content_type };
    });
  }

  /**
   * The version clients poll: the sum of the change counts every server on this database adds to. A change's count
   * is hidden until the change commits, then seen with it, so a poller never sees a version ahead of the data.
   */
  async readVersion(): Promise<number> {
    await this.migrate();
    const [row] = await this.driver.query<{ version: number }>(`SELECT COALESCE(sum(n), 0)::bigint AS version FROM ${this.changeBuckets}`);
    return row!.version;
  }

  /**
   * Adds one to the version, in the current transaction or one of its own, so the change and the new version
   * commit or roll back together. Each connection counts in a bucket of its own, chosen by its process ID. The row
   * is found through its key, as an upsert always does, so a serializable transaction locks that row alone, not the
   * whole table a scan would, and only changes on connections that share a bucket conflict over it.
   */
  async bumpVersion(): Promise<void> {
    await this.run((transaction) =>
      transaction.sql.run(
        "INSERT INTO change_buckets AS b (bucket, n) VALUES (abs(mod(pg_backend_pid(), 64)), 1) ON CONFLICT (bucket) DO UPDATE SET n = b.n + 1",
      ),
    );
  }

  /** Closes the driver's connections, when it opened them itself. */
  async close(): Promise<void> {
    await this.driver.close?.();
  }
}
