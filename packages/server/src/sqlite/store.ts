import { AsyncLocalStorage } from "node:async_hooks";
import { type Anchor, MAX_PROJECT_NAME_LENGTH, shortenProjectName, tagKey } from "@critiqs/core";
import type { Store, TextTag } from "../store.ts";
import type { ServerRecords, ServerStore, StoredFile } from "../server-store.ts";
import { connectionFromThread } from "../onboarding.ts";
import { type Dialect, ID_PATTERN, type MessageRow, newId, type Sql, sqlServerRecords, sqlStore } from "../sql-store.ts";
import { backfillHashtags, STARTER_GROUPS, groupNameKey, threadTags, updateTextTags } from "../tags.ts";
import { finish, guard, join, type OpenTransaction } from "../transactions.ts";
import type { Plan } from "../limits.ts";
import type { SqlDriver } from "./driver.ts";

export { ID_PATTERN, PREFIX } from "../sql-store.ts";

// Critiqs's server rules on SQLite, for a server running inside the host app.
// One file holds a deployment's feedback; every operation runs in a
// transaction, and operations on one database run one at a time.

/** Schema version this code writes. Each migration below moves one version forward. */
export const SCHEMA_VERSION = 31;

// The schema version advances in the same transaction as the grants. After that,
// a missing grant can mean revocation, even for a creator who is still a member.
export const BACKFILL_CREATOR_MEMBERSHIPS = `
  INSERT OR IGNORE INTO project_memberships (id, organization_id, project_id, user_id, added_by, created_at)
    SELECT 'M_' || lower(hex(randomblob(16))), p.organization_id, p.id, p.created_by, p.created_by, p.created_at
    FROM projects_with_access p
    JOIN memberships_with_scope m ON m.organization_id = p.organization_id AND m.user_id = p.created_by
    WHERE p.organization_id IS NOT NULL AND (SELECT user_version FROM pragma_user_version) < 30;
`;

/** A migration: SQL, or a step that needs code, such as reading hashtags from existing messages. */
type Migration = string | ((sql: SqlDriver) => void);

