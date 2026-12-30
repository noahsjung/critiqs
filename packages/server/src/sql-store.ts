import { parseStartupVisibility, type PageRequest, type Role, type TeamSize, type WebhookDeliveryStatus, type WebhookEventType, type WebhookTriggers } from "@critiqs/core";
import type {
  DeliveryRecord,
  DeveloperAttempt,
  DeveloperSendRecord,
  StoredMail,
  InviteRecord,
  PlanAlertKind,
  PlanAlertRecord,
  ProjectAgentRecord,
  ProjectInviteRecord,
  ProjectMembershipRecord,
  ProjectOnboarding,
  MembershipRecord,
  MessageRecord,
  OrganizationRecord,
  FollowerRecord,
  NotificationRecord,
  OpenedProjectRecord,
  ProjectAddressRecord,
  ReplyEmailJobRecord,
  PageResult,
  ParticipantRecord,
  PreferenceRecord,
  ProjectRecord,
  ReactionRecord,
  ReadStateRecord,
  SiteInstall,
  Store,
  StoredAgentMention,
  StoredMention,
  StoredSecret,
  AiSettingsRecord,
  PersonalAiSettingsChanges,
  PersonalAiSettingsRecord,
  StoredConnection,
  TagGroupRecord,
  TagRecord,
  TextTag,
  ThreadRecord,
  ThreadMadeWith,
  ThreadTagRecord,
  UserRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "./store.ts";
import type { PurgeStepOptions, PurgeStepResult, ServerRecords, SignInAttempt } from "./server-store.ts";
import { IMAGE_HEADER_BYTES, readImageHeader } from "./image-header.ts";
import { projectInviteExpiresAt } from "./project-invite-expiry.ts";
import type { Plan } from "./limits.ts";
import { isProjectPurgeEligible, releaseProjectCaptureBytes } from "./project-deletion.ts";

// Critiqs's store over SQL that SQLite and Postgres both run: `?` parameters,
// JSON kept as text, booleans as 0 and 1, and times as milliseconds. Each SQL
// store gives it a connection inside the operation's transaction, and its own
// message search; the schema and migrations stay with each store.

/** A value a query takes or returns. */
export type SqlParam = string | number | bigint | null | Uint8Array;

/** Queries inside the current transaction, with `?` parameters. Rows have numbers as numbers and bytes as Uint8Array. */
export interface Sql {
  run(sql: string, params?: SqlParam[]): Promise<void>;
  get<T>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
}

/** What differs between SQL stores in Critiqs's store. */
export interface Dialect {
  /**
   * A project's messages containing any of `words` (each trimmed and not
   * empty): whole words or their beginnings, phrases as written, and search
   * syntax as plain text; best matches first, at most `limit`.
   */
  searchMessages(sql: Sql, projectId: string, words: string[], limit: number): Promise<MessageRow[]>;
}

export interface SqlStoreOptions {
  plans?: Record<string, Plan>;
}

/** Each table's ID prefix. Exported for the schema guard test. */
export const PREFIX = {
  users: "u",
  projects: "p",
  threads: "t",
  messages: "m",
  reactions: "r",
  readStates: "s",
  files: "f",
  participants: "a",
  usage: "c",
  deliveries: "d",
  notifications: "n",
  preferences: "q",
  tags: "g",
  tagGroups: "h",
  threadTags: "k",
  aiSettings: "x",
  followers: "w",
  replyEmailJobs: "j",
  personalAiSettings: "y",
  organizations: "o",
  memberships: "b",
  invites: "i",
  planAlerts: "l",
  creditHolds: "v",
  developerSends: "E",
  projectAddresses: "e",
  openedProjects: "z",
  projectAgents: "A",
  webhooks: "W",
  webhookDeliveries: "D",
  projectMemberships: "M",
  projectInvites: "I",
} as const;
export const ID_PATTERN = /^[uptmrsfacdnqghkxwjyobilvezEAWDMI]_[0-9a-f]{32}$/;

/**
 * IDs one statement lists at most: SQLite builds from before 3.32 take 999 parameters. A search's longest list fits in
 * one, and so does a page of a whole thread list (`WHOLE_LIST_PAGE_SIZE` in `operations.ts`, which says why not to raise it).
 */
const IDS_PER_STATEMENT = 200;

export function newId(table: keyof typeof PREFIX): string {
  return `${PREFIX[table]}_${crypto.randomUUID().replace(/-/g, "")}`;
}

/** Critiqs's store over `sql`, which each call reads at the time, inside the current transaction. */
export function sqlStore(sql: Sql, dialect: Dialect, options: SqlStoreOptions): Store {
  const json = (value: unknown) => JSON.stringify(value);

  /**
   * One page in key order. The cursor is the last row's key: its sequence, or
   * for messages its time and then sequence, so pages never repeat or skip a
   * row when others are added or removed.
   */
  async function page<Row extends { seq: number }, T>(
    query: string,
    params: SqlParam[],
    request: PageRequest,
    map: (row: Row) => T,
    byTime = false,
  ): Promise<PageResult<T>> {
    const cursor = request.cursor === null || request.cursor === "" ? null : request.cursor;
    let after = "";
    let afterParams: SqlParam[] = [];
    if (cursor !== null) {
      const parts = cursor.split(":").map(Number);
      if (parts.length !== (byTime ? 2 : 1) || !parts.every((part) => Number.isSafeInteger(part) && part >= 0)) {
        throw new Error("Invalid page cursor.");
      }
      after = byTime ? " AND (created_at, seq) > (?, ?)" : " AND seq > ?";
      afterParams = parts;
    }
    const order = byTime ? "created_at, seq" : "seq";
    const rows = await sql.all<Row & { created_at?: number }>(`${query}${after} ORDER BY ${order} LIMIT ?`, [
      ...params,
      ...afterParams,
      request.numItems + 1,
    ]);
    const isDone = rows.length <= request.numItems;
    const shown = rows.slice(0, request.numItems);
    const last = shown.at(-1);
    return {
      page: shown.map(map),
      isDone,
      continueCursor: last === undefined ? (cursor ?? "") : byTime ? `${last.created_at}:${last.seq}` : String(last.seq),
    };
  }

  /**
   * A page of a project's threads, newest created first: by `seq`, which never changes, so replies and new threads
   * while paging never move a thread across a cursor. The cursor is the last thread's `seq`.
   */
  async function newestPage(projectId: string, request: PageRequest): Promise<PageResult<ThreadRecord>> {
    const cursor = request.cursor === null || request.cursor === "" ? null : request.cursor;
    let after = "";
    let afterParams: SqlParam[] = [];
    if (cursor !== null) {
      const seq = Number(cursor);
      if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(seq)) throw new Error("Invalid page cursor.");
      after = " AND seq < ?";
      afterParams = [seq];
    }
    const rows = await sql.all<ThreadRow>(`SELECT * FROM threads WHERE project_id = ? AND status != 'deleted'${after} ORDER BY seq DESC LIMIT ?`, [
      projectId,
      ...afterParams,
      request.numItems + 1,
    ]);
    const shown = rows.slice(0, request.numItems);
    const last = shown.at(-1);
    return {
      page: shown.map(thread),
      isDone: rows.length <= request.numItems,
      continueCursor: last === undefined ? (cursor ?? "") : String(last.seq),
    };
  }

  const user = (row: UserRow): UserRecord => ({
    _id: row.id,
    tokenIdentifier: row.token,
    name: row.name,
    email: row.email,
    imageUrl: row.image_url,
    ...(row.profile_version === null ? {} : { profileVersion: row.profile_version }),
    ...(row.plan === null ? {} : { plan: row.plan }),
    ...(row.home_organization_id === null ? {} : { homeOrganizationId: row.home_organization_id }),
    ...(row.role === null ? {} : { role: row.role as Role }),
    ...(row.team_size === null ? {} : { teamSize: row.team_size as TeamSize }),
  });
  const organization = (row: OrganizationRow): OrganizationRecord => ({
    _id: row.id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    ...(row.plan === null ? {} : { plan: row.plan }),
    ...(row.overage_cap === null ? {} : { overageCap: JSON.parse(row.overage_cap) as number | null }),
    ...(row.extra_storage_units === null ? {} : { extraStorageUnits: row.extra_storage_units }),
  });
  const membership = (row: MembershipRow): MembershipRecord => ({
    _id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    role: row.role === "admin" ? "admin" : "member",
    projectScope: row.project_scope === "specific" ? "specific" : "all",
    createdAt: row.created_at,
  });
  const invite = (row: InviteRow): InviteRecord => ({
    _id: row.id,
    organizationId: row.organization_id,
    email: row.email,
    role: row.role === "admin" ? "admin" : "member",
    projectScope: row.project_scope === "specific" ? "specific" : "all",
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    ...(row.accepted_at === null ? {} : { acceptedAt: row.accepted_at }),
  });
  const projectMembership = (row: ProjectMembershipRow): ProjectMembershipRecord => ({
    _id: row.id,
    organizationId: row.organization_id,
    projectId: row.project_id,
    userId: row.user_id,
    addedBy: row.added_by,
    createdAt: row.created_at,
  });
  const projectInvite = (row: ProjectInviteRow): ProjectInviteRecord => ({
    _id: row.id,
    organizationId: row.organization_id,
    projectId: row.project_id,
    email: row.email,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    generation: row.generation,
    ...(row.accepted_at === null ? {} : { acceptedAt: row.accepted_at }),
  });
  const developerSend = (row: DeveloperSendRow): DeveloperSendRecord => ({
    _id: row.id,
    projectId: row.project_id,
    email: row.email,
    sentBy: row.sent_by,
    createdAt: row.created_at,
    reservedAt: row.reserved_at,
    emailNumber: row.email_number,
    attempts: JSON.parse(row.attempts) as DeveloperAttempt[],
    ...(row.resends === 0 ? {} : { resends: row.resends }),
    ...(row.message === null ? {} : { message: JSON.parse(row.message) as StoredMail }),
  });
  const project = (row: ProjectRow): ProjectRecord => ({
    _id: row.id,
    name: row.name,
    tags: JSON.parse(row.tags) as string[],
    createdBy: row.created_by,
    createdAt: row.created_at,
    ...(row.review_url === null ? {} : { reviewUrl: row.review_url }),
    ...(row.organization_id === null ? {} : { organizationId: row.organization_id }),
    ...(row.onboarding === null ? {} : { onboarding: JSON.parse(row.onboarding) as ProjectOnboarding }),
    reviewAccess: row.review_access === "organization" ? "organization" : row.review_access === "invited" ? "invited" : "anyone",
    ...(parseStartupVisibility(row.startup_visibility) === undefined ? {} : { startupVisibility: parseStartupVisibility(row.startup_visibility)! }),
    ...(row.connected_at === null ? {} : { connectedAt: row.connected_at }),
    ...(row.connected_origin === null ? {} : { connectedOrigin: row.connected_origin }),
    ...(row.thumbnail_file === null || row.thumbnail_at === null
      ? {}
      : { thumbnail: { fileId: row.thumbnail_file, capturedAt: row.thumbnail_at, ...(row.thumbnail_source === "custom" || row.thumbnail_source === "auto" ? { source: row.thumbnail_source } : {}) } }),
    ...(row.installs === null ? {} : { installs: JSON.parse(row.installs) as SiteInstall[] }),
    ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at }),
    ...(row.deleted_by === null ? {} : { deletedBy: row.deleted_by }),
    ...(row.purge_after === null ? {} : { purgeAfter: row.purge_after }),
  });
  const thread = (row: ThreadRow): ThreadRecord => ({
    _id: row.id,
    projectId: row.project_id,
    status: row.status as ThreadRecord["status"],
    anchor: JSON.parse(row.anchor),
    tags: JSON.parse(row.tags) as string[],
    capture: JSON.parse(row.capture),
    createdBy: row.created_by,
    createdAt: row.created_at,
    lastMessageAt: row.last_message_at,
    messageCount: row.message_count,
    editCount: row.edit_count,
    ...(row.status_changed_by === null ? {} : { statusChangedBy: row.status_changed_by }),
    ...(row.status_changed_at === null ? {} : { statusChangedAt: row.status_changed_at }),
    ...(row.reattachment === null ? {} : { reattachment: JSON.parse(row.reattachment) }),
    ...(row.text_tags === null ? {} : { textTags: JSON.parse(row.text_tags) as TextTag[] }),
    ...(row.followers_ready === null ? {} : { followersReady: row.followers_ready === 1 }),
    ...(row.page_key === null ? {} : { pageKey: row.page_key }),
    ...(row.made_with === null ? {} : { madeWith: row.made_with as ThreadMadeWith }),
  });
  const message = (row: MessageRow): MessageRecord => ({
    _id: row.id,
    threadId: row.thread_id,
    authorId: row.author_id,
    body: row.body,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    revision: row.revision,
    ...(row.mentions === null ? {} : { mentions: JSON.parse(row.mentions) as StoredMention[] }),
    ...(row.agent_mentions === null ? {} : { agentMentions: JSON.parse(row.agent_mentions) as StoredAgentMention[] }),
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    ...(row.hashtags === null ? {} : { hashtags: JSON.parse(row.hashtags) as string[] }),
    ...(row.via === "agent" ? { via: "agent" as const } : {}),
  });
  const tag = (row: TagRow): TagRecord => ({
    _id: row.id,
    projectId: row.project_id,
    key: row.key,
    label: row.label,
    firstUsedAt: row.first_used_at,
    lastUsedAt: row.last_used_at,
    groupIds: JSON.parse(row.group_ids) as string[],
    grouping: row.grouping as TagRecord["grouping"],
    epoch: row.epoch,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    ...(row.claim_token ? { claimToken: row.claim_token } : {}),
    ...(row.lease_until ? { leaseUntil: row.lease_until } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  });
  const tagGroup = (row: TagGroupRow): TagGroupRecord => ({
    _id: row.id,
    projectId: row.project_id,
    name: row.name,
    nameKey: row.name_key,
    origin: row.origin as TagGroupRecord["origin"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const threadTag = (row: ThreadTagRow): ThreadTagRecord => ({ _id: row.id, projectId: row.project_id, threadId: row.thread_id, key: row.key });
  /** The fields every AI connection stores, a project's or a person's. */
  const connection = (row: ConnectionRow): StoredConnection => ({
    enabled: row.enabled === 1,
    mode: row.mode as StoredConnection["mode"],
    ...(row.managed_model === null ? {} : { managedModel: row.managed_model }),
    ...(row.provider === null ? {} : { provider: row.provider as StoredConnection["provider"] }),
    ...(row.model === null ? {} : { model: row.model }),
    ...(row.models === null ? {} : { models: JSON.parse(row.models) as string[] }),
    ...(row.base_url === null ? {} : { baseUrl: row.base_url }),
    ...(row.secret === null ? {} : { secret: JSON.parse(row.secret) }),
    epoch: row.epoch,
    updatedAt: row.updated_at,
    ...(row.last_test === null ? {} : { lastTest: JSON.parse(row.last_test) }),
  });
  const aiSettings = (row: AiSettingsRow): AiSettingsRecord => ({
    _id: row.id,
    projectId: row.project_id,
    ...connection(row),
    updatedBy: row.updated_by,
    ...(row.rule === null ? {} : { rule: row.rule as NonNullable<AiSettingsRecord["rule"]> }),
    ...(row.allowed_models === null ? {} : { allowedModels: JSON.parse(row.allowed_models) as string[] }),
  });
  const personalAiSettings = (row: PersonalAiSettingsRow): PersonalAiSettingsRecord => ({ _id: row.id, userId: row.user_id, ...connection(row) });
  /** Connection columns to update; `null` clears an optional field, `undefined` leaves it. */
  const connectionColumns = (changes: PersonalAiSettingsChanges) => {
    const optional = (value: unknown) => (value === undefined ? undefined : value === null ? null : typeof value === "string" ? value : json(value));
    return {
      enabled: changes.enabled === undefined ? undefined : changes.enabled ? 1 : 0,
      mode: changes.mode,
      managed_model: optional(changes.managedModel),
      provider: optional(changes.provider),
      model: optional(changes.model),
      models: optional(changes.models),
      base_url: optional(changes.baseUrl),
      secret: optional(changes.secret),
      epoch: changes.epoch,
      updated_at: changes.updatedAt,
      last_test: optional(changes.lastTest),
    };
  };
  const reaction = (row: ReactionRow): ReactionRecord => ({
    _id: row.id,
    threadId: row.thread_id,
    messageId: row.message_id,
    userId: row.user_id,
    emoji: row.emoji,
  });
  const projectAddress = (row: ProjectAddressRow): ProjectAddressRecord => ({
    _id: row.id,
    projectId: row.project_id,
    organizationId: row.organization_id,
    address: row.address,
    key: row.key,
    position: row.position,
    ...(row.name === null ? {} : { name: row.name }),
    ...(row.hidden === 1 ? { hidden: true } : {}),
  });
  const openedProject = (row: OpenedProjectRow): OpenedProjectRecord => ({
    _id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    openedAt: row.opened_at,
  });
  const participant = (row: ParticipantRow): ParticipantRecord => ({
    _id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    lastActiveAt: row.last_active_at,
  });
  const delivery = (row: DeliveryRow): DeliveryRecord => ({
    _id: row.id,
    recipientId: row.recipient_id,
    projectId: row.project_id,
    threadId: row.thread_id,
    status: row.status as DeliveryRecord["status"],
    attempts: row.attempts,
    dueAt: row.due_at,
    ...(row.claim_token === null ? {} : { claimToken: row.claim_token }),
    ...(row.lease_until === null ? {} : { leaseUntil: row.lease_until }),
    ...(row.message === null ? {} : { message: JSON.parse(row.message) }),
    ...(row.payload === null ? {} : { payload: JSON.parse(row.payload) }),
    createdAt: row.created_at,
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
    ...(row.reason === null ? {} : { reason: row.reason }),
  });
  const planAlert = (row: PlanAlertRow): PlanAlertRecord => ({
    _id: row.id,
    organizationId: row.organization_id,
    kind: row.kind as PlanAlertKind,
    month: row.month,
    plan: row.plan,
    planLabel: row.plan_label,
    included: row.included,
    ...(row.overage === null ? {} : { overage: JSON.parse(row.overage) as { cap: number | null } }),
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    status: row.status as PlanAlertRecord["status"],
    attempts: row.attempts,
    dueAt: row.due_at,
    ...(row.claim_token === null ? {} : { claimToken: row.claim_token }),
    ...(row.lease_until === null ? {} : { leaseUntil: row.lease_until }),
    createdAt: row.created_at,
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
    ...(row.reason === null ? {} : { reason: row.reason }),
  });
  const notification = (row: NotificationRow): NotificationRecord => ({
    _id: row.id,
    deliveryId: row.delivery_id,
    recipientId: row.recipient_id,
    messageId: row.message_id,
    authorId: row.author_id,
    createdAt: row.created_at,
    ...(row.kind === "mention" || row.kind === "reply" ? { kind: row.kind } : {}),
  });
  const follower = (row: FollowerRow): FollowerRecord => ({ _id: row.id, threadId: row.thread_id, userId: row.user_id, since: row.since });
  const replyEmailJob = (row: ReplyEmailJobRow): ReplyEmailJobRecord => ({
    _id: row.id,
    projectId: row.project_id,
    threadId: row.thread_id,
    messageId: row.message_id,
    authorId: row.author_id,
    createdAt: row.created_at,
    position: row.position,
    stage: row.stage === "scan" ? "scan" : "notify",
    cursor: row.cursor,
  });
  const preference = (row: PreferenceRow): PreferenceRecord => ({
    _id: row.id,
    userId: row.user_id,
    mentionEmails: row.mention_emails === 1,
    ...(row.reply_emails === null ? {} : { replyEmails: row.reply_emails === 1 }),
    mutedProjects: JSON.parse(row.muted_projects) as string[],
  });
  const readState = (row: ReadStateRow): ReadStateRecord => ({
    _id: row.id,
    userId: row.user_id,
    threadId: row.thread_id,
    lastReadAt: row.last_read_at,
    manualUnread: row.manual_unread === 1,
  });
  const projectAgent = (row: ProjectAgentRow): ProjectAgentRecord => ({
    _id: row.id,
    projectId: row.project_id,
    handle: row.handle,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const webhook = (row: WebhookRow): WebhookRecord => ({
    _id: row.id,
    projectId: row.project_id,
    name: row.name,
    url: row.url,
    enabled: row.enabled === 1,
    triggers: JSON.parse(row.triggers) as WebhookTriggers,
    secretId: row.secret_id,
    secret: JSON.parse(row.secret) as StoredSecret,
    secretRotatedAt: row.secret_rotated_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const webhookDelivery = (row: WebhookDeliveryRow): WebhookDeliveryRecord => ({
    _id: row.id,
    projectId: row.project_id,
    webhookId: row.webhook_id,
    event: row.event as WebhookEventType,
    threadId: row.thread_id,
    messageId: row.message_id,
    status: row.status as WebhookDeliveryStatus,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    dueAt: row.due_at,
    ...(row.claim_token === null ? {} : { claimToken: row.claim_token }),
    ...(row.lease_until === null ? {} : { leaseUntil: row.lease_until }),
    httpStatus: row.http_status,
    responseSnippet: row.response_snippet,
    error: row.error,
    durationMs: row.duration_ms,
    payloadJson: row.payload_json,
    createdAt: row.created_at,
    lastAttemptAt: row.last_attempt_at,
    finishedAt: row.finished_at,
  });

  /** Updates only the given columns of one row. */
  async function patch(table: string, id: string, columns: Record<string, unknown>): Promise<void> {
    const entries = Object.entries(columns).filter(([, value]) => value !== undefined) as [string, SqlParam][];
    if (entries.length === 0) return;
    await sql.run(`UPDATE ${table} SET ${entries.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`, [
      ...entries.map(([, value]) => value),
      id,
    ]);
  }

  /** The rows for a list of IDs, each ID once, in no useful order. `select` writes the statement around its `?, ?, …`; `before` fills any `?` ahead of them. */
  async function rowsFor<Row>(ids: string[], select: (list: string) => string, before: SqlParam[] = []): Promise<Row[]> {
    const unique = [...new Set(ids)];
    const rows: Row[] = [];
    for (let start = 0; start < unique.length; start += IDS_PER_STATEMENT) {
      const some = unique.slice(start, start + IDS_PER_STATEMENT);
      rows.push(...(await sql.all<Row>(select(some.map(() => "?").join(", ")), [...before, ...some])));
    }
    return rows;
  }

  return {
    normalizeId: (table, raw) => (ID_PATTERN.test(raw) && raw.startsWith(`${PREFIX[table]}_`) ? raw : null),

    users: {
      byToken: async (token) => {
        const row = await sql.get<UserRow>("SELECT * FROM users WHERE token = ?", [token]);
        return row === undefined ? null : user(row);
      },
      get: async (id) => {
        const row = await sql.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
        return row === undefined ? null : user(row);
      },
      getMany: async (ids) => {
        const rows = await rowsFor<UserRow>(ids, (list) => `SELECT * FROM users WHERE id IN (${list})`);
        return new Map(rows.map((row) => [row.id, user(row)]));
      },
      insert: async (record) => {
        const id = newId("users");
        (await sql.run("INSERT INTO users (id, token, name, email, image_url, profile_version, plan, home_organization_id, role, team_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.tokenIdentifier,
          record.name,
          record.email,
          record.imageUrl,
          record.profileVersion ?? null,
          record.plan ?? null,
          record.homeOrganizationId ?? null,
          record.role ?? null,
          record.teamSize ?? null,
        ]));
        return id;
      },
      patch: async (id, changes) =>
        patch("users", id, {
          name: changes.name,
          email: changes.email,
          image_url: changes.imageUrl,
          plan: changes.plan,
          profile_version: changes.profileVersion,
          home_organization_id: changes.homeOrganizationId,
          role: changes.role,
          team_size: changes.teamSize,
        }),
    },

    organizations: {
      get: async (id) => {
        const row = await sql.get<OrganizationRow>("SELECT * FROM organizations WHERE id = ?", [id]);
        return row === undefined ? null : organization(row);
      },
      insert: async (record) => {
        const id = newId("organizations");
        (await sql.run("INSERT INTO organizations (id, name, created_by, created_at, plan, overage_cap, extra_storage_units) VALUES (?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.name,
          record.createdBy,
          record.createdAt,
          record.plan ?? null,
          record.overageCap === undefined ? null : json(record.overageCap),
          record.extraStorageUnits ?? null,
        ]));
        return id;
      },
      patch: async (id, changes) =>
        patch("organizations", id, {
          name: changes.name,
          plan: changes.plan,
          overage_cap: changes.overageCap === undefined ? undefined : changes.overageCap === "default" ? null : json(changes.overageCap),
          extra_storage_units: changes.extraStorageUnits,
        }),
    },

    memberships: {
      find: async (organizationId, userId) => {
        const row = await sql.get<MembershipRow>("SELECT * FROM memberships_with_scope WHERE organization_id = ? AND user_id = ?", [organizationId, userId]);
        return row === undefined ? null : membership(row);
      },
      insert: async (record) => {
        const id = newId("memberships");
        await sql.run(
          "INSERT INTO memberships_with_scope (id, organization_id, user_id, role, project_scope, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (organization_id, user_id) DO NOTHING",
          [
            id,
            record.organizationId,
            record.userId,
            record.role,
            record.role === "admin" ? "all" : (record.projectScope ?? "all"),
            record.createdAt,
          ],
        );
        const stored = await sql.get<{ id: string }>("SELECT id FROM memberships_with_scope WHERE organization_id = ? AND user_id = ?", [
          record.organizationId,
          record.userId,
        ]);
        return stored?.id ?? id;
      },
      patch: async (id, changes) => patch("memberships_with_scope", id, { role: changes.role, project_scope: changes.projectScope }),
      delete: async (id) => sql.run("DELETE FROM memberships_with_scope WHERE id = ?", [id]),
      forUser: async (userId, limit) =>
        (await sql.all<MembershipRow>("SELECT * FROM memberships_with_scope WHERE user_id = ? ORDER BY seq LIMIT ?", [userId, limit])).map(membership),
      admins: async (organizationId, limit) =>
        (await sql
          .all<MembershipRow>("SELECT * FROM memberships_with_scope WHERE organization_id = ? AND role = 'admin' ORDER BY seq LIMIT ?", [organizationId, limit]))
          .map(membership),
      forOrganization: async (organizationId, limit, includeProjectCounts) => {
        const count = includeProjectCounts
          ? `, (SELECT COUNT(*) FROM project_memberships m
              JOIN projects_with_access p ON p.id = m.project_id AND p.organization_id = m.organization_id
              WHERE m.organization_id = b.organization_id AND m.user_id = b.user_id AND p.deleted_at IS NULL) AS project_count`
          : "";
        const rows = await sql.all<MembershipRow & { project_count?: number | string }>(
          `SELECT b.*${count} FROM memberships_with_scope b WHERE b.organization_id = ? ORDER BY b.seq` + (limit === undefined ? "" : " LIMIT ?"),
          limit === undefined ? [organizationId] : [organizationId, limit],
        );
        return rows.map((row) => row.project_count === undefined ? membership(row) : { ...membership(row), activeProjectCount: Number(row.project_count) });
      },
    },
    projectMemberships: {
      find: async (projectId, userId) => {
        const row = await sql.get<ProjectMembershipRow>("SELECT * FROM project_memberships WHERE project_id = ? AND user_id = ?", [projectId, userId]);
        return row === undefined ? null : projectMembership(row);
      },
      insert: async (record) => {
        const id = newId("projectMemberships");
        await sql.run(
          "INSERT INTO project_memberships (id, organization_id, project_id, user_id, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, user_id) DO NOTHING",
          [id, record.organizationId, record.projectId, record.userId, record.addedBy, record.createdAt],
        );
        const stored = await sql.get<{ id: string }>("SELECT id FROM project_memberships WHERE project_id = ? AND user_id = ?", [
          record.projectId,
          record.userId,
        ]);
        return stored?.id ?? id;
      },
      delete: async (id) => sql.run("DELETE FROM project_memberships WHERE id = ?", [id]),
      forProject: async (projectId) =>
        (await sql.all<ProjectMembershipRow>("SELECT * FROM project_memberships WHERE project_id = ?", [projectId])).map(projectMembership),
      forUserInOrganization: async (userId, organizationId, limit) =>
        (
          await sql.all<ProjectMembershipRow>(
            "SELECT * FROM project_memberships WHERE organization_id = ? AND user_id = ? ORDER BY seq LIMIT ?",
            [organizationId, userId, limit],
          )
        ).map(projectMembership),
      deleteForUserInOrganization: async (organizationId, userId) =>
        sql.run("DELETE FROM project_memberships WHERE organization_id = ? AND user_id = ?", [organizationId, userId]),
    },
    projectInvites: {
      get: async (id) => {
        const row = await sql.get<ProjectInviteRow>("SELECT * FROM project_invites_with_expiry WHERE id = ?", [id]);
        return row === undefined ? null : projectInvite(row);
      },
      findPending: async (projectId, email) => {
        const row = await sql.get<ProjectInviteRow>(
          "SELECT * FROM project_invites_with_expiry WHERE project_id = ? AND email = ? AND accepted_at IS NULL ORDER BY seq LIMIT 1",
          [projectId, email],
        );
        return row === undefined ? null : projectInvite(row);
      },
      insert: async (record) => {
        const id = newId("projectInvites");
        await sql.run(
          "INSERT INTO project_invites_with_expiry (id, organization_id, project_id, email, invited_by, created_at, expires_at, generation, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [id, record.organizationId, record.projectId, record.email, record.invitedBy, record.createdAt, projectInviteExpiresAt(record), record.generation ?? 0, record.acceptedAt ?? null],
        );
        return id;
      },
      patch: async (id, changes) => patch("project_invites_with_expiry", id, { accepted_at: changes.acceptedAt, expires_at: changes.expiresAt, generation: changes.generation }),
      delete: async (id) => sql.run("DELETE FROM project_invites_with_expiry WHERE id = ?", [id]),
      pendingForProject: async (projectId, limit) =>
        (
          await sql.all<ProjectInviteRow>(
            "SELECT * FROM project_invites_with_expiry WHERE project_id = ? AND accepted_at IS NULL ORDER BY expires_at DESC, seq DESC LIMIT ?",
            [projectId, limit],
          )
        ).map(projectInvite),
      pendingForOrganization: async (organizationId, limit) =>
        (
          await sql.all<ProjectInviteRow>(
            `SELECT i.* FROM project_invites_with_expiry i
             JOIN projects_with_access p ON p.id = i.project_id AND p.organization_id = i.organization_id
             WHERE i.organization_id = ? AND i.accepted_at IS NULL AND p.deleted_at IS NULL ORDER BY i.expires_at DESC, i.seq DESC LIMIT ?`,
            [organizationId, limit],
          )
        ).map(projectInvite),
      activeForEmail: async (email, limit, now) =>
        (
          await sql.all<ProjectInviteRow>(
            `SELECT i.* FROM project_invites_with_expiry i
             JOIN projects_with_access p ON p.id = i.project_id AND p.organization_id = i.organization_id
             JOIN organizations o ON o.id = i.organization_id
             WHERE i.email = ? AND i.accepted_at IS NULL AND i.expires_at > ? AND p.deleted_at IS NULL ORDER BY i.expires_at, i.seq LIMIT ?`,
            [email, now, limit],
          )
        ).map(projectInvite),
      deletePendingForOrganizationEmail: async (organizationId, email) =>
        sql.run("DELETE FROM project_invites_with_expiry WHERE organization_id = ? AND email = ? AND accepted_at IS NULL", [organizationId, email]),
    },

    developerSends: {
      get: async (id) => {
        const row = await sql.get<DeveloperSendRow>("SELECT * FROM developer_sends WHERE id = ?", [id]);
        return row === undefined ? null : developerSend(row);
      },
      find: async (projectId, email) => {
        const row = await sql.get<DeveloperSendRow>("SELECT * FROM developer_sends WHERE project_id = ? AND email = ?", [projectId, email]);
        return row === undefined ? null : developerSend(row);
      },
      forProject: async (projectId, limit) =>
        (await sql.all<DeveloperSendRow>("SELECT * FROM developer_sends WHERE project_id = ? ORDER BY seq LIMIT ?", [projectId, limit])).map(developerSend),
      insert: async (record) => {
        const id = newId("developerSends");
        (await sql.run(
          `INSERT INTO developer_sends (id, project_id, email, sent_by, created_at, reserved_at, email_number, attempts, message, resends)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.projectId,
            record.email,
            record.sentBy,
            record.createdAt,
            record.reservedAt,
            record.emailNumber,
            json(record.attempts),
            record.message === undefined ? null : json(record.message),
            record.resends ?? 0,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("developer_sends", id, {
          resends: changes.resends,
          sent_by: changes.sentBy,
          reserved_at: changes.reservedAt,
          email_number: changes.emailNumber,
          attempts: changes.attempts === undefined ? undefined : json(changes.attempts),
          message: changes.message === undefined ? undefined : changes.message === null ? null : json(changes.message),
        }),
    },
    emailSuppressions: {
      has: async (inbox) => (await sql.get("SELECT 1 FROM email_suppressions WHERE inbox = ?", [inbox])) !== undefined,
      add: async (inbox, now) => sql.run("INSERT INTO email_suppressions (inbox, created_at) VALUES (?, ?) ON CONFLICT(inbox) DO NOTHING", [inbox, now]),
    },

    invites: {
      get: async (id) => {
        const row = await sql.get<InviteRow>("SELECT * FROM invites_with_scope WHERE id = ?", [id]);
        return row === undefined ? null : invite(row);
      },
      findPending: async (organizationId, email) => {
        const row = await sql.get<InviteRow>("SELECT * FROM invites_with_scope WHERE organization_id = ? AND email = ? AND accepted_at IS NULL ORDER BY seq LIMIT 1", [
          organizationId,
          email,
        ]);
        return row === undefined ? null : invite(row);
      },
      insert: async (record) => {
        const id = newId("invites");
        (await sql.run("INSERT INTO invites_with_scope (id, organization_id, email, role, project_scope, invited_by, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.organizationId,
          record.email,
          record.role,
          record.role === "admin" ? "all" : (record.projectScope ?? "all"),
          record.invitedBy,
          record.createdAt,
          record.acceptedAt ?? null,
        ]));
        return id;
      },
      patch: async (id, changes) => patch("invites_with_scope", id, { accepted_at: changes.acceptedAt }),
      delete: async (id) => sql.run("DELETE FROM invites_with_scope WHERE id = ?", [id]),
      pendingForOrganization: async (organizationId, limit) =>
        (await sql.all<InviteRow>("SELECT * FROM invites_with_scope WHERE organization_id = ? AND accepted_at IS NULL ORDER BY seq LIMIT ?", [organizationId, limit])).map(invite),
      pendingForEmail: async (email, limit) =>
        (await sql.all<InviteRow>("SELECT * FROM invites_with_scope WHERE email = ? AND accepted_at IS NULL ORDER BY seq LIMIT ?", [email, limit])).map(invite),
    },

    projects: {
      get: async (id) => {
        const row = await sql.get<ProjectRow>("SELECT * FROM projects_with_access WHERE id = ?", [id]);
        return row === undefined ? null : project(row);
      },
      insert: async (record) => {
        const id = newId("projects");
        (await sql.run(
          "INSERT INTO projects_with_access (id, name, tags, created_by, created_at, review_url, organization_id, onboarding, review_access, startup_visibility, deleted_at, deleted_by, purge_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            id,
            record.name,
            json(record.tags),
            record.createdBy,
            record.createdAt,
            record.reviewUrl ?? null,
            record.organizationId ?? null,
            record.onboarding === undefined ? null : json(record.onboarding),
            record.reviewAccess ?? "anyone",
            record.startupVisibility ?? null,
            record.deletedAt ?? null,
            record.deletedBy ?? null,
            record.purgeAfter ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("projects_with_access", id, {
          review_url: changes.reviewUrl,
          organization_id: changes.organizationId,
          review_access: changes.reviewAccess,
          startup_visibility: changes.startupVisibility,
          tags: changes.tags === undefined ? undefined : JSON.stringify(changes.tags),
          connected_at: changes.connection === undefined ? undefined : (changes.connection?.at ?? null),
          connected_origin: changes.connection === undefined ? undefined : (changes.connection?.origin ?? null),
          // Null clears all three.
          thumbnail_file: changes.thumbnail === undefined ? undefined : (changes.thumbnail?.fileId ?? null),
          thumbnail_at: changes.thumbnail === undefined ? undefined : (changes.thumbnail?.capturedAt ?? null),
          thumbnail_source: changes.thumbnail === undefined ? undefined : (changes.thumbnail?.source ?? null),
          installs: changes.installs === undefined ? undefined : changes.installs === null ? null : JSON.stringify(changes.installs),
          // Null clears all three on restore.
          deleted_at: changes.deletion === undefined ? undefined : (changes.deletion?.deletedAt ?? null),
          deleted_by: changes.deletion === undefined ? undefined : (changes.deletion?.deletedBy ?? null),
          purge_after: changes.deletion === undefined ? undefined : (changes.deletion?.purgeAfter ?? null),
        }),
      listByCreator: async (userId, request) =>
        page<ProjectRow, ProjectRecord>("SELECT * FROM projects_with_access WHERE created_by = ? AND deleted_at IS NULL", [userId], request, project),
      createdIn: async (userId, organizationId, { scope, deleted, limit }) => {
        const params: SqlParam[] = [userId];
        let query = "SELECT p.* FROM projects_with_access p WHERE p.created_by = ?";
        if (organizationId === null) query += " AND p.organization_id IS NULL";
        else {
          query += " AND p.organization_id = ?";
          params.push(organizationId);
        }
        if (scope !== "admin") {
          const explicit = "EXISTS (SELECT 1 FROM project_memberships m WHERE m.project_id = p.id AND m.user_id = p.created_by)";
          query += scope === "specific" ? ` AND ${explicit}` : ` AND (p.review_access IS NULL OR p.review_access <> 'invited' OR ${explicit})`;
        }
        query += deleted ? " AND p.deleted_at IS NOT NULL ORDER BY p.deleted_at DESC, p.seq DESC LIMIT ?" : " AND p.deleted_at IS NULL ORDER BY p.seq LIMIT ?";
        return (await sql.all<ProjectRow>(query, [...params, limit])).map(project);
      },
      inOrganization: async (organizationId, limit) =>
        (await sql.all<ProjectRow>("SELECT * FROM projects_with_access WHERE organization_id = ? AND deleted_at IS NULL ORDER BY seq LIMIT ?", [organizationId, limit])).map(project),
      withMembership: async (organizationId, userId, selection) => {
        const params: SqlParam[] = [userId, organizationId];
        let query = `SELECT p.*, m.id AS grant_id FROM projects_with_access p
          LEFT JOIN project_memberships m ON m.project_id = p.id AND m.organization_id = p.organization_id AND m.user_id = ?
          WHERE p.organization_id = ? AND p.deleted_at IS NULL`;
        if (selection !== "report") {
          query += selection.scope === "specific"
            ? " AND m.id IS NOT NULL ORDER BY m.seq LIMIT ?"
            : " AND (p.review_access IS NULL OR p.review_access <> 'invited' OR m.id IS NOT NULL) ORDER BY p.seq LIMIT ?";
          params.push(selection.limit);
        }
        const rows = await sql.all<ProjectRow & { grant_id: string | null }>(query, params);
        return rows.map((row) => ({ project: project(row), explicit: row.grant_id !== null }));
      },
      deletedInOrganization: async (organizationId, limit) =>
        (await sql.all<ProjectRow>("SELECT * FROM projects_with_access WHERE organization_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, seq DESC LIMIT ?", [organizationId, limit])).map(project),
      byThumbnailFile: async (fileId) => {
        const row = await sql.get<ProjectRow>("SELECT * FROM projects_with_access WHERE thumbnail_file = ? LIMIT 1", [fileId]);
        return row === undefined ? null : project(row);
      },
    },
    projectCreations: {
      find: async (userId, key) => {
        const row = await sql.get<ProjectCreationRow>("SELECT * FROM project_creations WHERE user_id = ? AND key = ?", [userId, key]);
        return row === undefined ? null : { userId: row.user_id, key: row.key, projectId: row.project_id, createdAt: row.created_at };
      },
      put: async (record) =>
        sql.run(
          `INSERT INTO project_creations (user_id, key, project_id, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id, key) DO UPDATE SET project_id = excluded.project_id, created_at = excluded.created_at`,
          [
          record.userId,
          record.key,
          record.projectId,
          record.createdAt,
          ],
        ),
      removeBefore: async (userId, before, limit) =>
        sql.run(
          "DELETE FROM project_creations WHERE user_id = ? AND key IN (SELECT key FROM project_creations WHERE user_id = ? AND created_at < ? ORDER BY created_at LIMIT ?)",
          [userId, userId, before, limit],
        ),
    },

    projectAddresses: {
      forProject: async (projectId, limit) =>
        (await sql.all<ProjectAddressRow>("SELECT * FROM project_addresses WHERE project_id = ? ORDER BY position, seq LIMIT ?", [projectId, limit])).map(projectAddress),
      insert: async (record) => {
        const id = newId("projectAddresses");
        (await sql.run("INSERT INTO project_addresses (id, project_id, organization_id, address, key, position, name, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.projectId,
          record.organizationId,
          record.address,
          record.key,
          record.position,
          record.name ?? null,
          record.hidden === true ? 1 : 0,
        ]));
        return id;
      },
      patch: async (id, changes) => sql.run("UPDATE project_addresses SET name = ?, hidden = ? WHERE id = ?", [changes.name, changes.hidden ? 1 : 0, id]),
      delete: async (id) => sql.run("DELETE FROM project_addresses WHERE id = ?", [id]),
      inOrganization: async (organizationId, key, limit) =>
        (await sql
          .all<ProjectAddressRow>("SELECT * FROM project_addresses WHERE organization_id = ? AND key = ? ORDER BY seq LIMIT ?", [organizationId, key, limit]))
          .map(projectAddress),
      inProject: async (projectId, key) =>
        (await sql.all<ProjectAddressRow>("SELECT * FROM project_addresses WHERE project_id = ? AND key = ? ORDER BY seq", [projectId, key])).map(projectAddress),
    },
    openedProjects: {
      find: async (userId, projectId) => {
        const row = await sql.get<OpenedProjectRow>("SELECT * FROM opened_projects WHERE user_id = ? AND project_id = ?", [userId, projectId]);
        return row === undefined ? null : openedProject(row);
      },
      insert: async (record) => {
        const id = newId("openedProjects");
        (await sql.run("INSERT INTO opened_projects (id, user_id, project_id, opened_at) VALUES (?, ?, ?, ?)", [id, record.userId, record.projectId, record.openedAt]));
        return id;
      },
      patch: async (id, changes) => patch("opened_projects", id, { opened_at: changes.openedAt }),
      recent: async (userId, limit) =>
        (await sql
          .all<OpenedProjectRow>("SELECT * FROM opened_projects WHERE user_id = ? ORDER BY opened_at DESC, seq DESC LIMIT ?", [userId, limit]))
          .map(openedProject),
    },
    threads: {
      get: async (id) => {
        const row = await sql.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [id]);
        return row === undefined ? null : thread(row);
      },
      getMany: async (ids) => {
        const rows = await rowsFor<ThreadRow>(ids, (list) => `SELECT * FROM threads WHERE id IN (${list})`);
        return new Map(rows.map((row) => [row.id, thread(row)]));
      },
      insert: async (record) => {
        const id = newId("threads");
        (await sql.run(
          `INSERT INTO threads (id, project_id, status, anchor, tags, capture, capture_file, created_by, created_at,
             last_message_at, message_count, status_changed_by, status_changed_at, reattachment, text_tags, followers_ready, page_key, made_with)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.projectId,
            record.status,
            json(record.anchor),
            json(record.tags),
            json(record.capture),
            record.capture.status === "failed" ? null : record.capture.fileId,
            record.createdBy,
            record.createdAt,
            record.lastMessageAt,
            record.messageCount,
            record.statusChangedBy ?? null,
            record.statusChangedAt ?? null,
            record.reattachment === undefined ? null : json(record.reattachment),
            record.textTags === undefined ? null : json(record.textTags),
            record.followersReady === undefined ? null : record.followersReady ? 1 : 0,
            record.pageKey ?? null,
            record.madeWith ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("threads", id, {
          status: changes.status,
          tags: changes.tags === undefined ? undefined : json(changes.tags),
          capture: changes.capture === undefined ? undefined : json(changes.capture),
          capture_file:
            changes.capture === undefined ? undefined : changes.capture.status === "failed" ? null : changes.capture.fileId,
          last_message_at: changes.lastMessageAt,
          message_count: changes.messageCount,
          edit_count: changes.editCount,
          status_changed_by: changes.statusChangedBy,
          status_changed_at: changes.statusChangedAt,
          reattachment: changes.reattachment === undefined ? undefined : json(changes.reattachment),
          text_tags: changes.textTags === undefined ? undefined : json(changes.textTags),
          followers_ready: changes.followersReady === undefined ? undefined : changes.followersReady ? 1 : 0,
          page_key: changes.pageKey,
        }),
      listVisible: async (projectId, request, order = "oldest") =>
        order === "newest"
          ? newestPage(projectId, request)
          : page<ThreadRow, ThreadRecord>("SELECT * FROM threads WHERE project_id = ? AND status != 'deleted'", [projectId], request, thread),
      byCaptureFile: async (fileId) => {
        const row = await sql.get<ThreadRow>("SELECT * FROM threads WHERE capture_file = ? LIMIT 1", [fileId]);
        return row === undefined ? null : thread(row);
      },
      byPageKey: async (key) => {
        const row = await sql.get<ThreadRow>("SELECT * FROM threads WHERE page_key = ?", [key]);
        return row === undefined ? null : thread(row);
      },
      recent: async (projectId, limit) =>
        (await sql
          .all<ThreadRow>("SELECT * FROM threads WHERE project_id = ? AND status != 'deleted' ORDER BY last_message_at DESC LIMIT ?", [projectId, limit]))
          .map(thread),
    },

    messages: {
      get: async (id) => {
        const row = await sql.get<MessageRow>("SELECT * FROM messages WHERE id = ?", [id]);
        return row === undefined ? null : message(row);
      },
      insert: async (record) => {
        const id = newId("messages");
        (await sql.run(
          "INSERT INTO messages (id, thread_id, author_id, body, created_at, edited_at, revision, mentions, agent_mentions, project_id, hashtags, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            id,
            record.threadId,
            record.authorId,
            record.body,
            record.createdAt,
            record.editedAt,
            record.revision,
            record.mentions === undefined ? null : json(record.mentions),
            record.agentMentions === undefined ? null : json(record.agentMentions),
            record.projectId ?? null,
            record.hashtags === undefined ? null : json(record.hashtags),
            record.via ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("messages", id, {
          body: changes.body,
          edited_at: changes.editedAt,
          mentions: changes.mentions === undefined ? undefined : json(changes.mentions),
          agent_mentions: changes.agentMentions === undefined ? undefined : json(changes.agentMentions),
          project_id: changes.projectId,
          hashtags: changes.hashtags === undefined ? undefined : json(changes.hashtags),
        }),
      list: async (threadId, request) =>
        page<MessageRow, MessageRecord>("SELECT * FROM messages WHERE thread_id = ?", [threadId], request, message, true),
      first: async (threadId) => {
        const row = await sql.get<MessageRow>("SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at, seq LIMIT 1", [threadId]);
        return row === undefined ? null : message(row);
      },
      firstForThreads: async (threadIds) => {
        const rows = await rowsFor<MessageRow>(
          threadIds,
          (list) => `SELECT messages.* FROM threads JOIN messages ON messages.seq = (
             SELECT earliest.seq FROM messages AS earliest WHERE earliest.thread_id = threads.id ORDER BY earliest.created_at, earliest.seq LIMIT 1
           ) WHERE threads.id IN (${list})`,
        );
        return new Map(rows.map((row) => [row.thread_id, message(row)]));
      },
      latest: async (threadId, limit) =>
        (await sql.all<MessageRow>("SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, seq DESC LIMIT ?", [threadId, limit])).map(message),

      search: async (projectId, terms, limit) => {
        const words = terms.map((term) => term.trim()).filter((term) => term !== "").slice(0, 16);
        if (words.length === 0) return [];
        return (await dialect.searchMessages(sql, projectId, words, limit)).map(message);
      },
    },

    reactions: {
      find: async (messageId, userId, emoji) => {
        const row = await sql.get<ReactionRow>("SELECT * FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?", [
          messageId,
          userId,
          emoji,
        ]);
        return row === undefined ? null : reaction(row);
      },
      insert: async (record) => {
        const id = newId("reactions");
        (await sql.run("INSERT INTO reactions (id, thread_id, message_id, user_id, emoji) VALUES (?, ?, ?, ?, ?)", [
          id,
          record.threadId,
          record.messageId,
          record.userId,
          record.emoji,
        ]));
        return id;
      },
      delete: async (id) => sql.run("DELETE FROM reactions WHERE id = ?", [id]),
      list: async (threadId, request) =>
        page<ReactionRow, ReactionRecord>("SELECT * FROM reactions WHERE thread_id = ?", [threadId], request, reaction),
    },

    readStates: {
      find: async (userId, threadId) => {
        const row = await sql.get<ReadStateRow>("SELECT * FROM read_states WHERE user_id = ? AND thread_id = ?", [userId, threadId]);
        return row === undefined ? null : readState(row);
      },
      findForThreads: async (userId, threadIds) => {
        const rows = await rowsFor<ReadStateRow>(threadIds, (list) => `SELECT * FROM read_states WHERE user_id = ? AND thread_id IN (${list})`, [userId]);
        return new Map(rows.map((row) => [row.thread_id, readState(row)]));
      },
      insert: async (record) => {
        const id = newId("readStates");
        (await sql.run("INSERT INTO read_states (id, user_id, thread_id, last_read_at, manual_unread) VALUES (?, ?, ?, ?, ?)", [
          id,
          record.userId,
          record.threadId,
          record.lastReadAt,
          record.manualUnread ? 1 : 0,
        ]));
        return id;
      },
      patch: async (id, changes) =>
        patch("read_states", id, {
          last_read_at: changes.lastReadAt,
          manual_unread: changes.manualUnread === undefined ? undefined : changes.manualUnread ? 1 : 0,
        }),
    },

    participants: {
      find: async (projectId, userId) => {
        const row = await sql.get<ParticipantRow>("SELECT * FROM participants WHERE project_id = ? AND user_id = ?", [projectId, userId]);
        return row === undefined ? null : participant(row);
      },
      insert: async (record) => {
        const id = newId("participants");
        (await sql.run("INSERT INTO participants (id, project_id, user_id, last_active_at) VALUES (?, ?, ?, ?)", [
          id,
          record.projectId,
          record.userId,
          record.lastActiveAt,
        ]));
        return id;
      },
      patch: async (id, changes) => patch("participants", id, { last_active_at: changes.lastActiveAt }),
      recent: async (projectId, limit) =>
        (await sql
          .all<ParticipantRow>("SELECT * FROM participants WHERE project_id = ? ORDER BY last_active_at DESC, seq DESC LIMIT ?", [
            projectId,
            limit,
          ]))
          .map(participant),
    },

    planAlerts: {
      get: async (id) => {
        const row = await sql.get<PlanAlertRow>("SELECT * FROM plan_alerts WHERE id = ?", [id]);
        return row === undefined ? null : planAlert(row);
      },
      find: async (organizationId, kind, month, plan) => {
        const row = await sql.get<PlanAlertRow>("SELECT * FROM plan_alerts WHERE organization_id = ? AND kind = ? AND month = ? AND plan = ?", [organizationId, kind, month, plan]);
        return row === undefined ? null : planAlert(row);
      },
      insert: async (record) => {
        const id = newId("planAlerts");
        (await sql.run(
          `INSERT INTO plan_alerts (id, organization_id, kind, month, plan, plan_label, included, overage, project_id, status, attempts, due_at,
             claim_token, lease_until, created_at, finished_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.organizationId,
            record.kind,
            record.month,
            record.plan,
            record.planLabel,
            record.included,
            record.overage === undefined ? null : json(record.overage),
            record.projectId ?? null,
            record.status,
            record.attempts,
            record.dueAt,
            record.claimToken ?? null,
            record.leaseUntil ?? null,
            record.createdAt,
            record.finishedAt ?? null,
            record.reason ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("plan_alerts", id, {
          status: changes.status,
          attempts: changes.attempts,
          due_at: changes.dueAt,
          claim_token: changes.claimToken,
          lease_until: changes.leaseUntil,
          finished_at: changes.finishedAt,
          reason: changes.reason,
        }),
      due: async (now, limit) =>
        (await sql
          .all<PlanAlertRow>(
            `SELECT * FROM (
               SELECT * FROM (SELECT * FROM plan_alerts WHERE status = 'pending' AND due_at <= ? ORDER BY due_at LIMIT ?) AS pending
               UNION ALL
               SELECT * FROM (SELECT * FROM plan_alerts WHERE status = 'sending' AND lease_until <= ? ORDER BY lease_until LIMIT ?) AS expired
             ) AS due ORDER BY due_at, seq LIMIT ?`,
            [now, limit, now, limit, limit],
          ))
          .map(planAlert),
    },

    deliveries: {
      get: async (id) => {
        const row = await sql.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", [id]);
        return row === undefined ? null : delivery(row);
      },
      insert: async (record) => {
        const id = newId("deliveries");
        (await sql.run(
          `INSERT INTO deliveries (id, recipient_id, project_id, thread_id, status, attempts, due_at, claim_token, lease_until,
             message, created_at, finished_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.recipientId,
            record.projectId,
            record.threadId,
            record.status,
            record.attempts,
            record.dueAt,
            record.claimToken ?? null,
            record.leaseUntil ?? null,
            record.message === undefined ? null : json(record.message),
            record.createdAt,
            record.finishedAt ?? null,
            record.reason ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("deliveries", id, {
          status: changes.status,
          attempts: changes.attempts,
          due_at: changes.dueAt,
          claim_token: changes.claimToken,
          lease_until: changes.leaseUntil,
          message: changes.message === undefined ? undefined : json(changes.message),
          payload: changes.payload === undefined ? undefined : json(changes.payload),
          finished_at: changes.finishedAt,
          reason: changes.reason,
        }),
      gathering: async (recipientId, threadId) => {
        const row = await sql.get<DeliveryRow>(
          "SELECT * FROM deliveries WHERE recipient_id = ? AND thread_id = ? AND status = 'pending' AND attempts = 0 ORDER BY seq DESC LIMIT 1",
          [recipientId, threadId],
        );
        return row === undefined ? null : delivery(row);
      },
      due: async (now, limit) =>
        (await sql
          .all<DeliveryRow>(
            `SELECT * FROM (
               SELECT * FROM (SELECT * FROM deliveries WHERE status = 'pending' AND due_at <= ? ORDER BY due_at LIMIT ?) AS pending
               UNION ALL
               SELECT * FROM (SELECT * FROM deliveries WHERE status = 'sending' AND lease_until <= ? ORDER BY lease_until LIMIT ?) AS expired
             ) AS due ORDER BY due_at, seq LIMIT ?`,
            [now, limit, now, limit, limit],
          ))
          .map(delivery),
      finishedBefore: async (before, limit) =>
        (await sql
          .all<DeliveryRow>("SELECT * FROM deliveries WHERE finished_at IS NOT NULL AND finished_at < ? ORDER BY finished_at LIMIT ?", [
            before,
            limit,
          ]))
          .map(delivery),
      cancelForProject: async (projectId, now, reason) => {
        const rows = await sql.all<{ id: string }>("SELECT id FROM deliveries WHERE project_id = ? AND status IN ('pending', 'sending')", [projectId]);
        if (rows.length > 0) {
          await sql.run("UPDATE deliveries SET status = 'skipped', finished_at = ?, reason = ? WHERE project_id = ? AND status IN ('pending', 'sending')", [now, reason, projectId]);
        }
        return rows.length;
      },
      delete: async (id) => sql.run("DELETE FROM deliveries WHERE id = ?", [id]),
    },

    notifications: {
      insert: async (record) => {
        const id = newId("notifications");
        (await sql.run(
          "INSERT INTO notifications (id, delivery_id, recipient_id, message_id, author_id, created_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [id, record.deliveryId, record.recipientId, record.messageId, record.authorId, record.createdAt, record.kind ?? null],
        ));
        return id;
      },
      forDelivery: async (deliveryId, limit) =>
        (await sql
          .all<NotificationRow>("SELECT * FROM notifications WHERE delivery_id = ? ORDER BY seq LIMIT ?", [deliveryId, limit]))
          .map(notification),
      delete: async (id) => sql.run("DELETE FROM notifications WHERE id = ?", [id]),
    },

    followers: {
      find: async (threadId, userId) => {
        const row = await sql.get<FollowerRow>("SELECT * FROM thread_followers WHERE thread_id = ? AND user_id = ?", [threadId, userId]);
        return row === undefined ? null : follower(row);
      },
      insert: async (record) => {
        const id = newId("followers");
        (await sql.run("INSERT INTO thread_followers (id, thread_id, user_id, since) VALUES (?, ?, ?, ?)", [id, record.threadId, record.userId, record.since]));
        return id;
      },
      list: async (threadId, request) => page<FollowerRow, FollowerRecord>("SELECT * FROM thread_followers WHERE thread_id = ?", [threadId], request, follower),
    },

    replyEmailJobs: {
      insert: async (record) => {
        const id = newId("replyEmailJobs");
        (await sql.run(
          "INSERT INTO reply_email_jobs (id, project_id, thread_id, message_id, author_id, created_at, position, stage, cursor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [id, record.projectId, record.threadId, record.messageId, record.authorId, record.createdAt, record.position, record.stage, record.cursor],
        ));
        return id;
      },
      next: async () => {
        const row = await sql.get<ReplyEmailJobRow>("SELECT * FROM reply_email_jobs ORDER BY created_at, seq LIMIT 1", []);
        return row === undefined ? null : replyEmailJob(row);
      },
      patch: async (id, changes) => patch("reply_email_jobs", id, { stage: changes.stage, cursor: changes.cursor }),
      deleteForProject: async (projectId) => {
        const rows = await sql.all<{ id: string }>("SELECT id FROM reply_email_jobs WHERE project_id = ?", [projectId]);
        if (rows.length > 0) await sql.run("DELETE FROM reply_email_jobs WHERE project_id = ?", [projectId]);
        return rows.length;
      },
      delete: async (id) => sql.run("DELETE FROM reply_email_jobs WHERE id = ?", [id]),
    },

    preferences: {
      find: async (userId) => {
        const row = await sql.get<PreferenceRow>("SELECT * FROM preferences WHERE user_id = ?", [userId]);
        return row === undefined ? null : preference(row);
      },
      insert: async (record) => {
        const id = newId("preferences");
        (await sql.run("INSERT INTO preferences (id, user_id, mention_emails, muted_projects, reply_emails) VALUES (?, ?, ?, ?, ?)", [
          id,
          record.userId,
          record.mentionEmails ? 1 : 0,
          json(record.mutedProjects),
          record.replyEmails === undefined ? null : record.replyEmails ? 1 : 0,
        ]));
        return id;
      },
      patch: async (id, changes) =>
        patch("preferences", id, {
          mention_emails: changes.mentionEmails === undefined ? undefined : changes.mentionEmails ? 1 : 0,
          reply_emails: changes.replyEmails === undefined ? undefined : changes.replyEmails ? 1 : 0,
          muted_projects: changes.mutedProjects === undefined ? undefined : json(changes.mutedProjects),
        }),
    },

    limits: {
      enabled: () => options.plans !== undefined,
      plan: async (name) => options.plans?.[name] ?? null,
    },

    usage: {
      find: async (key) => {
        const row = await sql.get<{ id: string; key: string; count: number }>("SELECT id, key, count FROM usage WHERE key = ?", [key]);
        return row === undefined ? null : { _id: row.id, key: row.key, count: row.count };
      },
      insert: async (record) => {
        const id = newId("usage");
        (await sql.run("INSERT INTO usage (id, key, count) VALUES (?, ?, ?)", [id, record.key, record.count]));
        return id;
      },
      patch: async (id, changes) => patch("usage", id, { count: changes.count }),
      delete: async (id) => sql.run("DELETE FROM usage WHERE id = ?", [id]),
      isMember: async (key, member) => (await sql.get("SELECT 1 FROM usage_members WHERE key = ? AND member = ?", [key, member])) !== undefined,
      addMember: async (key, member) => sql.run("INSERT INTO usage_members (key, member) VALUES (?, ?) ON CONFLICT DO NOTHING", [key, member]),
    },

    creditHolds: {
      held: async (scope, now) =>
        (await sql.get<{ held: number }>("SELECT CAST(coalesce(sum(credits), 0) AS BIGINT) AS held FROM credit_holds WHERE scope = ? AND expires_at > ?", [scope, now]))!.held,
      insert: async (hold, now) => {
        (await sql.run("DELETE FROM credit_holds WHERE scope = ? AND expires_at <= ?", [hold.scope, now]));
        const id = newId("creditHolds");
        (await sql.run("INSERT INTO credit_holds (id, scope, credits, expires_at) VALUES (?, ?, ?, ?)", [id, hold.scope, hold.credits, hold.expiresAt]));
        return id;
      },
      delete: async (id) => sql.run("DELETE FROM credit_holds WHERE id = ?", [id]),
    },

    tags: {
      find: async (projectId, key) => {
        const row = await sql.get<TagRow>("SELECT * FROM tags WHERE project_id = ? AND key = ?", [projectId, key]);
        return row === undefined ? null : tag(row);
      },
      get: async (id) => {
        const row = await sql.get<TagRow>("SELECT * FROM tags WHERE id = ?", [id]);
        return row === undefined ? null : tag(row);
      },
      insert: async (record) => {
        const id = newId("tags");
        (await sql.run(
          `INSERT INTO tags (id, project_id, key, label, first_used_at, last_used_at, group_ids, grouping, epoch, attempts, next_attempt_at,
             claim_token, lease_until, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.projectId,
            record.key,
            record.label,
            record.firstUsedAt,
            record.lastUsedAt,
            json(record.groupIds),
            record.grouping,
            record.epoch,
            record.attempts,
            record.nextAttemptAt,
            record.claimToken ?? null,
            record.leaseUntil ?? null,
            record.lastError ?? null,
          ],
        ));
        return id;
      },
      patch: async (id, changes) =>
        patch("tags", id, {
          label: changes.label,
          last_used_at: changes.lastUsedAt,
          group_ids: changes.groupIds === undefined ? undefined : json(changes.groupIds),
          grouping: changes.grouping,
          epoch: changes.epoch,
          attempts: changes.attempts,
          next_attempt_at: changes.nextAttemptAt,
          claim_token: changes.claimToken,
          lease_until: changes.leaseUntil,
          last_error: changes.lastError,
        }),
      list: async (projectId, limit) =>
        (await sql.all<TagRow>("SELECT * FROM tags WHERE project_id = ? ORDER BY last_used_at DESC, seq DESC LIMIT ?", [projectId, limit])).map(tag),
      due: async (now, limit) =>
        (await sql
          .all<TagRow>("SELECT * FROM tags WHERE grouping = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, seq LIMIT ?", [now, limit]))
          .map(tag),
      dueInProject: async (projectId, now, limit) =>
        (await sql
          .all<TagRow>(
            "SELECT * FROM tags WHERE project_id = ? AND grouping = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, seq LIMIT ?",
            [projectId, now, limit],
          ))
          .map(tag),
      inState: async (projectId, grouping, limit) =>
        (await sql.all<TagRow>("SELECT * FROM tags WHERE project_id = ? AND grouping = ? ORDER BY seq LIMIT ?", [projectId, grouping, limit])).map(tag),
    },

    tagGroups: {
      get: async (id) => {
        const row = await sql.get<TagGroupRow>("SELECT * FROM tag_groups WHERE id = ?", [id]);
        return row === undefined ? null : tagGroup(row);
      },
      byName: async (projectId, nameKey) => {
        const row = await sql.get<TagGroupRow>("SELECT * FROM tag_groups WHERE project_id = ? AND name_key = ?", [projectId, nameKey]);
        return row === undefined ? null : tagGroup(row);
      },
      list: async (projectId, limit) =>
        (await sql.all<TagGroupRow>("SELECT * FROM tag_groups WHERE project_id = ? ORDER BY name_key LIMIT ?", [projectId, limit])).map(tagGroup),
      insert: async (record) => {
        const id = newId("tagGroups");
        (await sql.run("INSERT INTO tag_groups (id, project_id, name, name_key, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.projectId,
          record.name,
          record.nameKey,
          record.origin,
          record.createdAt,
          record.updatedAt,
        ]));
        return id;
      },
      patch: async (id, changes) => patch("tag_groups", id, { name: changes.name, name_key: changes.nameKey, updated_at: changes.updatedAt }),
      delete: async (id) => sql.run("DELETE FROM tag_groups WHERE id = ?", [id]),
    },

    threadTags: {
      forThread: async (threadId) => (await sql.all<ThreadTagRow>("SELECT * FROM thread_tags WHERE thread_id = ? ORDER BY seq", [threadId])).map(threadTag),
      insert: async (record) => {
        const id = newId("threadTags");
        (await sql.run("INSERT INTO thread_tags (id, project_id, thread_id, key) VALUES (?, ?, ?, ?)", [id, record.projectId, record.threadId, record.key]));
        return id;
      },
      delete: async (id) => sql.run("DELETE FROM thread_tags WHERE id = ?", [id]),
      byKey: async (projectId, key, limit) =>
        (await sql.all<ThreadTagRow>("SELECT * FROM thread_tags WHERE project_id = ? AND key = ? ORDER BY seq DESC LIMIT ?", [projectId, key, limit])).map(threadTag),
    },

    aiSettings: {
      find: async (projectId) => {
        const row = await sql.get<AiSettingsRow>("SELECT * FROM ai_settings WHERE project_id = ?", [projectId]);
        return row === undefined ? null : aiSettings(row);
      },
      insert: async (record) => {
        const id = newId("aiSettings");
        (await sql.run("INSERT INTO ai_settings (id, project_id, enabled, mode, epoch, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [
          id,
          record.projectId,
          record.enabled ? 1 : 0,
          record.mode,
          record.epoch,
          record.updatedAt,
          record.updatedBy,
        ]));
        await patch("ai_settings", id, {
          ...connectionColumns(record),
          rule: record.rule,
          allowed_models: record.allowedModels === undefined ? undefined : json(record.allowedModels),
        });
        return id;
      },
      patch: async (id, changes) =>
        patch("ai_settings", id, {
          ...connectionColumns(changes),
          updated_by: changes.updatedBy,
          rule: changes.rule,
          allowed_models: changes.allowedModels === undefined ? undefined : changes.allowedModels === null ? null : json(changes.allowedModels),
        }),
    },

    personalAiSettings: {
      find: async (userId) => {
        const row = await sql.get<PersonalAiSettingsRow>("SELECT * FROM personal_ai_settings WHERE user_id = ?", [userId]);
        return row === undefined ? null : personalAiSettings(row);
      },
      insert: async (record) => {
        const id = newId("personalAiSettings");
        (await sql.run("INSERT INTO personal_ai_settings (id, user_id, enabled, mode, epoch, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [
          id,
          record.userId,
          record.enabled ? 1 : 0,
          record.mode,
          record.epoch,
          record.updatedAt,
        ]));
        await patch("personal_ai_settings", id, connectionColumns(record));
        return id;
      },
      patch: async (id, changes) => patch("personal_ai_settings", id, connectionColumns(changes)),
      delete: async (id) => sql.run("DELETE FROM personal_ai_settings WHERE id = ?", [id]),
    },

    rateLimits: {
      hit: async (key, limit, windowMs, now) => {
        const row = await sql.get<{ count: number; expires_at: number }>("SELECT count, expires_at FROM rate_limits WHERE key = ?", [key]);
        if (row !== undefined && row.expires_at > now && row.count >= limit) return false;
        const next = row === undefined || row.expires_at <= now ? { count: 1, expiresAt: now + windowMs } : { count: row.count + 1, expiresAt: row.expires_at };
        (await sql.run("INSERT INTO rate_limits (key, count, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, expires_at = excluded.expires_at", [
          key,
          next.count,
          next.expiresAt,
        ]));
        (await sql.run("DELETE FROM rate_limits WHERE expires_at <= ?", [now]));
        return true;
      },
    },

    files: {
      info: async (fileId) => {
        // Its header, read from the stored bytes themselves.
        const row = await sql.get<{ content_type: string | null; size: number; created_at: number; head: Uint8Array | null }>(
          "SELECT content_type, size, created_at, substr(data, 1, ?) AS head FROM files WHERE id = ?",
          [IMAGE_HEADER_BYTES, fileId],
        );
        if (row === undefined) return null;
        const image = row.head === null ? null : readImageHeader(row.head);
        return {
          ...(row.content_type === null ? {} : { contentType: row.content_type }),
          size: row.size,
          createdAt: row.created_at,
          ...(image === null ? {} : { image }),
        };
      },
      delete: async (fileId) => sql.run("DELETE FROM files WHERE id = ?", [fileId]),
    },

    projectAgents: {
      get: async (id) => {
        const row = await sql.get<ProjectAgentRow>("SELECT * FROM project_agents WHERE id = ?", [id]);
        return row === undefined ? null : projectAgent(row);
      },
      findByHandle: async (projectId, handle) => {
        const row = await sql.get<ProjectAgentRow>("SELECT * FROM project_agents WHERE project_id = ? AND handle = ?", [projectId, handle]);
        return row === undefined ? null : projectAgent(row);
      },
      list: async (projectId) =>
        (await sql.all<ProjectAgentRow>("SELECT * FROM project_agents WHERE project_id = ? ORDER BY handle ASC, seq ASC", [projectId])).map(projectAgent),
      insert: async (record) => {
        const id = newId("projectAgents");
        await sql.run(
          "INSERT INTO project_agents (id, project_id, handle, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [id, record.projectId, record.handle, record.name, record.createdBy, record.createdAt, record.updatedAt],
        );
        return id;
      },
      patch: async (id, changes) =>
        patch("project_agents", id, {
          handle: changes.handle,
          name: changes.name,
          updated_at: changes.updatedAt,
        }),
      delete: async (id) => sql.run("DELETE FROM project_agents WHERE id = ?", [id]),
    },

    webhooks: {
      get: async (id) => {
        const row = await sql.get<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", [id]);
        return row === undefined ? null : webhook(row);
      },
      list: async (projectId) =>
        (await sql.all<WebhookRow>("SELECT * FROM webhooks WHERE project_id = ? ORDER BY created_at ASC, seq ASC", [projectId])).map(webhook),
      insert: async (record) => {
        const id = newId("webhooks");
        await sql.run(
          "INSERT INTO webhooks (id, project_id, name, url, enabled, triggers, secret_id, secret, secret_rotated_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            id,
            record.projectId,
            record.name,
            record.url,
            record.enabled ? 1 : 0,
            json(record.triggers),
            record.secretId,
            json(record.secret),
            record.secretRotatedAt,
            record.createdBy,
            record.createdAt,
            record.updatedAt,
          ],
        );
        return id;
      },
      patch: async (id, changes) =>
        patch("webhooks", id, {
          name: changes.name,
          url: changes.url,
          enabled: changes.enabled === undefined ? undefined : changes.enabled ? 1 : 0,
          triggers: changes.triggers === undefined ? undefined : json(changes.triggers),
          secret_id: changes.secretId,
          secret: changes.secret === undefined ? undefined : json(changes.secret),
          secret_rotated_at: changes.secretRotatedAt,
          updated_at: changes.updatedAt,
        }),
      delete: async (id) => sql.run("DELETE FROM webhooks WHERE id = ?", [id]),
    },

    webhookDeliveries: {
      get: async (id) => {
        const row = await sql.get<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", [id]);
        return row === undefined ? null : webhookDelivery(row);
      },
      listForWebhook: async (webhookId, limit) =>
        (
          await sql.all<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC, seq DESC LIMIT ?", [
            webhookId,
            limit,
          ])
        ).map(webhookDelivery),
      latestForWebhook: async (webhookId) => {
        const row = await sql.get<WebhookDeliveryRow>(
          "SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC, seq DESC LIMIT 1",
          [webhookId],
        );
        return row === undefined ? null : webhookDelivery(row);
      },
      insert: async (record) => {
        const id = newId("webhookDeliveries");
        await sql.run(
          "INSERT INTO webhook_deliveries (id, project_id, webhook_id, event, thread_id, message_id, status, attempts, max_attempts, due_at, claim_token, lease_until, http_status, response_snippet, error, duration_ms, payload_json, created_at, last_attempt_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            id,
            record.projectId,
            record.webhookId,
            record.event,
            record.threadId,
            record.messageId,
            record.status,
            record.attempts,
            record.maxAttempts,
            record.dueAt,
            record.claimToken ?? null,
            record.leaseUntil ?? null,
            record.httpStatus ?? null,
            record.responseSnippet ?? null,
            record.error ?? null,
            record.durationMs ?? null,
            record.payloadJson,
            record.createdAt,
            record.lastAttemptAt ?? null,
            record.finishedAt ?? null,
          ],
        );
        return id;
      },
      patch: async (id, changes) =>
        patch("webhook_deliveries", id, {
          status: changes.status,
          attempts: changes.attempts,
          due_at: changes.dueAt,
          claim_token: changes.claimToken,
          lease_until: changes.leaseUntil,
          http_status: changes.httpStatus,
          response_snippet: changes.responseSnippet,
          error: changes.error,
          duration_ms: changes.durationMs,
          payload_json: changes.payloadJson,
          last_attempt_at: changes.lastAttemptAt,
          finished_at: changes.finishedAt,
        }),
      due: async (now, limit) => {
        const pending = await sql.all<WebhookDeliveryRow>(
          "SELECT * FROM webhook_deliveries WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC, seq ASC LIMIT ?",
          [now, limit],
        );
        if (pending.length >= limit) return pending.map(webhookDelivery);
        const expired = await sql.all<WebhookDeliveryRow>(
          "SELECT * FROM webhook_deliveries WHERE status = 'sending' AND lease_until <= ? ORDER BY lease_until ASC, seq ASC LIMIT ?",
          [now, limit - pending.length],
        );
        return [...pending, ...expired].map(webhookDelivery);
      },
      cancelForProject: async (projectId, now, reason) =>
        sql.run(
          "UPDATE webhook_deliveries SET status = 'failed', error = ?, finished_at = ? WHERE project_id = ? AND status IN ('pending', 'sending')",
          [reason, now, projectId],
        ),
      cancelForWebhook: async (webhookId, now, reason) =>
        sql.run(
          "UPDATE webhook_deliveries SET status = 'failed', error = ?, finished_at = ? WHERE webhook_id = ? AND status IN ('pending', 'sending')",
          [reason, now, webhookId],
        ),
      deleteFinishedBefore: async (before, limit) => {
        const rows = await sql.all<{ id: string }>(
          "SELECT id FROM webhook_deliveries WHERE finished_at IS NOT NULL AND finished_at < ? ORDER BY finished_at ASC, seq ASC LIMIT ?",
          [before, limit],
        );
        for (const row of rows) {
          await sql.run("DELETE FROM webhook_deliveries WHERE id = ?", [row.id]);
        }
        return rows.length;
      },
    },
  };
}

interface UserRow {
  seq: number;
  id: string;
  token: string;
  name: string;
  email: string | null;
  image_url: string | null;
  profile_version: number | null;
  plan: string | null;
  home_organization_id: string | null;
  role: string | null;
  team_size: string | null;
}
interface OrganizationRow {
  seq: number;
  id: string;
  name: string;
  created_by: string;
  created_at: number;
  plan: string | null;
  overage_cap: string | null;
  extra_storage_units: number | null;
}
interface MembershipRow {
  seq: number;
  id: string;
  organization_id: string;
  user_id: string;
  role: string;
  project_scope: string;
  created_at: number;
}
interface ProjectMembershipRow {
  seq: number;
  id: string;
  organization_id: string;
  project_id: string;
  user_id: string;
  added_by: string;
  created_at: number;
}
interface ProjectInviteRow {
  seq: number;
  id: string;
  organization_id: string;
  project_id: string;
  email: string;
  invited_by: string;
  created_at: number;
  expires_at: number;
  generation: number;
  accepted_at: number | null;
}
interface DeveloperSendRow {
  seq: number;
  id: string;
  project_id: string;
  email: string;
  sent_by: string;
  created_at: number;
  reserved_at: number;
  email_number: number;
  attempts: string;
  message: string | null;
  resends: number;
}
interface InviteRow {
  seq: number;
  id: string;
  organization_id: string;
  email: string;
  role: string;
  project_scope: string;
  invited_by: string;
  created_at: number;
  accepted_at: number | null;
}
interface ProjectRow {
  seq: number;
  id: string;
  name: string;
  tags: string;
  created_by: string;
  created_at: number;
  review_url: string | null;
  organization_id: string | null;
  onboarding: string | null;
  review_access: string;
  startup_visibility: string | null;
  connected_at: number | null;
  connected_origin: string | null;
  thumbnail_file: string | null;
  thumbnail_at: number | null;
  thumbnail_source: string | null;
  installs: string | null;
  deleted_at: number | null;
  deleted_by: string | null;
  purge_after: number | null;
}
interface ProjectAddressRow {
  seq: number;
  id: string;
  project_id: string;
  organization_id: string;
  address: string;
  key: string;
  position: number;
  name: string | null;
  hidden: number;
}
interface ProjectCreationRow {
  user_id: string;
  key: string;
  project_id: string;
  created_at: number;
}
interface OpenedProjectRow {
  seq: number;
  id: string;
  user_id: string;
  project_id: string;
  opened_at: number;
}
interface ParticipantRow {
  seq: number;
  id: string;
  project_id: string;
  user_id: string;
  last_active_at: number;
}
interface PlanAlertRow {
  seq: number;
  id: string;
  organization_id: string;
  kind: string;
  month: string;
  plan: string;
  plan_label: string;
  included: number;
  overage: string | null;
  project_id: string | null;
  status: string;
  attempts: number;
  due_at: number;
  claim_token: string | null;
  lease_until: number | null;
  created_at: number;
  finished_at: number | null;
  reason: string | null;
}
interface DeliveryRow {
  seq: number;
  id: string;
  recipient_id: string;
  project_id: string;
  thread_id: string;
  status: string;
  attempts: number;
  due_at: number;
  claim_token: string | null;
  lease_until: number | null;
  message: string | null;
  created_at: number;
  finished_at: number | null;
  reason: string | null;
  payload: string | null;
}
interface NotificationRow {
  seq: number;
  id: string;
  delivery_id: string;
  recipient_id: string;
  message_id: string;
  author_id: string;
  created_at: number;
  kind: string | null;
}
interface FollowerRow {
  seq: number;
  id: string;
  thread_id: string;
  user_id: string;
  since: number;
}
interface ReplyEmailJobRow {
  seq: number;
  id: string;
  project_id: string;
  thread_id: string;
  message_id: string;
  author_id: string;
  created_at: number;
  position: number;
  stage: string;
  cursor: string | null;
}
interface PreferenceRow {
  seq: number;
  id: string;
  user_id: string;
  mention_emails: number;
  muted_projects: string;
  reply_emails: number | null;
}
interface ThreadRow {
  seq: number;
  id: string;
  project_id: string;
  status: string;
  anchor: string;
  tags: string;
  capture: string;
  capture_file: string | null;
  created_by: string;
  created_at: number;
  last_message_at: number;
  message_count: number;
  edit_count: number;
  status_changed_by: string | null;
  status_changed_at: number | null;
  reattachment: string | null;
  text_tags: string | null;
  followers_ready: number | null;
  page_key: string | null;
  made_with: string | null;
}
interface TagRow {
  seq: number;
  id: string;
  project_id: string;
  key: string;
  label: string;
  first_used_at: number;
  last_used_at: number;
  group_ids: string;
  grouping: string;
  epoch: number;
  attempts: number;
  next_attempt_at: number;
  claim_token: string | null;
  lease_until: number | null;
  last_error: string | null;
}
interface TagGroupRow {
  seq: number;
  id: string;
  project_id: string;
  name: string;
  name_key: string;
  origin: string;
  created_at: number;
  updated_at: number;
}
interface ThreadTagRow {
  seq: number;
  id: string;
  project_id: string;
  thread_id: string;
  key: string;
}
interface ConnectionRow {
  seq: number;
  id: string;
  enabled: number;
  mode: string;
  managed_model: string | null;
  provider: string | null;
  model: string | null;
  models: string | null;
  base_url: string | null;
  secret: string | null;
  epoch: number;
  updated_at: number;
  last_test: string | null;
}
interface AiSettingsRow extends ConnectionRow {
  project_id: string;
  updated_by: string;
  rule: string | null;
  allowed_models: string | null;
}
interface PersonalAiSettingsRow extends ConnectionRow {
  user_id: string;
}
export interface MessageRow {
  seq: number;
  id: string;
  thread_id: string;
  author_id: string;
  body: string;
  created_at: number;
  edited_at: number | null;
  revision: string | null;
  mentions: string | null;
  agent_mentions: string | null;
  project_id: string | null;
  hashtags: string | null;
  via: string | null;
}
interface ReactionRow {
  seq: number;
  id: string;
  thread_id: string;
  message_id: string;
  user_id: string;
  emoji: string;
}
interface ReadStateRow {
  seq: number;
  id: string;
  user_id: string;
  thread_id: string;
  last_read_at: number;
  manual_unread: number;
}
interface ProjectAgentRow {
  seq: number;
  id: string;
  project_id: string;
  handle: string;
  name: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}
interface WebhookRow {
  seq: number;
  id: string;
  project_id: string;
  name: string;
  url: string;
  enabled: number;
  triggers: string;
  secret_id: string;
  secret: string;
  secret_rotated_at: number;
  created_by: string;
  created_at: number;
  updated_at: number;
}
interface WebhookDeliveryRow {
  seq: number;
  id: string;
  project_id: string;
  webhook_id: string;
  event: string;
  thread_id: string | null;
  message_id: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  due_at: number;
  claim_token: string | null;
  lease_until: number | null;
  http_status: number | null;
  response_snippet: string | null;
  error: string | null;
  duration_ms: number | null;
  payload_json: string;
  created_at: number;
  last_attempt_at: number | null;
  finished_at: number | null;
}

const DEFAULT_PURGE_BATCH = 100;
/** Generous age margin before an unattached upload is eligible for orphan sweep (uploads fail attachment after 60 minutes). */
export const ORPHAN_FILE_MAX_AGE_MS = 24 * 60 * 60_000;
const DEFAULT_ORPHAN_SWEEP_BATCH = 50;
const DEFAULT_COUNTER_PRUNE_BATCH = 100;

function deliveryPayloadFileId(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as { fileId?: unknown } | null;
    return typeof parsed?.fileId === "string" ? parsed.fileId : null;
  } catch {
    return null;
  }
}

const bootstrapMarkerKey = (projectId: string) => `bootstrap:project:${projectId}`;
const bootstrapUnclaimedKey = (projectId: string) => `bootstrap:unclaimed:${projectId}`;

/** The HTTP server's own records over `sql`: settings, sign-in attempts, code counters, sessions, bootstrap markers, and project purge. */
export function sqlServerRecords(sql: Sql, store: Store): ServerRecords {
  const attempt = (row: AttemptRow): SignInAttempt => ({
    keyHash: row.key_hash,
    bindingHash: row.binding_hash,
    state: row.state,
    email: row.email,
    generation: row.generation,
    codeDigest: row.code_digest,
    codeExpiresAt: row.code_expires_at,
    guesses: row.guesses,
    verified: row.verified,
    expiresAt: row.expires_at,
  });
  return {
    secret: async (key, create) => {
      const existing = await sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [key]);
      if (existing !== undefined) return existing.value;
      const value = create();
      await sql.run("INSERT INTO settings (key, value) VALUES (?, ?)", [key, value]);
      return value;
    },
    bootstrap: {
      ensureProject: async (spec) => {
        const markerKey = bootstrapMarkerKey(spec.id);
        const unclaimedKey = bootstrapUnclaimedKey(spec.id);
        const marker = await sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [markerKey]);
        const existing = await sql.get<{ id: string; created_by: string; deleted_at: number | null }>(
          "SELECT id, created_by, deleted_at FROM projects_with_access WHERE id = ?",
          [spec.id],
        );
        if (marker !== undefined || existing !== undefined) {
          // Record the bootstrap marker for pre-existing projects too so a later soft-delete + hard-purge never resurrects them.
          if (marker === undefined) {
            await sql.run("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING", [markerKey]);
          }
          const unclaimed = await sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [unclaimedKey]);
          if (unclaimed !== undefined && existing !== undefined && existing.deleted_at === null && existing.created_by === spec.createdBy) {
            return "unclaimed";
          }
          return "existing";
        }
        await sql.run(
          "INSERT INTO projects_with_access (id, name, tags, created_by, created_at, review_url, organization_id, onboarding, review_access, deleted_at, deleted_by, purge_after) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL) ON CONFLICT (id) DO NOTHING",
          [spec.id, spec.name, JSON.stringify(spec.tags), spec.createdBy, spec.createdAt, spec.reviewUrl ?? null, spec.reviewAccess],
        );
        const inserted = await sql.get<{ created_by: string; deleted_at: number | null }>(
          "SELECT created_by, deleted_at FROM projects_with_access WHERE id = ?",
          [spec.id],
        );
        await sql.run("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING", [markerKey]);
        if (inserted !== undefined && inserted.deleted_at === null && inserted.created_by === spec.createdBy) {
          await sql.run("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING", [unclaimedKey]);
          return "created";
        }
        return "existing";
      },
      isUnclaimed: async (projectId) =>
        (await sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [bootstrapUnclaimedKey(projectId)])) !== undefined,
      claimProject: async ({ projectId, expectedOwner, userId, organizationId }) => {
        const unclaimedKey = bootstrapUnclaimedKey(projectId);
        const unclaimed = await sql.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [unclaimedKey]);
        if (unclaimed === undefined) return false;
        const row = await sql.get<{ created_by: string; deleted_at: number | null }>(
          "SELECT created_by, deleted_at FROM projects_with_access WHERE id = ?",
          [projectId],
        );
        await sql.run("DELETE FROM settings WHERE key = ?", [unclaimedKey]);
        if (row === undefined || row.deleted_at !== null || row.created_by !== expectedOwner) return false;
        await sql.run("UPDATE projects_with_access SET created_by = ?, organization_id = ? WHERE id = ? AND created_by = ? AND deleted_at IS NULL", [
          userId,
          organizationId,
          projectId,
          expectedOwner,
        ]);
        await sql.run(
          "INSERT INTO project_memberships (id, organization_id, project_id, user_id, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, user_id) DO NOTHING",
          [newId("projectMemberships"), organizationId, projectId, userId, userId, Date.now()],
        );
        return true;
      },
    },
    attempts: {
      get: async (keyHash) => {
        const row = await sql.get<AttemptRow>("SELECT * FROM sign_in_attempts WHERE key_hash = ?", [keyHash]);
        return row === undefined ? null : attempt(row);
      },
      start: async (record, now) => {
        await sql.run("DELETE FROM sign_in_attempts WHERE expires_at <= ?", [now]);
        await sql.run("INSERT INTO sign_in_attempts (key_hash, binding_hash, state, expires_at) VALUES (?, ?, ?, ?)", [
          record.keyHash,
          record.bindingHash,
          record.state,
          record.expiresAt,
        ]);
      },
      patch: async (keyHash, changes) => {
        const columns = Object.entries({
          email: changes.email,
          generation: changes.generation,
          code_digest: changes.codeDigest,
          code_expires_at: changes.codeExpiresAt,
          verified: changes.verified,
        }).filter(([, value]) => value !== undefined) as [string, SqlParam][];
        if (columns.length === 0) return;
        await sql.run(`UPDATE sign_in_attempts SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE key_hash = ?`, [
          ...columns.map(([, value]) => value),
          keyHash,
        ]);
      },
      countGuess: (keyHash) => sql.run("UPDATE sign_in_attempts SET guesses = guesses + 1 WHERE key_hash = ?", [keyHash]),
    },
    counters: {
      get: async (key) => {
        const row = await sql.get<{ count: number; expires_at: number }>("SELECT count, expires_at FROM sign_in_counters WHERE key = ?", [key]);
        return row === undefined ? null : { count: row.count, expiresAt: row.expires_at };
      },
      put: (key, value) =>
        sql.run(
          "INSERT INTO sign_in_counters (key, count, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET count = excluded.count, expires_at = excluded.expires_at",
          [key, value.count, value.expiresAt],
        ),
    },
    sessions: {
      start: async (attemptKeyHash, session, now) => {
        await sql.run("DELETE FROM sign_in_attempts WHERE key_hash = ?", [attemptKeyHash]);
        await sql.run("DELETE FROM sessions WHERE ends_at <= ?", [now]);
        await sql.run("INSERT INTO sessions (token_hash, user_id, created_at, ends_at) VALUES (?, ?, ?, ?)", [
          session.tokenHash,
          session.userId,
          session.createdAt,
          session.endsAt,
        ]);
      },
      find: async (tokenHash) => {
        const row = await sql.get<{ user_id: string; ends_at: number }>("SELECT user_id, ends_at FROM sessions WHERE token_hash = ?", [tokenHash]);
        return row === undefined ? null : { userId: row.user_id, endsAt: row.ends_at };
      },
      delete: (tokenHash) => sql.run("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]),
    },
    localUser: async (email) =>
      (await sql.get<{ id: string }>("SELECT id FROM users WHERE email = ? AND token LIKE 'critiqs-local|%' ORDER BY seq LIMIT 1", [email]))?.id ?? null,
    lastDelivery: async () => {
      const row = await sql.get<{ status: string; finished_at: number }>(
        "SELECT status, finished_at FROM deliveries WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1",
      );
      return row === undefined ? null : { status: row.status, finishedAt: row.finished_at };
    },
    purgeExpiredProjectsStep: async (now, options?: PurgeStepOptions): Promise<PurgeStepResult> => {
      const limit = Math.min(500, Math.max(1, Math.floor(options?.batchSize ?? DEFAULT_PURGE_BATCH)));
      let projectRow: { id: string } | undefined;
      if (options?.projectId !== undefined) {
        projectRow = await sql.get<{ id: string }>(
          "SELECT id FROM projects_with_access WHERE id = ? AND deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ?",
          [options.projectId, now],
        );
      }
      projectRow ??= await sql.get<{ id: string }>(
        "SELECT id FROM projects_with_access WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ? ORDER BY purge_after, seq LIMIT 1",
        [now],
      );
      if (projectRow === undefined) return { more: false, purgedProjects: 0 };

      const projectRecord = await store.projects.get(projectRow.id);
      if (projectRecord === null || !isProjectPurgeEligible(projectRecord, now)) {
        return { more: false, purgedProjects: 0 };
      }

      const projectId = projectRecord._id;
      let remaining = limit;

      const deleteByIds = async (table: string, ids: string[]): Promise<void> => {
        if (ids.length === 0) return;
        await sql.run(`DELETE FROM ${table} WHERE id IN (${ids.map(() => "?").join(", ")})`, ids);
        remaining -= ids.length;
      };

      const deleteChildBatch = async (table: string, column: string, value: string): Promise<number> => {
        const rows = await sql.all<{ id: string }>(`SELECT id FROM ${table} WHERE ${column} = ? ORDER BY seq LIMIT ?`, [value, remaining]);
        if (rows.length > 0) await deleteByIds(table, rows.map((row) => row.id));
        return rows.length;
      };

      // 1. Threads and thread-scoped children (children deleted first so partial batches remain resumable).
      // Query visible and deleted threads separately so both partial indexes are used without shadowing active reads.
      for (const statusPredicate of ["status != 'deleted'", "status = 'deleted'"] as const) {
        while (remaining > 0) {
          const threads = await sql.all<{ id: string; capture_file: string | null }>(
            `SELECT id, capture_file FROM threads WHERE project_id = ? AND ${statusPredicate} ORDER BY seq LIMIT ?`,
            [projectId, remaining],
          );
          if (threads.length === 0) break;
          for (const thread of threads) {
            for (const table of ["messages", "reactions", "read_states", "thread_followers", "thread_tags"] as const) {
              await deleteChildBatch(table, "thread_id", thread.id);
              if (remaining <= 0) return { more: true, purgedProjects: 0 };
            }
            if (thread.capture_file !== null) {
              await sql.run("DELETE FROM files WHERE id = ?", [thread.capture_file]);
            }
            await sql.run("DELETE FROM threads WHERE id = ?", [thread.id]);
            remaining--;
            if (remaining <= 0) return { more: true, purgedProjects: 0 };
          }
        }
      }

      // 2. Deliveries, their notifications, and any prepared email payload files.
      while (remaining > 0) {
        const deliveries = await sql.all<{ id: string; payload: string | null }>(
          "SELECT id, payload FROM deliveries WHERE project_id = ? ORDER BY seq LIMIT ?",
          [projectId, remaining],
        );
        if (deliveries.length === 0) break;
        for (const delivery of deliveries) {
          await deleteChildBatch("notifications", "delivery_id", delivery.id);
          if (remaining <= 0) return { more: true, purgedProjects: 0 };
          const payloadFileId = deliveryPayloadFileId(delivery.payload);
          if (payloadFileId !== null) await sql.run("DELETE FROM files WHERE id = ?", [payloadFileId]);
          await sql.run("DELETE FROM deliveries WHERE id = ?", [delivery.id]);
          remaining--;
          if (remaining <= 0) return { more: true, purgedProjects: 0 };
        }
      }

      // 3. Direct project-scoped tables.
      for (const table of [
        "thread_tags",
        "reply_email_jobs",
        "tags",
        "tag_groups",
        "participants",
        "developer_sends",
        "plan_alerts",
        "ai_settings",
        "project_addresses",
        "opened_projects",
        "project_memberships",
        "project_invites_with_expiry",
        "webhook_deliveries",
        "webhooks",
        "project_agents",
      ] as const) {
        while (remaining > 0) {
          const deleted = await deleteChildBatch(table, "project_id", projectId);
          if (deleted === 0) break;
        }
        if (remaining <= 0) return { more: true, purgedProjects: 0 };
      }

      // project_creations uses a composite primary key (user_id, key) with no id/seq column.
      while (remaining > 0) {
        const creations = await sql.all<{ user_id: string; key: string }>(
          "SELECT user_id, key FROM project_creations WHERE project_id = ? LIMIT ?",
          [projectId, remaining],
        );
        if (creations.length === 0) break;
        for (const creation of creations) {
          await sql.run("DELETE FROM project_creations WHERE user_id = ? AND key = ?", [creation.user_id, creation.key]);
          remaining--;
        }
      }
      if (remaining <= 0) return { more: true, purgedProjects: 0 };

      // 4. Scrub the purged projectId from preferences.muted_projects in bounded seq pages.
      const afterSeq = options?.projectId === projectId ? (options.prefAfterSeq ?? 0) : 0;
      const prefs = await sql.all<{ seq: number; id: string; muted_projects: string }>(
        "SELECT seq, id, muted_projects FROM preferences WHERE seq > ? ORDER BY seq LIMIT ?",
        [afterSeq, remaining],
      );
      for (const pref of prefs) {
        const muted = JSON.parse(pref.muted_projects) as string[];
        if (muted.includes(projectId)) {
          await sql.run("UPDATE preferences SET muted_projects = ? WHERE id = ?", [
            JSON.stringify(muted.filter((id) => id !== projectId)),
            pref.id,
          ]);
        }
      }
      if (prefs.length === remaining) {
        return { more: true, purgedProjects: 0, projectId, prefAfterSeq: prefs.at(-1)!.seq };
      }

      // 5. Final atomic commit: delete thumbnail BLOB, release captureBytes total quota, and delete the project row LAST.
      if (projectRecord.thumbnail !== undefined) {
        await sql.run("DELETE FROM files WHERE id = ?", [projectRecord.thumbnail.fileId]);
      }
      await releaseProjectCaptureBytes(store, projectRecord);
      await sql.run("DELETE FROM projects_with_access WHERE id = ?", [projectId]);

      const nextDue = await sql.get<{ id: string }>(
        "SELECT id FROM projects_with_access WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ? LIMIT 1",
        [now],
      );
      return { more: nextDue !== undefined, purgedProjects: 1 };
    },
    pruneExpiredSignInCounters: async (now, limit = DEFAULT_COUNTER_PRUNE_BATCH): Promise<number> => {
      const bounded = Math.min(500, Math.max(1, Math.floor(limit)));
      const rows = await sql.all<{ key: string }>("SELECT key FROM sign_in_counters WHERE expires_at <= ? LIMIT ?", [now, bounded]);
      if (rows.length === 0) return 0;
      await sql.run(
        `DELETE FROM sign_in_counters WHERE expires_at <= ? AND key IN (${rows.map(() => "?").join(", ")})`,
        [now, ...rows.map((row) => row.key)],
      );
      return rows.length;
    },
    sweepOrphanFiles: async (now, options): Promise<number> => {
      const bounded = Math.min(500, Math.max(1, Math.floor(options?.limit ?? DEFAULT_ORPHAN_SWEEP_BATCH)));
      const maxAgeMs = Math.max(0, options?.maxAgeMs ?? ORPHAN_FILE_MAX_AGE_MS);
      const cutoff = now - maxAgeMs;
      // Exclude every referrer in the shared files table:
      // 1) threads.capture_file (including soft-deleted threads)
      // 2) projects.thumbnail_file (including soft-deleted projects)
      // 3) deliveries.payload JSON fileId (every status while the delivery row exists)
      const candidates = await sql.all<{ id: string }>(
        `SELECT f.id
         FROM files f
         WHERE f.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.capture_file = f.id)
           AND NOT EXISTS (SELECT 1 FROM projects_with_access p WHERE p.thumbnail_file = f.id)
           AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.payload IS NOT NULL AND d.payload LIKE '%' || f.id || '%')
         ORDER BY f.seq ASC
         LIMIT ?`,
        [cutoff, bounded],
      );
      if (candidates.length === 0) return 0;
      await sql.run(
        `DELETE FROM files WHERE id IN (${candidates.map(() => "?").join(", ")})`,
        candidates.map((row) => row.id),
      );
      return candidates.length;
    },
  };
}

interface AttemptRow {
  key_hash: string;
  binding_hash: string;
  state: string;
  email: string | null;
  generation: number;
  code_digest: string | null;
  code_expires_at: number | null;
  guesses: number;
  verified: number;
  expires_at: number;
}
