import { MAX_DEVELOPER_INVITES_PER_PROJECT, MAX_TAG_LIST, MAX_THREAD_TAGS } from "@critiqs/core";
import { fail } from "../errors.ts";

// Argument shapes for the self-hosted API, matching what Convex's validators
// accept for the same functions, so a request can't store data the
// interface can't read.

export type Check = (value: unknown, path: string) => void;

const invalid = (path: string, expected: string): never => fail("invalid", `${path} must be ${expected}.`);

export const string: Check = (value, path) => {
  if (typeof value !== "string") invalid(path, "text");
};
export const number: Check = (value, path) => {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(path, "a number");
};
export const boolean: Check = (value, path) => {
  if (typeof value !== "boolean") invalid(path, "true or false");
};
export const literal =
  (...options: string[]): Check =>
  (value, path) => {
    if (typeof value !== "string" || !options.includes(value)) invalid(path, options.map((option) => `"${option}"`).join(" or "));
  };
export const nullable =
  (check: Check): Check =>
  (value, path) => {
    if (value !== null) check(value, path);
  };
export const array =
  (check: Check, max = 1000): Check =>
  (value, path) => {
    if (!Array.isArray(value)) return invalid(path, "a list");
    if (value.length > max) invalid(path, `a list of at most ${max}`);
    value.forEach((item, index) => check(item, `${path}[${index}]`));
  };
/** An object with exactly these properties; names ending in `?` are optional. */
export const object =
  (shape: Record<string, Check>): Check =>
  (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid(path, "an object");
    const known = new Map(Object.entries(shape).map(([name, check]) => [name.replace(/\?$/, ""), { check, optional: name.endsWith("?") }]));
    for (const name of Object.keys(value)) if (!known.has(name)) fail("invalid", `${path}.${name} is not expected.`);
    for (const [name, { check, optional }] of known) {
      const item = (value as Record<string, unknown>)[name];
      if (item === undefined) {
        if (!optional) fail("invalid", `${path}.${name} is required.`);
      } else check(item, `${path}.${name}`);
    }
  };
export const union =
  (...checks: Check[]): Check =>
  (value, path) => {
    for (const check of checks) {
      try {
        check(value, path);
        return;
      } catch {}
    }
    fail("invalid", `${path} is not valid.`);
  };
export const record =
  (check: Check): Check =>
  (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid(path, "an object");
    for (const [name, item] of Object.entries(value)) check(item, `${path}.${name}`);
  };

const viewState = record(union(string, number, boolean, (value, path) => value !== null && invalid(path, "null")));
const rect = object({ x: number, y: number, width: number, height: number });
const target = object({
  purposeId: nullable(string),
  recordKey: nullable(string),
  clues: object({ tagName: string, role: nullable(string), label: nullable(string), path: string, "portalDepth?": number }),
});
const scope = literal("shared", "record");
const location = object({ screen: string, viewState, target, scope });
const triggerSurface = literal("popover", "modal", "drawer", "tab");
const anchorTrigger = object({ target, "surface?": triggerSurface, safeAutoOpen: boolean });
const anchor = object({
  screen: string,
  viewState,
  target,
  scope,
  evidence: object({
    url: string,
    viewport: object({ width: number, height: number }),
    marker: nullable(rect),
    capturedAt: number,
    revision: nullable(string),
    persona: nullable(string),
    userAgent: nullable(string),
  }),
  "trigger?": anchorTrigger,
});
const capture = union(
  object({ status: literal("captured"), fileId: string }),
  object({ status: literal("supplied"), fileId: string, failureReason: string }),
  object({ status: literal("failed"), failureReason: string }),
);
const mentions = array(object({ userId: string, label: string }), 100);
const page = object({ numItems: number, cursor: nullable(string) });