export const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE users (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT,
    image_url TEXT,
    profile_version INTEGER
  );
  CREATE TABLE projects (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    tags TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX projects_by_creator ON projects (created_by, seq);
  CREATE TABLE threads (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    anchor TEXT NOT NULL,
    tags TEXT NOT NULL,
    capture TEXT NOT NULL,
    capture_file TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_message_at INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    status_changed_by TEXT,
    status_changed_at INTEGER,
    reattachment TEXT
  );
  CREATE INDEX threads_visible_by_project ON threads (project_id, seq) WHERE status != 'deleted';
  CREATE INDEX threads_by_capture_file ON threads (capture_file);
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    revision TEXT
  );
  CREATE INDEX messages_by_thread ON messages (thread_id, created_at, seq);
  CREATE TABLE reactions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    emoji TEXT NOT NULL
  );
  CREATE INDEX reactions_by_thread ON reactions (thread_id, seq);
  CREATE UNIQUE INDEX reactions_by_message_user_emoji ON reactions (message_id, user_id, emoji);
  CREATE TABLE read_states (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    last_read_at INTEGER NOT NULL,
    manual_unread INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX read_states_by_user_thread ON read_states (user_id, thread_id);
  CREATE TABLE files (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    content_type TEXT,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  `,
  `
  ALTER TABLE projects ADD COLUMN review_url TEXT;
  ALTER TABLE messages ADD COLUMN mentions TEXT;
  CREATE TABLE participants (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_active_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX participants_by_project_user ON participants (project_id, user_id);
  CREATE INDEX participants_by_project_activity ON participants (project_id, last_active_at);
  CREATE TABLE deliveries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    recipient_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    claim_token TEXT,
    lease_until INTEGER,
    message TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    reason TEXT
  );
  CREATE INDEX deliveries_by_status_due ON deliveries (status, due_at);
  CREATE INDEX deliveries_by_status_lease ON deliveries (status, lease_until);
  CREATE INDEX deliveries_by_recipient_thread ON deliveries (recipient_id, thread_id, status);
  CREATE INDEX deliveries_by_finished ON deliveries (finished_at);
  CREATE TABLE notifications (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    delivery_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX notifications_by_delivery ON notifications (delivery_id, seq);
  CREATE TABLE preferences (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL UNIQUE,
    mention_emails INTEGER NOT NULL,
    muted_projects TEXT NOT NULL
  );
  -- Everyone who already commented can be mentioned: their latest message in each project.
  INSERT INTO participants (id, project_id, user_id, last_active_at)
    SELECT 'a_' || lower(hex(randomblob(16))), threads.project_id, messages.author_id, max(messages.created_at)
    FROM messages JOIN threads ON threads.id = messages.thread_id
    GROUP BY threads.project_id, messages.author_id;
  `,
  `
  ALTER TABLE users ADD COLUMN plan TEXT;
  CREATE TABLE usage (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL UNIQUE,
    count INTEGER NOT NULL
  );
  CREATE TABLE usage_members (
    key TEXT NOT NULL,
    member TEXT NOT NULL,
    PRIMARY KEY (key, member)
  );
  `,
  // Sign-in for a server in the host app: email-code attempts, counters that
  // limit codes sent, sessions held in cookies, and generated secrets.
  `
  CREATE TABLE sign_in_attempts (
    key_hash TEXT PRIMARY KEY,
    binding_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    email TEXT,
    generation INTEGER NOT NULL DEFAULT 0,
    code_digest TEXT,
    code_expires_at INTEGER,
    guesses INTEGER NOT NULL DEFAULT 0,
    verified INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE sign_in_counters (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_by_user ON sessions (user_id);
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX users_by_email ON users (email);
  `,
  // Prepared mention emails are stored as files; edits are counted so a
  // discussion read in pages can tell it changed meanwhile.
  `
  ALTER TABLE threads ADD COLUMN edit_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deliveries ADD COLUMN payload TEXT;
  `,
  // Hashtags derived from messages, the tag registry and shared groups,
  // thread-to-tag records and full-text search for search, AI settings, and
  // short-window counters. Existing explicit tags and messages are kept and
  // their hashtags read once.
  (sql) => {
    sql.exec(`
      ALTER TABLE messages ADD COLUMN project_id TEXT;
      ALTER TABLE messages ADD COLUMN hashtags TEXT;
      ALTER TABLE threads ADD COLUMN text_tags TEXT;
      CREATE INDEX threads_recent_by_project ON threads (project_id, last_message_at) WHERE status != 'deleted';
      CREATE INDEX messages_by_project ON messages (project_id, created_at);
      CREATE TABLE tags (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        first_used_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        group_ids TEXT NOT NULL,
        grouping TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL,
        claim_token TEXT,
        lease_until INTEGER,
        last_error TEXT
      );
      CREATE UNIQUE INDEX tags_by_project_key ON tags (project_id, key);
      CREATE INDEX tags_by_project_used ON tags (project_id, last_used_at);
      CREATE INDEX tags_due ON tags (grouping, next_attempt_at);
      CREATE INDEX tags_due_in_project ON tags (project_id, grouping, next_attempt_at);
      CREATE TABLE tag_groups (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX tag_groups_by_name ON tag_groups (project_id, name_key);
      CREATE TABLE thread_tags (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        key TEXT NOT NULL
      );
      CREATE INDEX thread_tags_by_thread ON thread_tags (thread_id);
      CREATE INDEX thread_tags_by_key ON thread_tags (project_id, key, seq);
      CREATE TABLE ai_settings (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL,
        mode TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        base_url TEXT,
        secret TEXT,
        epoch INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        updated_by TEXT NOT NULL,
        last_test TEXT
      );
      CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE INDEX rate_limits_by_expiry ON rate_limits (expires_at);
      UPDATE messages SET project_id = (SELECT project_id FROM threads WHERE threads.id = messages.thread_id);
    `);
    // Full-text search when this SQLite has FTS5 (Bun's, Node's, and better-sqlite3 do); otherwise search scans with LIKE.
    try {
      sql.exec(`
        CREATE VIRTUAL TABLE message_search USING fts5(body, content='messages', content_rowid='seq', tokenize='unicode61 remove_diacritics 2');
        CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
          INSERT INTO message_search (rowid, body) VALUES (new.seq, new.body);
        END;
        CREATE TRIGGER messages_search_delete AFTER DELETE ON messages BEGIN
          INSERT INTO message_search (message_search, rowid, body) VALUES ('delete', old.seq, old.body);
        END;
        CREATE TRIGGER messages_search_update AFTER UPDATE OF body ON messages BEGIN
          INSERT INTO message_search (message_search, rowid, body) VALUES ('delete', old.seq, old.body);
          INSERT INTO message_search (rowid, body) VALUES (new.seq, new.body);
        END;
        INSERT INTO message_search (message_search) VALUES ('rebuild');
      `);
    } catch {}
    backfillTags(sql);
  },
  // 6 → 7: reply emails and replies written by coding agents. Older threads
  // learn who is in them from their discussion, in the background, at their first reply.
  `
  ALTER TABLE threads ADD COLUMN followers_ready INTEGER;
  ALTER TABLE messages ADD COLUMN via TEXT;
  ALTER TABLE notifications ADD COLUMN kind TEXT;
  ALTER TABLE preferences ADD COLUMN reply_emails INTEGER;
  CREATE TABLE thread_followers (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    since INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX thread_followers_by_thread_user ON thread_followers (thread_id, user_id);
  CREATE INDEX thread_followers_by_thread_seq ON thread_followers (thread_id, seq);
  CREATE TABLE reply_email_jobs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    position INTEGER NOT NULL,
    stage TEXT NOT NULL,
    cursor TEXT
  );
  `,
  // Personal AI connections, and a project's AI usage rule and models.
  `
  ALTER TABLE ai_settings ADD COLUMN rule TEXT;
  ALTER TABLE ai_settings ADD COLUMN managed_model TEXT;
  ALTER TABLE ai_settings ADD COLUMN models TEXT;
  ALTER TABLE ai_settings ADD COLUMN allowed_models TEXT;
  CREATE TABLE personal_ai_settings (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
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
    epoch INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_test TEXT
  );
  `,
  // Organizations: everyone who set up projects or had a plan gets a home
  // organization, as its admin, holding their projects, plan, and project count.
  (sql) => {
    sql.exec(`
      CREATE TABLE organizations (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        plan TEXT,
        overage_cap TEXT,
        extra_storage_units INTEGER
      );
      CREATE TABLE memberships (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        organization_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX memberships_by_organization_user ON memberships (organization_id, user_id);
      CREATE INDEX memberships_by_user ON memberships (user_id, seq);
      CREATE TABLE invites (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        organization_id TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL,
        invited_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        accepted_at INTEGER
      );
      CREATE INDEX invites_by_organization_email ON invites (organization_id, email);
      CREATE INDEX invites_by_email ON invites (email);
      ALTER TABLE projects ADD COLUMN organization_id TEXT;
      CREATE INDEX projects_by_organization ON projects (organization_id, seq);
      ALTER TABLE users ADD COLUMN home_organization_id TEXT;
    `);
    sql.run(
      `INSERT INTO organizations (id, name, created_by, created_at, plan)
       SELECT 'o_' || lower(hex(randomblob(16))), COALESCE(NULLIF(trim(name), ''), NULLIF(email, ''), 'Critiqs') || '''s organization', id, ?, plan
       FROM users WHERE plan IS NOT NULL OR EXISTS (SELECT 1 FROM projects WHERE projects.created_by = users.id) ORDER BY seq`,
      [Date.now()],
    );
    sql.exec(`
      UPDATE users SET home_organization_id = (SELECT id FROM organizations WHERE organizations.created_by = users.id);
      INSERT INTO memberships (id, organization_id, user_id, role, created_at)
        SELECT 'b_' || lower(hex(randomblob(16))), id, created_by, 'admin', created_at FROM organizations ORDER BY seq;
      UPDATE projects SET organization_id = (SELECT home_organization_id FROM users WHERE users.id = projects.created_by);
      INSERT INTO usage (id, key, count)
        SELECT 'c_' || lower(hex(randomblob(16))), 'projects:' || users.home_organization_id || substr(usage.key, 10 + length(users.id)), usage.count
        FROM usage JOIN users ON users.id = substr(usage.key, 10, instr(substr(usage.key, 10), ':') - 1)
        WHERE usage.key LIKE 'projects:%' AND users.home_organization_id IS NOT NULL;
    `);
  },
  // Plans: alert emails to an organization's admins about its Critiqs AI
  // credits, and images counted per organization, starting with what its
  // projects already store.
  `
  CREATE TABLE plan_alerts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    month TEXT NOT NULL,
    plan TEXT NOT NULL,
    plan_label TEXT NOT NULL,
    included INTEGER NOT NULL,
    overage TEXT,
    project_id TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    claim_token TEXT,
    lease_until INTEGER,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    reason TEXT
  );
  CREATE UNIQUE INDEX plan_alerts_by_organization_kind_month_plan ON plan_alerts (organization_id, kind, month, plan);
  CREATE INDEX plan_alerts_by_status_due ON plan_alerts (status, due_at);
  CREATE INDEX plan_alerts_by_status_lease ON plan_alerts (status, lease_until);
  CREATE INDEX memberships_by_organization_role ON memberships (organization_id, role, seq);
  INSERT INTO usage (id, key, count)
    SELECT 'c_' || lower(hex(randomblob(16))), 'captureBytes:' || projects.organization_id || ':total', SUM(usage.count)
    FROM usage JOIN projects ON usage.key = 'captureBytes:' || projects.id || ':total'
    WHERE projects.organization_id IS NOT NULL
    GROUP BY projects.organization_id;
  `,
  `
  CREATE TABLE IF NOT EXISTS credit_holds (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    credits INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS credit_holds_by_scope ON credit_holds (scope, expires_at);
  `,
  // Onboarding's answers: about the person, and about each project created in it.
  `
  ALTER TABLE users ADD COLUMN role TEXT;
  ALTER TABLE users ADD COLUMN team_size TEXT;
  ALTER TABLE projects ADD COLUMN onboarding TEXT;
  `,
  // Developer setup emails: one record per project and developer address,
  // with its email's attempts as JSON, and the inboxes that reported
  // Critiqs's email as unwanted.
  `
  CREATE TABLE developer_sends (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    email TEXT NOT NULL,
    sent_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    reserved_at INTEGER NOT NULL,
    email_number INTEGER NOT NULL,
    attempts TEXT NOT NULL,
    message TEXT
  );
  CREATE UNIQUE INDEX developer_sends_by_project_email ON developer_sends (project_id, email);
  CREATE TABLE email_suppressions (inbox TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
  `,
  // Who can review a project: anyone who signs in, as before, unless its owners limit it to its organization.
  `
  ALTER TABLE projects ADD COLUMN review_access TEXT NOT NULL DEFAULT 'anyone';
  `,
  // Thread pages: the key in a thread page's link. Older threads get one when first shared.
  `
  ALTER TABLE threads ADD COLUMN page_key TEXT;
  CREATE UNIQUE INDEX threads_by_page_key ON threads (page_key) WHERE page_key IS NOT NULL;
  `,
  // Address lists, and the projects each person opened, for the browser extension's project lookup.
  `
  CREATE TABLE project_addresses (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    address TEXT NOT NULL,
    key TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  CREATE INDEX project_addresses_by_project ON project_addresses (project_id, position);
  CREATE INDEX project_addresses_by_project_key ON project_addresses (project_id, key);
  CREATE INDEX project_addresses_by_organization_key ON project_addresses (organization_id, key, seq);
  CREATE TABLE opened_projects (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    opened_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX opened_projects_by_user_project ON opened_projects (user_id, project_id);
  CREATE INDEX opened_projects_by_user_time ON opened_projects (user_id, opened_at);
  `,
  // Projects created with an idempotency key, so a retried create returns the same project.
  `
  CREATE TABLE project_creations (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  CREATE INDEX project_creations_by_user_time ON project_creations (user_id, created_at);
  CREATE INDEX projects_by_creator_organization ON projects (created_by, organization_id, seq);
  `,
  shortenLongProjectNames,
  addConnections,
  // How many times each developer was sent the setup steps again.
  `
  ALTER TABLE developer_sends ADD COLUMN resends INTEGER NOT NULL DEFAULT 0;
  `,
  // How each thread was left: with an install or with the browser extension; null on threads from before.
  `
  ALTER TABLE threads ADD COLUMN made_with TEXT;
  `,
  // Sites: the name owners give an address on a project's list, and whether Open review leaves it out.
  `
  ALTER TABLE project_addresses ADD COLUMN name TEXT;
  ALTER TABLE project_addresses ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  `,
  // Thumbnails: a picture of each project's landing page, as a stored file, and when it was saved.
  `
  ALTER TABLE projects ADD COLUMN thumbnail_file TEXT;
  ALTER TABLE projects ADD COLUMN thumbnail_at INTEGER;
  CREATE INDEX projects_by_thumbnail_file ON projects (thumbnail_file);
  `,
  // Installs per site: when Critiqs last loaded on each of a project's sites, as JSON ([{ site, at }]).
  `
  ALTER TABLE projects ADD COLUMN installs TEXT;
  `,
  // Custom thumbnails: where each project's thumbnail came from, 'auto' or 'custom'; null on those saved before, all automatic.
  `
  ALTER TABLE projects ADD COLUMN thumbnail_source TEXT;
  `,
  // Project soft deletion: deleted timestamp, actor, and purge deadline, plus indexes for deleted listings, purge queries, and email cancellation.
  `
  ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
  ALTER TABLE projects ADD COLUMN deleted_by TEXT;
  ALTER TABLE projects ADD COLUMN purge_after INTEGER;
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
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (project_id, handle)
  );
  CREATE INDEX project_agents_by_project ON project_agents (project_id, handle, seq);
  CREATE TABLE webhooks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    triggers TEXT NOT NULL,
    secret_id TEXT NOT NULL,
    secret TEXT NOT NULL,
    secret_rotated_at INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX webhooks_by_project ON webhooks (project_id, created_at, seq);
  CREATE TABLE webhook_deliveries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL,
    event TEXT NOT NULL,
    thread_id TEXT,
    message_id TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    max_attempts INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    claim_token TEXT,
    lease_until INTEGER,
    http_status INTEGER,
    response_snippet TEXT,
    error TEXT,
    duration_ms INTEGER,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_attempt_at INTEGER,
    finished_at INTEGER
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
  // 29 → 30: project-level access scopes, explicit project memberships, and project-scoped invitations.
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
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    added_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX project_memberships_by_project_user ON project_memberships (project_id, user_id);
  CREATE INDEX project_memberships_by_project ON project_memberships (project_id, seq);
  CREATE INDEX project_memberships_by_organization_user ON project_memberships (organization_id, user_id, seq);
  CREATE INDEX project_memberships_by_user ON project_memberships (user_id, seq);
  CREATE TABLE project_invites (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    email TEXT NOT NULL,
    invited_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    accepted_at INTEGER
  );
  CREATE INDEX project_invites_by_project_email ON project_invites (project_id, email);
  CREATE INDEX project_invites_by_project_pending ON project_invites (project_id, accepted_at, seq);
  CREATE INDEX project_invites_by_organization_pending ON project_invites (organization_id, accepted_at, seq);
  CREATE INDEX project_invites_by_email_pending ON project_invites (email, accepted_at, seq);
  ${BACKFILL_CREATOR_MEMBERSHIPS}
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

/**
 * When Critiqs last loaded with each project's ID at its own address, and on
 * which origin, for onboarding's Connected (migration 19). A project that
 * already has threads was installed: each was left with Critiqs on the page,
 * since nothing else could make one before this version. It starts connected
 * at its first thread, on that thread's page's origin, in one pass over the
 * threads (SQLite takes a bare column from the row `MIN` picks), reading
 * each first thread's anchor on its own. A stored
 * anchor whose page can't be read still connects the project, with no origin,
 * so no row can stop the upgrade.
 */
function addConnections(sql: SqlDriver): void {
  sql.exec("ALTER TABLE projects ADD COLUMN connected_at INTEGER");
  sql.exec("ALTER TABLE projects ADD COLUMN connected_origin TEXT");
  // Each project's first thread by ID only, then its anchor one at a time, so memory doesn't hold every anchor at once.
  const firsts = sql.all<{ project_id: string; created_at: number; id: string }>("SELECT project_id, MIN(created_at) AS created_at, id FROM threads GROUP BY project_id");
  for (const first of firsts) {
    const anchor = sql.get<{ anchor: string }>("SELECT anchor FROM threads WHERE id = ?", [first.id])?.anchor ?? "";
    const { at, origin } = connectionFromThread({ createdAt: first.created_at, pageUrl: storedPageUrl(anchor) });
    sql.run("UPDATE projects SET connected_at = ?, connected_origin = ? WHERE id = ? AND connected_at IS NULL", [at, origin, first.project_id]);
  }
}

/** The page address a stored anchor names, or "" when it names none or can't be read. */
function storedPageUrl(anchor: string): string {
  try {
    const url = (JSON.parse(anchor) as Partial<Anchor> | null)?.evidence?.url;
    return typeof url === "string" ? url : "";
  } catch {
    return "";
  }
}

/**
 * Shortens project names from before the length limit to fit it
 * (`shortenProjectName`, migration 18). Names are found and read as stored
 * bytes, in the database's text encoding, because SQLite's `length` and some
 * drivers stop at a NUL character; a name's bytes are never fewer than its
 * code units. A few names are read at a time, since each may be large.
 */
function shortenLongProjectNames(sql: SqlDriver): void {
  const encoding = sql.get<{ encoding: string }>("PRAGMA encoding")?.encoding.toLowerCase() ?? "utf-8";
  const decoder = new TextDecoder(encoding);
  let after = 0;
  for (;;) {
    const rows = sql.all<{ seq: number; id: string; name: Uint8Array }>(
      "SELECT seq, id, CAST(name AS BLOB) AS name FROM projects WHERE seq > ? AND length(CAST(name AS BLOB)) > ? ORDER BY seq LIMIT 16",
      [after, MAX_PROJECT_NAME_LENGTH],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      after = row.seq;
      const name = decoder.decode(row.name);
      const shortened = shortenProjectName(name);
      if (shortened !== name) sql.run("UPDATE projects SET name = ? WHERE id = ?", [shortened, row.id]);
    }
  }
}

/**
 * Reads hashtags from every existing message, a batch at a time, and records
 * each thread's tags (explicit and written) in the registry and thread-tag
 * records. Part of migration 6, in its transaction.
 */
function backfillTags(sql: SqlDriver): void {
  const textTags = new Map<string, TextTag[]>();
  let after = 0;
  for (;;) {
    const rows = sql.all<{ seq: number; id: string; thread_id: string; body: string }>(
      "SELECT seq, id, thread_id, body FROM messages WHERE seq > ? ORDER BY seq LIMIT 500",
      [after],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      const hashtags = backfillHashtags(row.body);
      sql.run("UPDATE messages SET hashtags = ? WHERE id = ?", [JSON.stringify(hashtags), row.id]);
      if (hashtags.length > 0) textTags.set(row.thread_id, updateTextTags(textTags.get(row.thread_id), [], hashtags, true));
      after = row.seq;
    }
  }
  const groups = new Map<string, string>();
  const groupFor = (projectId: string, name: string, now: number) => {
    const nameKey = groupNameKey(name);
    const known = `${projectId}:${nameKey}`;
    if (groups.has(known)) return groups.get(known)!;
    const existing = sql.get<{ id: string }>("SELECT id FROM tag_groups WHERE project_id = ? AND name_key = ?", [projectId, nameKey]);
    const id = existing?.id ?? newId("tagGroups");
    if (existing === undefined) {
      sql.run("INSERT INTO tag_groups (id, project_id, name, name_key, origin, created_at, updated_at) VALUES (?, ?, ?, ?, 'starter', ?, ?)", [
        id, projectId, name, nameKey, now, now,
      ]);
    }
    groups.set(known, id);
    return id;
  };
  let threadAfter = 0;
  for (;;) {
    const threads = sql.all<{ seq: number; id: string; project_id: string; tags: string; created_at: number; last_message_at: number }>(
      "SELECT seq, id, project_id, tags, created_at, last_message_at FROM threads WHERE seq > ? ORDER BY seq LIMIT 500",
      [threadAfter],
    );
    if (threads.length === 0) break;
    for (const thread of threads) {
      threadAfter = thread.seq;
      const written = textTags.get(thread.id) ?? [];
      sql.run("UPDATE threads SET text_tags = ? WHERE id = ?", [JSON.stringify(written), thread.id]);
      const labels = threadTags({ tags: JSON.parse(thread.tags) as string[], textTags: written });
      for (const label of labels) {
        const key = tagKey(label);
        sql.run("INSERT INTO thread_tags (id, project_id, thread_id, key) VALUES (?, ?, ?, ?)", [newId("threadTags"), thread.project_id, thread.id, key]);
        const known = sql.get<{ id: string; last_used_at: number }>("SELECT id, last_used_at FROM tags WHERE project_id = ? AND key = ?", [thread.project_id, key]);
        if (known !== undefined) {
          if (known.last_used_at < thread.last_message_at) sql.run("UPDATE tags SET last_used_at = ? WHERE id = ?", [thread.last_message_at, known.id]);
          continue;
        }
        const starter = STARTER_GROUPS.find((group) => group.keys.includes(key));
        const groupIds = starter === undefined ? [] : [groupFor(thread.project_id, starter.name, thread.created_at)];
        sql.run(
          `INSERT INTO tags (id, project_id, key, label, first_used_at, last_used_at, group_ids, grouping, epoch, attempts, next_attempt_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
          [newId("tags"), thread.project_id, key, label, thread.created_at, thread.last_message_at, JSON.stringify(groupIds), starter === undefined ? "pending" : "starter", thread.created_at],
        );
      }
    }
  }
}

/** Creates or upgrades the schema. Refuses a database written by a newer Critiqs. */
export function migrate(sql: SqlDriver): void {
  sql.exec("PRAGMA journal_mode = WAL");
  sql.exec("PRAGMA foreign_keys = ON");
  const version = sql.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
  if (version > SCHEMA_VERSION) {
    throw new Error(`This Critiqs database uses schema version ${version}; upgrade Critiqs to read it.`);
  }
  for (let next = version; next < SCHEMA_VERSION; next++) {
    sql.exec("BEGIN IMMEDIATE");
    try {
      const migration = MIGRATIONS[next]!;
      if (typeof migration === "string") sql.exec(migration);
      else migration(sql);
      sql.exec(`PRAGMA user_version = ${next + 1}`);
      sql.exec("COMMIT");
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  }
}
/**
 * Options for a SQLite store. A self-hosted deployment has no plans; give
 * `plans` only to limit usage, for example in tests of Critiqs Cloud's rules.
 */
export interface SqliteOptions {
  plans?: Record<string, Plan>;
}

interface Transaction extends OpenTransaction {
  /** The store and records as this transaction's operation sees them. */
  store: Store;
  records: ServerRecords;
}

/** The settings key holding the version clients poll. */
const VERSION_KEY = "revision";

/** A SQLite database holding Critiqs's data, with one transaction at a time. */
export class SqliteStore implements ServerStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly store: Store;
  private readonly records: ServerRecords;
  private readonly closeOwned: (() => void) | null;
  private closed = false;
  private closing: Promise<void> | null = null;
  /**
   * The operation whose transaction is open, seen from work it starts. Work
   * that outlives its operation, such as a timer it set, sees it closed.
   */
  private readonly active = new AsyncLocalStorage<Transaction>();

  constructor(
    private readonly sql: SqlDriver,
    options: SqliteOptions = {},
    closeOwned?: () => void,
  ) {
    this.closeOwned = closeOwned ?? null;
    migrate(sql);
    const db = asyncSql(sql);
    this.store = sqlStore(db, sqliteDialect(sql), options);
    this.records = sqlServerRecords(db, this.store);
  }

  /**
   * Runs one operation in its own transaction; a thrown error rolls back
   * everything it wrote. Called from within an operation, it joins that
   * operation's transaction rather than waiting behind it. The operation must
   * await the work it joins: if it finishes while joined work is still
   * running, or joined work failed, the whole transaction rolls back. A store
   * used after its transaction ended refuses every call, so late work can
   * never write outside a transaction.
   */
  transaction<T>(operation: (store: Store) => Promise<T>): Promise<T> {
    return this.run((transaction) => operation(transaction.store));
  }

  /** Runs work on the HTTP server's own records beside the store, in one transaction. */
  withServer<T>(work: (records: ServerRecords, store: Store) => Promise<T>): Promise<T> {
    return this.run((transaction) => work(transaction.records, transaction.store));
  }

  /**
   * Runs work that needs SQL beyond Critiqs's store in its own transaction
   * alongside the store; or joins the current one.
   */
  withSql<T>(work: (sql: SqlDriver, store: Store) => Promise<T> | T): Promise<T> {
    return this.transaction(async (store) => await work(this.sql, store));
  }

  private run<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    const current = this.active.getStore();
    if (current?.open === true) return join(current, () => work(current));
    if (this.closed) return Promise.reject(new Error("This Critiqs store is closed."));
    const transaction: Transaction = { open: true, joined: [], store: this.store, records: this.records };
    transaction.store = guard(this.store, () => transaction.open);
    transaction.records = guard(this.records, () => transaction.open);
    const run = () =>
      this.active.run(transaction, async () => {
        this.sql.exec("BEGIN IMMEDIATE");
        try {
          const result = await finish(transaction, () => work(transaction));
          this.sql.exec("COMMIT");
          return result;
        } catch (error) {
          // SQLite may already have ended a failed transaction.
          try {
            this.sql.exec("ROLLBACK");
          } catch {}
          throw error;
        }
      });
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Stores an uploaded file and returns its ID. */
  saveFile(data: Uint8Array, contentType: string | null): Promise<string> {
    return this.transaction(async () => {
      if (this.active.getStore()?.open !== true) throw new Error("This Critiqs store's transaction has ended.");
      const id = newId("files");
      this.sql.run("INSERT INTO files (id, content_type, size, created_at, data) VALUES (?, ?, ?, ?, ?)", [
        id,
        contentType,
        data.byteLength,
        Date.now(),
        data,
      ]);
      return id;
    });
  }

  /** A stored file's bytes and type, or null when there is none. */
  readFile(fileId: string): StoredFile | null {
    if (this.closed && this.active.getStore()?.open !== true) throw new Error("This Critiqs store is closed.");
    if (!ID_PATTERN.test(fileId)) return null;
    const row = this.sql.get<{ data: Uint8Array; content_type: string | null }>(
      "SELECT data, content_type FROM files WHERE id = ?",
      [fileId],
    );
    return row === undefined ? null : { data: row.data, contentType: row.content_type };
  }

  /**
   * The version clients poll, kept in the database so every server on it shares it; starts at the current time.
   * Runs as a queued read-only SELECT so it never reads uncommitted writes on SQLite's shared connection
   * without taking a BEGIN IMMEDIATE write lock; falls back to a write transaction only if the row is missing.
   */
  readVersion(): Promise<number> {
    const current = this.active.getStore();
    if (current?.open === true) return Promise.resolve(this.version());
    if (this.closed) return Promise.reject(new Error("This Critiqs store is closed."));
    const read = async () => {
      const row = this.sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [VERSION_KEY]);
      if (row !== undefined) return Number(row.value);
      this.sql.exec("BEGIN IMMEDIATE");
      try {
        const value = this.version();
        this.sql.exec("COMMIT");
        return value;
      } catch (error) {
        try {
          this.sql.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    };
    const result = this.queue.then(read, read);
    this.queue = result.catch(() => undefined);
    return result;
  }

  bumpVersion(): Promise<void> {
    return this.transaction(async () => {
      this.sql.run("UPDATE settings SET value = ? WHERE key = ?", [String(this.version() + 1), VERSION_KEY]);
    });
  }

  /** The stored version, storing the current time the first time. Inside a transaction. */
  private version(): number {
    const row = this.sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [VERSION_KEY]);
    if (row !== undefined) return Number(row.value);
    const start = Date.now();
    this.sql.run("INSERT INTO settings (key, value) VALUES (?, ?)", [VERSION_KEY, String(start)]);
    return start;
  }

  /** Drains queued operations and closes the database when opened by path; externally supplied drivers stay open. */
  async close(): Promise<void> {
    if (this.closing !== null) return await this.closing;
    const owned = this.closeOwned;
    if (owned === null) {
      await this.queue;
      return;
    }
    this.closed = true;
    this.closing = (async () => {
      try {
        await this.queue;
      } finally {
        owned();
      }
    })();
    return await this.closing;
  }
}

/** The synchronous driver, as the shared store's queries. */
function asyncSql(sql: SqlDriver): Sql {
  return {
    run: async (query, params) => sql.run(query, params),
    get: async (query, params) => sql.get(query, params),
    all: async (query, params) => sql.all(query, params),
  };
}

/** Message search with FTS5 when this SQLite has it (Bun's, Node's, and better-sqlite3 do); otherwise a scan with LIKE. */
function sqliteDialect(driver: SqlDriver): Dialect {
  const fullText = driver.get("SELECT 1 FROM sqlite_master WHERE name = 'message_search'") !== undefined;
  return {
    searchMessages: async (sql, projectId, words, limit) => {
      if (fullText) {
        // Each word, or the start of a word; phrases match as written.
        const match = words.map((word) => `"${word.replace(/"/g, '""')}"${/\s/.test(word) ? "" : "*"}`).join(" OR ");
        return await sql.all<MessageRow>(
          `SELECT messages.* FROM message_search JOIN messages ON messages.seq = message_search.rowid
           WHERE message_search MATCH ? AND messages.project_id = ? ORDER BY bm25(message_search) LIMIT ?`,
          [match, projectId, limit],
        );
      }
      const like = words.map(() => "lower(body) LIKE ? ESCAPE '\\'").join(" OR ");
      return await sql.all<MessageRow>(`SELECT * FROM messages WHERE project_id = ? AND (${like}) ORDER BY created_at DESC LIMIT ?`, [
        projectId,
        ...words.map((word) => `%${word.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`),
        limit,
      ]);
    },
  };
}