/** One connection's settings, a project's or a person's own. */
const connectionFields = {
  enabled: boolean,
  mode: literal("managed", "own"),
  "managedModel?": nullable(string),
  "provider?": nullable(literal("openai", "anthropic", "google", "openrouter", "gateway", "compatible")),
  "model?": nullable(string),
  "models?": array(string, 100),
  "baseUrl?": nullable(string),
  "apiKey?": string,
};
const aiSettingsInput = object({
  projectId: string,
  ...connectionFields,
  "rule?": literal("project", "personal", "either"),
  "allowedModels?": array(string, 100),
});
const personalAiSettingsInput = object(connectionFields);
const modelListDraft = object({ provider: literal("openai", "anthropic", "google", "openrouter", "gateway", "compatible"), "baseUrl?": nullable(string), "apiKey?": string });
const webhookTriggers = object({
  commentCreated: boolean,
  replyCreated: boolean,
  mode: literal("all", "filtered"),
  tags: array(string, 100),
  anyAgent: boolean,
  agentHandles: array(string, 50),
});
const searchScope = object({ status: literal("open", "resolved", "all"), screen: nullable(string) });
const searchQuery = object({
  terms: array(string, 16),
  tags: array(string, 50),
  groupIds: array(string, 100),
  status: literal("open", "resolved", "all"),
  screen: nullable(string),
  since: nullable(number),
  until: nullable(number),
});
const searchGroup = object({ id: string, "name?": string, tagKeys: array(string, 500), "partial?": boolean });
const searchResult = object({
  threadId: string,
  status: literal("open", "resolved"),
  screen: string,
  tags: array(string, MAX_TAG_LIST),
  lastMessageAt: number,
  messageCount: number,
  preview: nullable(object({ body: string, authorName: string })),
  matches: array(object({ messageId: string, excerpt: string }), 10),
});
const searchInsight = object({ title: string, detail: string, threadIds: array(string, 50) });
const searchResponse = object({
  mode: literal("ai", "basic"),
  notice: nullable(string),
  "noticeCode?": literal("setup-ai"),
  query: searchQuery,
  results: array(searchResult, 50),
  truncated: boolean,
  insights: array(searchInsight, 10),
  insightNotice: nullable(string),
});

/** Each API call's arguments. */
export const ARGUMENTS: Record<string, Check> = {
  project: object({ projectId: string }),
  myProjects: object({}),
  myOrganizations: object({}),
  organization: object({ organizationId: string }),
  renameOrganization: object({ organizationId: string, name: string }),
  inviteMember: object({
    organizationId: string,
    email: string,
    role: literal("admin", "member"),
    "projectScope?": literal("all", "specific"),
    "projectIds?": array(string, Infinity),
    "projectId?": string,
  }),
  revokeInvite: object({ inviteId: string }),
  setMemberRole: object({ organizationId: string, userId: string, role: literal("admin", "member") }),
  setMemberProjectScope: object({ organizationId: string, userId: string, projectScope: literal("all", "specific") }),
  memberProjects: object({ organizationId: string, userId: string }),
  removeMember: object({ organizationId: string, userId: string }),
  projectAccess: object({ projectId: string }),
  addProjectMember: object({ projectId: string, userId: string }),
  removeProjectMember: object({ projectId: string, userId: string }),
  inviteToProject: object({ projectId: string, email: string }),
  resendProjectInvite: object({ inviteId: string }),
  withdrawProjectInvite: object({ inviteId: string }),
  threads: object({ projectId: string, "order?": literal("newest") }),
  thread: object({ threadId: string }),
  threadPage: object({ key: string }),
  threadPageKey: object({ threadId: string }),
  participants: object({ projectId: string, query: string, "threadId?": string }),
  participantsNamed: object({ projectId: string, name: string }),
  notificationSettings: object({ projectId: string }),
  usage: object({ projectId: string, "day?": string, "aiCredits?": boolean }),
  exportPage: object({ projectId: string, threadIds: array(string), threadIndex: number, paginationOpts: page }),
  sync: object({}),
  createProject: object({
    name: string,
    "reviewUrl?": nullable(string),
    "organizationId?": string,
    "onboarding?": object({ "codeAccess?": string, "feedbackFrom?": array(string, 10), "purpose?": string }),
    "stack?": string,
    "idempotencyKey?": string,
    "reviewAccess?": literal("anyone", "organization", "invited"),
    "startupVisibility?": literal("remember", "visible", "hidden"),
  }),
  saveAboutYou: object({ "role?": string, "teamSize?": string }),
  sendDeveloperSetup: object({ projectId: string, emails: array(string, MAX_DEVELOPER_INVITES_PER_PROJECT), "resend?": boolean }),
  developerSetup: object({ sendId: string }),
  projectSetup: object({ projectId: string }),
  clearConnected: object({ projectId: string }),
  developerSends: object({ projectId: string }),
  setReviewUrl: object({ projectId: string, reviewUrl: string }),
  setReviewAccess: object({ projectId: string, reviewAccess: literal("anyone", "organization", "invited") }),
  setStartupVisibility: object({ projectId: string, startupVisibility: literal("remember", "visible", "hidden") }),
  projectAddresses: object({ projectId: string }),
  projectAddressNotes: object({ projectId: string }),
  setProjectAddresses: object({ projectId: string, addresses: array(string, 100) }),
  recordProjectOpened: object({ projectId: string }),
  findProjectsForOrigin: object({ origin: string }),
  manageableProjects: object({}),
  addProjectAddress: object({ projectId: string, address: string }),
  removeProjectAddress: object({ projectId: string, address: string }),
  updateProjectAddress: object({ projectId: string, address: string, name: nullable(string), hidden: boolean }),
  projectAddressEntries: object({ projectId: string }),
  projectSites: object({ projectId: string }),
  deleteProject: object({ projectId: string }),
  restoreProject: object({ projectId: string }),
  deletedProjects: object({}),
  setOverageCap: object({ organizationId: string, cap: union(nullable(number), literal("default")) }),
  createThread: object({
    projectId: string,
    anchor,
    body: string,
    tags: array(string, MAX_THREAD_TAGS),
    capture,
    "mentions?": mentions,
    // Accepted so the handler can say mockups aren't available here, rather than that the field is unexpected.
    "mockup?": object({ mockupId: string, snapshotId: nullable(string), node: nullable(number) }),
    // Sent only by the panel in the browser extension, to backends that report `threadMadeWith`.
    "madeWith?": literal("extension"),
  }),
  reply: object({ threadId: string, body: string, revision: nullable(string), "mentions?": mentions, "via?": literal("agent"), "threadPage?": boolean }),
  editMessage: object({ messageId: string, body: string, "mentions?": mentions }),
  toggleReaction: object({ messageId: string, emoji: string }),
  setStatus: object({ threadId: string, status: literal("open", "resolved") }),
  remove: object({ threadId: string }),
  setTags: object({ threadId: string, tags: array(string, MAX_TAG_LIST) }),
  reattach: object({ threadId: string, location }),
  attachScreenshot: object({ threadId: string, fileId: string }),
  markRead: object({ threadId: string, seenThrough: number }),
  markUnread: object({ threadId: string }),
  setNotificationSettings: object({ projectId: string, "mentionEmails?": boolean, "replyEmails?": boolean, "projectMuted?": boolean }),
  tags: object({ projectId: string }),
  createTagGroup: object({ projectId: string, name: string }),
  renameTagGroup: object({ projectId: string, groupId: string, name: string }),
  deleteTagGroup: object({ projectId: string, groupId: string }),
  mergeTagGroups: object({ projectId: string, groupId: string, intoGroupId: string }),
  setTagGroups: object({ projectId: string, tag: string, groupIds: array(string, 20), "automatic?": boolean }),
  // Longer lists than a project may have reach the operation, which says what the limit is.
  setPresetTags: object({ projectId: string, tags: array(string, 200), previous: array(string, 200) }),
  search: object({ projectId: string, question: string, scope: searchScope }),
  prepareLocalSearch: object({ projectId: string, question: string, scope: searchScope }),
  retrieveLocalSearch: object({ projectId: string, query: searchQuery, groups: array(searchGroup, 100) }),
  finalizeLocalSearch: object({ projectId: string, response: searchResponse }),
  aiSettings: object({ projectId: string }),
  saveAiSettings: aiSettingsInput,
  testAiConnection: object({ projectId: string, "draft?": aiSettingsInput }),
  personalAiSettings: object({}),
  personalAiUsage: object({ "day?": string }),
  savePersonalAiSettings: personalAiSettingsInput,
  testPersonalAiConnection: object({ "draft?": personalAiSettingsInput }),
  removePersonalAiSettings: object({}),
  listAiModels: object({ projectId: string, "draft?": modelListDraft }),
  listPersonalAiModels: object({ "draft?": modelListDraft }),
  aiChoice: object({ projectId: string }),
  checkPrototypeAddress: object({ address: string }),
  projectAgents: object({ projectId: string }),
  createProjectAgent: object({ projectId: string, handle: string, name: string }),
  updateProjectAgent: object({ projectId: string, agentId: string, "handle?": string, "name?": string }),
  deleteProjectAgent: object({ projectId: string, agentId: string }),
  webhooks: object({ projectId: string }),
  webhookDeliveries: object({ projectId: string, webhookId: string, "limit?": number }),
  createWebhook: object({ projectId: string, name: string, url: string, "enabled?": boolean, triggers: webhookTriggers }),
  updateWebhook: object({ projectId: string, webhookId: string, "name?": string, "url?": string, "enabled?": boolean, "triggers?": webhookTriggers }),
  rotateWebhookSecret: object({ projectId: string, webhookId: string }),
  deleteWebhook: object({ projectId: string, webhookId: string }),
  sendTestWebhook: object({ projectId: string, webhookId: string }),
};
