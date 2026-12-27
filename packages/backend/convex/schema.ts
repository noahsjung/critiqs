import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  anchorValidator,
  billingPricesValidator,
  captureFileValidator,
  captureValidator,
  imageHeaderValidator,
  locationValidator,
  mockupEditValidator,
  mockupSourceValidator,
  profileValidator,
  projectOnboardingValidator,
  roleValidator,
  storedMailValidator,
  teamSizeValidator,
  revisionValidator,
  storedTokenValidator,
  storedAgentMentionValidator,
  storedWebhookSecretValidator,
  threadMockupValidator,
  ticketStatusValidator,
  trackerValidator,
  webhookDeliveryStatusValidator,
  webhookEventValidator,
  webhookTriggersValidator,
} from "./lib/validators";

/** The fields every AI connection has, a project's or a person's. */
const aiConnectionFields = {
  enabled: v.boolean(),
  mode: v.union(v.literal("managed"), v.literal("own")),
  /** The Critiqs AI model's id; absent means the deployment's first model. */
  managedModel: v.optional(v.string()),
  provider: v.optional(
    v.union(v.literal("openai"), v.literal("anthropic"), v.literal("google"), v.literal("openrouter"), v.literal("gateway"), v.literal("compatible")),
  ),
  model: v.optional(v.string()),
  /** The own key's models a request may name; absent means only `model`. */
  models: v.optional(v.array(v.string())),
  baseUrl: v.optional(v.string()),
  secret: v.optional(v.object({ ciphertext: v.string(), iv: v.string(), hint: v.string() })),
  epoch: v.number(),
  updatedAt: v.number(),
  lastTest: v.optional(v.object({ ok: v.boolean(), at: v.number(), message: v.string() })),
};

export default defineSchema({
  /** Reviewers, keyed by the sign-in provider's token identifier. */
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.union(v.string(), v.null()),
    imageUrl: v.union(v.string(), v.null()),
    /** Profile version of the token that last set the name, so an older token cannot revert it. */
    profileVersion: v.optional(v.number()),
    /** Critiqs Cloud plan from before organizations; it applies until their home organization, which copies it, exists. */
    plan: v.optional(v.string()),
    /** Where the person's new projects go, and whose plan covers their own Critiqs AI. */
    homeOrganizationId: v.optional(v.id("organizations")),
    /** Onboarding's "About you" answers; absent when skipped. */
    role: v.optional(roleValidator),
    teamSize: v.optional(teamSizeValidator),
  }).index("by_token", ["tokenIdentifier"]),

  /** A group of people that owns projects and the Critiqs Cloud plan covering them. */
  organizations: defineTable({
    name: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** Critiqs Cloud plan; absent means the default plan. */
    plan: v.optional(v.string()),
    /** Critiqs AI credits allowed past the plan's: absent means the plan's default, null means no cap. */
    overageCap: v.optional(v.union(v.number(), v.null())),
    /** Extra image storage bought, 100 GB each. */
    extraStorageUnits: v.optional(v.number()),
  }),

  /** That a person belongs to an organization, and as what. */
  memberships: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    role: v.union(v.literal("admin"), v.literal("member")),
    /** Which projects a non-admin member can access by default; absent means `"all"`. */
    projectScope: v.optional(v.union(v.literal("all"), v.literal("specific"))),
    createdAt: v.number(),
  })
    .index("by_organization_user", ["organizationId", "userId"])
    .index("by_organization_role", ["organizationId", "role"])
    .index("by_user", ["userId"]),

  /** An emailed invitation to join an organization. */
  invites: defineTable({
    organizationId: v.id("organizations"),
    /** Normalized, as sign-in normalizes addresses. */
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member")),
    /** Project scope granted upon acceptance; absent means `"all"`. */
    projectScope: v.optional(v.union(v.literal("all"), v.literal("specific"))),
    invitedBy: v.id("users"),
    createdAt: v.number(),
    acceptedAt: v.optional(v.number()),
  })
    .index("by_organization_email", ["organizationId", "email"])
    .index("by_email", ["email"])
    .index("by_organization_pending", ["organizationId", "acceptedAt"])
    .index("by_email_pending", ["email", "acceptedAt"]),

  /** Explicit membership granting an organization member access to one project. */
  projectMemberships: defineTable({
    grantListId: v.id("projectGrantLists"),
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    userId: v.id("users"),
    addedBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_project_user", ["projectId", "userId"])
    .index("by_project", ["projectId"])
    .index("by_organization_user", ["organizationId", "userId"])
    .index("by_user", ["userId"]),

  /** Compact lists for admin counts. Only projectMemberships authorizes access. */
  projectGrantLists: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    userIds: v.array(v.id("users")),
  })
    .index("by_project", ["projectId"])
    .index("by_organization", ["organizationId"]),

  /** An emailed invitation granting access to one specific project. */
  projectInvites: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    /** Normalized, as sign-in normalizes addresses. */
    email: v.string(),
    invitedBy: v.id("users"),
    createdAt: v.number(),
    acceptedAt: v.optional(v.number()),
  })
    .index("by_project_email", ["projectId", "email"])
    .index("by_project_pending", ["projectId", "acceptedAt"])
    .index("by_organization_pending", ["organizationId", "acceptedAt"])
    .index("by_email_pending", ["email", "acceptedAt"]),

  /** The setup email a project sent to one developer's address; see `DeveloperSendRecord` in @critiqs/server. */
  developerSends: defineTable({
    projectId: v.id("projects"),
    /** The exact address it goes to, normalized, fixed when the record is created. */
    email: v.string(),
    sentBy: v.id("users"),
    createdAt: v.number(),
    /** When the current email was reserved. */
    reservedAt: v.number(),
    /** The current email's number, from 0, in its idempotency key. */
    emailNumber: v.number(),
    /** The current email's attempts at the mail service, oldest first, each with its answer: `unknown` when one ended without it, null while one waits for it. */
    attempts: v.array(v.object({ at: v.number(), answer: v.union(v.literal("accepted"), v.literal("refused"), v.literal("unknown"), v.null()) })),
    /** The current email exactly as first prepared, so a retry sends the same request. */
    message: v.optional(storedMailValidator),
    /** How many times the address was sent the steps again after an email went out; absent means none. */
    resends: v.optional(v.number()),
  }).index("by_project_email", ["projectId", "email"]),

  /** Inboxes whose people reported Critiqs's email as unwanted; they get no more developer or invite emails. */
  emailSuppressions: defineTable({ inbox: v.string(), createdAt: v.number() }).index("by_inbox", ["inbox"]),

  /** A Critiqs project: the shared feedback space for one prototype. */
  projects: defineTable({
    name: v.string(),
    tags: v.array(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** The prototype address mention emails link to. */
    reviewUrl: v.optional(v.string()),
    /** The organization that owns it; absent on projects from before organizations until `organizations:backfill`. */
    organizationId: v.optional(v.id("organizations")),
    /** Present when the project was created in onboarding with at least one answer. */
    onboarding: v.optional(projectOnboardingValidator),
    /** Missing on projects predating explicit creator grants. Kept after revocation. */
    creatorMembershipInitialized: v.optional(v.boolean()),
    /** Who can review it: anyone who signs in, members of its organization, or invited people only. Absent means anyone. */
    reviewAccess: v.optional(v.union(v.literal("anyone"), v.literal("organization"), v.literal("invited"))),
    /** Default Critiqs startup visibility: remember last state, always visible, or always hidden. Absent means remember. */
    startupVisibility: v.optional(v.union(v.literal("remember"), v.literal("visible"), v.literal("hidden"))),
    /** When Critiqs first loaded on a page with this project's ID, and that page's origin (`projects:reportConnected`). */
    connectedAt: v.optional(v.number()),
    connectedOrigin: v.optional(v.string()),
    /**
     * A picture of its landing page (`projects:setThumbnail`): an attached capture file, when it was saved, and
     * where it came from (absent on those saved before custom thumbnails, all automatic).
     */
    thumbnail: v.optional(v.object({ fileId: captureFileValidator, capturedAt: v.number(), source: v.optional(v.union(v.literal("auto"), v.literal("custom"))) })),
    /** When Critiqs last loaded on each of its sites (`projects:reportConnected`), one entry per site key. */
    installs: v.optional(v.array(v.object({ site: v.string(), at: v.number() }))),
    /** When the project was soft-deleted; absent on active projects. */
    deletedAt: v.optional(v.number()),
    /** Who soft-deleted the project; absent on active projects. */
    deletedBy: v.optional(v.id("users")),
    /** When a soft-deleted project becomes eligible for permanent erasure (`deletedAt + 30 days`); absent on active projects. */
    purgeAfter: v.optional(v.number()),
  })
    .index("by_creator", ["createdBy"])
    .index("by_creator_organization", ["createdBy", "organizationId"])
    .index("by_organization", ["organizationId"])
    .index("by_creator_deleted", ["createdBy", "deletedAt"])
    .index("by_creator_organization_deleted", ["createdBy", "organizationId", "deletedAt"])
    .index("by_organization_deleted", ["organizationId", "deletedAt"])
    .index("by_purge_after", ["purgeAfter"])
    .index("by_thumbnail", ["thumbnail.fileId"]),

  /**
   * One address in a project's address list, for the browser extension's
   * project lookup. It carries the project's organization, so the lookup reads
   * only the organizations a person belongs to.
   */
  projectAddresses: defineTable({
    projectId: v.id("projects"),
    organizationId: v.id("organizations"),
    /** Normalized: an origin, or a pattern with one wildcard in its leftmost label. */
    address: v.string(),
    /** What the lookup searches by: the origin, or a pattern's key such as `https://*.vercel.app`. */
    key: v.string(),
    position: v.number(),
    /** The name its owners gave it, trimmed; absent when none. Only a site has one. */
    name: v.optional(v.string()),
    /** Its owners left it out of Open review (`projects:sites`); absent means shown. */
    hidden: v.optional(v.boolean()),
  })
    .index("by_project", ["projectId", "position"])
    .index("by_project_key", ["projectId", "key"])
    .index("by_organization_key", ["organizationId", "key"]),

  /**
   * A project created with an idempotency key, so a retry of the same request
   * by the same person returns it. Kept a day (`CREATE_KEY_MS`); removed as the
   * person creates more.
   */
  projectCreations: defineTable({
    userId: v.id("users"),
    key: v.string(),
    projectId: v.id("projects"),
    createdAt: v.number(),
  })
    .index("by_user_key", ["userId", "key"])
    .index("by_user_time", ["userId", "createdAt"])
    .index("by_project", ["projectId"]),

  /** That a person opened a project through an install (or later a review link); the lookup searches these too. */
  openedProjects: defineTable({
    userId: v.id("users"),
    projectId: v.id("projects"),
    /** Updated at most once a day. */
    openedAt: v.number(),
  })
    .index("by_user_project", ["userId", "projectId"])
    .index("by_user_time", ["userId", "openedAt"])
    .index("by_project", ["projectId"]),

  /**
   * A review link: a durable key on the Critiqs website (`/r/<key>`) that
   * shows one of the project's prototypes through the review proxy. Only the
   * key's hash is stored; owners copy it again by deriving it from the ID with
   * the deployment's key ring (`reviewLinks:copy`).
   */
  reviewLinks: defineTable({
    projectId: v.id("projects"),
    /** `site`: a live prototype at `origin`; `share`: a shared build (`buildId`), read from this deployment's storage. */
    kind: v.union(v.literal("site"), v.literal("share")),
    /**
     * A live link's prototype origin, which must stay in the project's address
     * list for the link to open; a shared build's `https://<publicId>.build.invalid`.
     */
    origin: v.string(),
    /** A shared build's link: the build it serves while the build is ready and not expired. */
    buildId: v.optional(v.id("reviewBuilds")),
    /** Path and query the link opens at. */
    startPath: v.string(),
    /** Other exact origins from the address list its pages may read from, in slot order. */
    assetOrigins: v.array(v.string()),
    keyHash: v.string(),
    keyVersion: v.number(),
    /** `checking` until the reputation provider has a verdict; `blocked` when it called an address unsafe; `revoked` by an owner. */
    status: v.union(v.literal("checking"), v.literal("active"), v.literal("blocked"), v.literal("revoked")),
    /** When the reputation provider last gave a clear verdict on every address. */
    checkedAt: v.optional(v.number()),
    /** When a reputation check was last started, whatever it found: checks are spaced out and taken oldest first. */
    attemptedAt: v.optional(v.number()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** The client's key for this create, so a retry returns this link. */
    requestKey: v.optional(v.string()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_key_hash", ["keyHash"])
    .index("by_project_status", ["projectId", "status"])
    .index("by_creator_request", ["createdBy", "requestKey"])
    .index("by_status_checked", ["status", "checkedAt"])
    .index("by_status_attempted", ["status", "attemptedAt"]),

  /**
   * One viewer's short hold on a review link, renewed by the review page. An
   * anonymous lease has no `userId` until the viewer signs in and adopts it.
   */
  reviewLeases: defineTable({
    linkId: v.id("reviewLinks"),
    userId: v.optional(v.id("users")),
    /** Hash of the renewal secret the review page keeps in memory. */
    renewalHash: v.string(),
    issuedAt: v.number(),
    expiresAt: v.number(),
    /** The lease ends here however often it is renewed. */
    deadline: v.number(),
  })
    .index("by_link", ["linkId"])
    .index("by_expiry", ["expiresAt"]),

  /**
   * A static build someone who manages the project shared (`critiqs share
   * <folder>`): uploaded into this deployment's storage, then served through
   * a review link of kind `share` until it expires or is deleted.
   */
  reviewBuilds: defineTable({
    projectId: v.id("projects"),
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** `uploading` until published; `expired` and `deleted` serve nothing, and their files are removed. */
    status: v.union(v.literal("uploading"), v.literal("ready"), v.literal("expired"), v.literal("deleted")),
    /** Unknown paths without an extension are the app's index.html. */
    spa: v.boolean(),
    fileCount: v.number(),
    bytes: v.number(),
    /** Same files and setting, same digest: a repeated upload resumes this one. */
    manifestDigest: v.string(),
    /** Names the build in saved evidence: `https://<publicId>.build.invalid`. */
    publicId: v.string(),
    /** Hash of the upload grant the uploader holds; files are accepted only with it, each once. */
    grantHash: v.string(),
    /** Days it is served once published. */
    days: v.number(),
    /** When it stops being served; set when published. */
    expiresAt: v.optional(v.number()),
    linkId: v.optional(v.id("reviewLinks")),
    endedAt: v.optional(v.number()),
    /** When its stored files were all removed. */
    purgedAt: v.optional(v.number()),
  })
    .index("by_project_status", ["projectId", "status"])
    .index("by_creator_digest", ["createdBy", "manifestDigest"])
    .index("by_status_expiry", ["status", "expiresAt"])
    .index("by_status_created", ["status", "createdAt"])
    .index("by_status_purged", ["status", "purgedAt"]),

  /** One file of a shared build; `storageId` once its bytes were uploaded and checked against its size and SHA-256. */
  reviewBuildFiles: defineTable({
    buildId: v.id("reviewBuilds"),
    path: v.string(),
    sha256: v.string(),
    size: v.number(),
    /** From the path's extension, by the server; never what the uploader sent. */
    contentType: v.string(),
    storageId: v.optional(v.id("_storage")),
  })
    .index("by_build_path", ["buildId", "path"])
    .index("by_build_hash", ["buildId", "sha256"]),

  /**
   * Allow Critiqs for one of a project's origins: the version of its token
   * (derived, never stored), and when a check through the proxy last found
   * the site letting the proxy in with it and publishing the project's proof.
   * Leases send the token to that origin only once `verifiedAt` is set.
   */
  reviewAllow: defineTable({
    projectId: v.id("projects"),
    origin: v.string(),
    version: v.number(),
    verifiedAt: v.optional(v.number()),
    lastResult: v.optional(v.union(v.literal("public"), v.literal("blocked"), v.literal("sign-in"), v.literal("unreachable"), v.literal("unsafe"), v.literal("busy"))),
    lastProof: v.optional(v.boolean()),
    checkedAt: v.optional(v.number()),
    /** When an allowed origin is checked again on its own (`reviewAllow.recheck`); unset while it isn't allowed. */
    recheckAt: v.optional(v.number()),
    createdBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_project_origin", ["projectId", "origin"])
    .index("by_recheck", ["recheckAt"]),

  /** A lease's frame host on the proxy domain, stored only as the hash of its random label. */
  reviewFrameHosts: defineTable({
    hostHash: v.string(),
    leaseId: v.id("reviewLeases"),
    linkId: v.id("reviewLinks"),
  })
    .index("by_host_hash", ["hostHash"])
    .index("by_lease", ["leaseId"])
    .index("by_link", ["linkId"]),

  /**
   * An operator's takedown: a link, a project, or a prototype origin that review
   * links must not serve. `subject` is `link:<id>`, `project:<id>`, or `origin:<origin>`.
   */
  reviewDeny: defineTable({ subject: v.string(), reason: v.string(), createdAt: v.number() }).index("by_subject", ["subject"]),

  /** A review link's traffic on one day (UTC) as the proxy reports it, and the leases it minted in the current hour. */
  reviewUsage: defineTable({
    linkId: v.id("reviewLinks"),
    day: v.string(),
    requests: v.number(),
    bytes: v.number(),
    /** The hour `leases` counts, as `YYYY-MM-DDTHH`. */
    leaseHour: v.string(),
    leases: v.number(),
  })
    .index("by_link_day", ["linkId", "day"])
    .index("by_day", ["day"]),

  /**
   * Critiqs Cloud plans configured on this deployment, replacing the built-in
   * plan of the same name. Set with `npx convex run plans:set`.
   */
  plans: defineTable({
    name: v.string(),
    label: v.string(),
    limits: v.array(
      v.object({
        metric: v.union(
          v.literal("projects"),
          v.literal("threads"),
          v.literal("messages"),
          v.literal("reviewers"),
          v.literal("captureBytes"),
          v.literal("mentionEmails"),
          v.literal("aiRequests"),
          v.literal("personalAiRequests"),
          v.literal("aiCredits"),
        ),
        period: v.union(v.literal("total"), v.literal("month"), v.literal("day")),
        max: v.number(),
        overage: v.optional(v.object({ defaultCap: v.number() })),
        addOn: v.optional(v.object({ size: v.number() })),
      }),
    ),
  }).index("by_name", ["name"]),

  /** Usage counters for Critiqs Cloud plans, one per metric, account or project, and period. */
  usage: defineTable({ key: v.string(), count: v.number() }).index("by_key", ["key"]),
  /** Who already counted toward a counter that counts people once, such as reviewers per month. */
  usageMembers: defineTable({ key: v.string(), member: v.string() }).index("by_key_member", ["key", "member"]),

  /** R2 bytes stay private; only their location and upload lifecycle live in Convex. */
  captureFiles: defineTable({
    projectId: v.id("projects"),
    uploadedBy: v.id("users"),
    accountId: v.string(),
    bucket: v.string(),
    key: v.string(),
    status: v.union(v.literal("reserved"), v.literal("uploading"), v.literal("ready"), v.literal("attached"), v.literal("deleting")),
    contentType: v.optional(v.string()),
    size: v.optional(v.number()),
    /** What its bytes are when they are a PNG or JPEG, read by the upload route; absent for anything else. */
    image: v.optional(imageHeaderValidator),
    createdAt: v.number(),
    cleanupAt: v.optional(v.number()),
  }).index("by_cleanup", ["cleanupAt"]).index("by_uploader_status", ["uploadedBy", "status"]).index("by_project", ["projectId"]),

  /**
   * An upload to Convex's own storage, reserved by someone who may add to the
   * project, for one purpose: a capture or screenshot, or a mockup's page
   * copy. Its file is attachable only by them, there, for that, and once.
   */
  uploads: defineTable({
    projectId: v.id("projects"),
    uploadedBy: v.id("users"),
    purpose: v.union(v.literal("capture"), v.literal("pageCopy")),
    status: v.union(v.literal("reserved"), v.literal("uploading"), v.literal("ready"), v.literal("attached")),
    /**
     * SHA-256 of the upload grant, the one-use secret in the upload address,
     * which lets a request without the reviewer's sign-in (released
     * components post page copies without it) use this reservation.
     */
    grantHash: v.optional(v.string()),
    /** The stored file, once the upload route has stored it. */
    storageId: v.optional(v.id("_storage")),
    /** Its bytes, once stored. */
    size: v.optional(v.number()),
    /** What its bytes are when they are a PNG or JPEG, read by the upload route; absent for anything else. */
    image: v.optional(imageHeaderValidator),
    createdAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_uploader_status", ["uploadedBy", "status", "createdAt"])
    .index("by_project_status", ["projectId", "status", "createdAt"])
    .index("by_status", ["status", "createdAt"]),

  threads: defineTable({
    projectId: v.id("projects"),
    status: v.union(v.literal("open"), v.literal("resolved"), v.literal("deleted")),
    anchor: anchorValidator,
    tags: v.array(v.string()),
    capture: captureValidator,
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** Newest message time. Edits, reactions, and status changes leave it unchanged. */
    lastMessageAt: v.number(),
    messageCount: v.number(),
    editCount: v.optional(v.number()),
    statusChangedBy: v.optional(v.id("users")),
    statusChangedAt: v.optional(v.number()),
    /** True when the thread was last resolved because every ticket linked to it was done (Resolve when done). */
    statusChangedByTickets: v.optional(v.boolean()),
    /** Replacement target. The anchor keeps the original target and evidence. */
    reattachment: v.optional(
      v.object({ location: locationValidator, reattachedBy: v.id("users"), reattachedAt: v.number() }),
    ),
    /** Hashtags the thread's messages use, with how many messages use each. Absent before the tag backfill. */
    textTags: v.optional(v.array(v.object({ key: v.string(), label: v.string(), count: v.number() }))),
    /** Whether `threadFollowers` lists everyone in the thread; absent on older threads until reply emails read them. */
    followersReady: v.optional(v.boolean()),
    /** Set on a mockup thread, which the thread list, search, and export leave out. */
    mockup: v.optional(threadMockupValidator),
    /** The key in the thread page's link (`/t/<key>`); absent on older threads until someone shares them. */
    pageKey: v.optional(v.string()),
    /** How it was left: with an install or with the browser extension; absent on threads from before it was recorded. */
    madeWith: v.optional(v.union(v.literal("install"), v.literal("extension"))),
  })
    .index("by_project_status", ["projectId", "status"])
    .index("by_project", ["projectId"])
    .index("by_project_activity", ["projectId", "lastMessageAt"])
    .index("by_capture_storage", ["capture.storageId"])
    .index("by_mockup", ["mockup.mockupId"])
    .index("by_page_key", ["pageKey"]),

  messages: defineTable({
    threadId: v.id("threads"),
    authorId: v.id("users"),
    body: v.string(),
    createdAt: v.number(),
    editedAt: v.union(v.number(), v.null()),
    revision: revisionValidator,
    /** Reviewers the message mentions, with the name as written in the text. */
    mentions: v.optional(v.array(v.object({ userId: v.id("users"), label: v.string() }))),
    /** Project `@agent` handles mentioned in this message. */
    agentMentions: v.optional(v.array(storedAgentMentionValidator)),
    /** The thread's project, for search; absent until the tag backfill reaches older messages. */
    projectId: v.optional(v.id("projects")),
    /** Unique hashtags the text uses, as first written; absent until the tag backfill. */
    hashtags: v.optional(v.array(v.string())),
    /** Written for its author by a coding agent, or by Critiqs AI in a mockup thread. */
    via: v.optional(v.union(v.literal("agent"), v.literal("ai"))),
    /** The mockup version Critiqs AI saved with this message. */
    mockupVersion: v.optional(v.number()),
  })
    .index("by_thread", ["threadId", "createdAt"])
    .searchIndex("search_body", { searchField: "body", filterFields: ["projectId"] }),

  /**
   * Proposed changes to a frozen copy of a page (see Mockup mode in
   * docs/technical-direction.md). `headVersion` is the latest version's
   * number; 0 means only the original copies.
   */
  mockups: defineTable({
    projectId: v.id("projects"),
    title: v.string(),
    source: mockupSourceValidator,
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** `updatedAt` once the mockup's thread exists; absent before, and after the thread is deleted. The Mockup panel lists by it. */
    listedAt: v.optional(v.number()),
    headVersion: v.number(),
    /** Bytes of changes stored across its versions, kept within what one request can read. */
    editBytes: v.number(),
  })
    /** In `_creationTime` order, which never changes: the insights page pages every screen's mockups by it. */
    .index("by_project", ["projectId"])
    .index("by_project_updated", ["projectId", "updatedAt"])
    .index("by_project_screen_updated", ["projectId", "source.screen", "updatedAt"])
    .index("by_project_listed", ["projectId", "listedAt"])
    .index("by_project_screen_listed", ["projectId", "source.screen", "listedAt"]),

  /** A mockup's page copy at one width: HTML in Convex file storage, read only through the access-checked route. */
  mockupSnapshots: defineTable({
    mockupId: v.id("mockups"),
    projectId: v.id("projects"),
    storageId: v.id("_storage"),
    width: v.number(),
    height: v.number(),
    scrollY: v.number(),
    viewportHeight: v.number(),
    capturedAt: v.number(),
    createdBy: v.id("users"),
    size: v.number(),
  })
    .index("by_mockup", ["mockupId"])
    .index("by_storage", ["storageId"]),

  /** A saved state of a mockup: for each copy, every change from the original copy. */
  mockupVersions: defineTable({
    mockupId: v.id("mockups"),
    number: v.number(),
    createdAt: v.number(),
    authorId: v.id("users"),
    byAi: v.boolean(),
    summary: v.string(),
    threadId: v.optional(v.id("threads")),
    messageId: v.optional(v.id("messages")),
    restoredFrom: v.optional(v.number()),
    edits: v.array(v.object({ snapshotId: v.id("mockupSnapshots"), edits: v.array(mockupEditValidator) })),
  }).index("by_mockup_number", ["mockupId", "number"]),

  /** An existing thread added to a mockup as instructions for it. */
  mockupLinks: defineTable({
    mockupId: v.id("mockups"),
    threadId: v.id("threads"),
    projectId: v.id("projects"),
    linkedBy: v.id("users"),
    linkedAt: v.number(),
  })
    .index("by_mockup", ["mockupId", "threadId"])
    .index("by_thread", ["threadId"]),

  /** Tags used or offered in a project, with their shared groups and automatic grouping state. */
  projectTags: defineTable({
    projectId: v.id("projects"),
    key: v.string(),
    label: v.string(),
    firstUsedAt: v.number(),
    lastUsedAt: v.number(),
    groupIds: v.array(v.id("tagGroups")),
    grouping: v.union(v.literal("pending"), v.literal("ai"), v.literal("starter"), v.literal("human"), v.literal("none")),
    epoch: v.number(),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index("by_project_key", ["projectId", "key"])
    .index("by_project_used", ["projectId", "lastUsedAt"])
    .index("by_project_grouping", ["projectId", "grouping", "nextAttemptAt"])
    .index("by_due", ["grouping", "nextAttemptAt"]),

  /** Shared groups of tags in a project. */
  tagGroups: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    nameKey: v.string(),
    origin: v.union(v.literal("ai"), v.literal("human"), v.literal("starter")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project_name", ["projectId", "nameKey"]),

  /** That a thread has a tag, explicit or written, so search can find threads by tag. */
  threadTags: defineTable({
    projectId: v.id("projects"),
    threadId: v.id("threads"),
    key: v.string(),
  })
    .index("by_thread", ["threadId"])
    .index("by_project_key", ["projectId", "key"]),

  /** A project's AI connection, and whose connection people's requests use. Keys are stored only encrypted (AES-GCM), never returned. */
  aiSettings: defineTable({
    projectId: v.id("projects"),
    ...aiConnectionFields,
    updatedBy: v.string(),
    /** Whose connection requests people start use; absent means `either`. */
    rule: v.optional(v.union(v.literal("project"), v.literal("personal"), v.literal("either"))),
    /** Critiqs AI model ids the project's connection may use; absent means all. */
    allowedModels: v.optional(v.array(v.string())),
  }).index("by_project", ["projectId"]),

  /** A person's own AI connection, one per person. Its key is encrypted bound to the person, never returned. */
  personalAiSettings: defineTable({
    userId: v.id("users"),
    ...aiConnectionFields,
  }).index("by_user", ["userId"]),

  /** A person's connected tracker account, one per person and tracker. Tokens are stored only encrypted (AES-GCM), bound to the person and tracker, never returned. */
  trackerAccounts: defineTable({
    userId: v.id("users"),
    tracker: trackerValidator,
    method: v.union(v.literal("oauth"), v.literal("token")),
    accountId: v.string(),
    accountName: v.string(),
    /** The workspace, organization, or Jira site the account is in, where the tracker has one. */
    site: v.optional(v.object({ id: v.string(), name: v.string() })),
    access: storedTokenValidator,
    refresh: v.optional(storedTokenValidator),
    expiresAt: v.optional(v.number()),
    /** Whether the person's new tickets say they came from Critiqs, by default. */
    attribution: v.boolean(),
    connectedAt: v.number(),
    updatedAt: v.number(),
    /** When `accountName` was last retrieved from the tracker; absent on older rows (falls back to `connectedAt`). */
    profileUpdatedAt: v.optional(v.number()),
    /** Raw provider account ID (e.g. Atlassian `accountId` without `<cloudId>/`) to coordinate GDPR reporting across rows. */
    privacyAccountKey: v.optional(v.string()),
    /** When Atlassian's Personal Data Reporting API last accepted a report for this account. */
    privacyReportedAt: v.optional(v.number()),
    /** Earliest time this account may next be reported to Atlassian's Personal Data Reporting API (respecting `Cycle-Period`). */
    privacyNextReportAt: v.optional(v.number()),
    /** True when Atlassian answered `updated` and a transient `/me` failure left the profile refresh pending without re-reporting. */
    privacyRefreshNeeded: v.optional(v.boolean()),
    /** A personal data reporting run holding this account, so two runs never report it concurrently. */
    privacyLease: v.optional(v.object({ id: v.string(), until: v.number() })),
    /** A token refresh in progress, so only one runs at a time. */
    refreshLease: v.optional(v.object({ id: v.string(), until: v.number() })),
  })
    .index("by_user_tracker", ["userId", "tracker"])
    // Critiqs accounts connected to one tracker account, whoever's: a GitHub sign-in's grant is per GitHub account.
    .index("by_tracker_account", ["tracker", "accountId"])
    // Jira OAuth accounts due for Atlassian's Personal Data Reporting API (absent `privacyNextReportAt` sorts first).
    .index("by_tracker_privacy", ["tracker", "method", "privacyNextReportAt"])
    // Jira accounts waiting on a `/me`-only profile refresh after an `updated` response.
    .index("by_tracker_privacy_refresh", ["tracker", "privacyRefreshNeeded"])
    // Rows sharing one raw Atlassian account ID, across any Critiqs users or Jira sites.
    .index("by_tracker_privacy_key", ["tracker", "privacyAccountKey"]),

  /** A ticket linked to a thread. A pending link, saved before the tracker is called, has empty `externalId`, `key`, and `url`. */
  ticketLinks: defineTable({
    projectId: v.id("projects"),
    threadId: v.id("threads"),
    tracker: trackerValidator,
    externalId: v.string(),
    key: v.string(),
    url: v.string(),
    title: v.string(),
    /** The tracker's workspace, organization, or site ID, to match webhooks. */
    site: v.optional(v.string()),
    state: v.union(v.literal("pending"), v.literal("linked")),
    creationId: v.optional(v.string()),
    creatorAccountId: v.optional(v.string()),
    /** Where a creation was first submitted, such as a GitHub repository, for a retry to look in. */
    destinationId: v.optional(v.string()),
    linkBack: v.optional(v.object({ url: v.string(), title: v.string(), added: v.boolean() })),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    parked: v.optional(v.boolean()),
    status: v.optional(ticketStatusValidator),
    statusCheckedAt: v.optional(v.number()),
    statusChangedAt: v.optional(v.number()),
    /** The tracker's own time the status was current as of; older updates change nothing. */
    statusAsOf: v.optional(v.number()),
    /** The status says the tracker deleted the ticket; an update at the same time never replaces it. */
    statusDeleted: v.optional(v.boolean()),
    /** When opening the thread last started a status check, at most once every few minutes. */
    statusCheckStartedAt: v.optional(v.number()),
    /** Critiqs can't check the status with the linker's account; the status is the last one it knew. */
    statusStale: v.optional(v.boolean()),
    /** A check a status webhook asked for, not yet started, and whether the delivery said the ticket was deleted. */
    statusCheckQueued: v.optional(v.object({ at: v.number() })),
    /** What the tracker's status webhooks filter the ticket by (a Jira project's ID). */
    webhookScope: v.optional(v.string()),
    /** The tracker account the person linked or created it with; status checks use only its token. */
    accountId: v.optional(v.string()),
    linkedBy: v.id("users"),
    linkedAt: v.number(),
    createdFromCritiqs: v.boolean(),
  })
    .index("by_thread_state", ["threadId", "state"])
    .index("by_tracker_external", ["tracker", "externalId"])
    .index("by_creation", ["creationId"])
    .index("by_project", ["projectId"])
    .index("by_linker_tracker_site", ["linkedBy", "tracker", "site"]),

  /** A project's ticket settings. No record means templates off and Resolve when done off. */
  ticketSettings: defineTable({
    projectId: v.id("projects"),
    /** Whether the Create dialog offers the chosen templates; absent means off. */
    templatesOn: v.optional(v.boolean()),
    /** `body` is the text of a template the owners pasted, for trackers without templates of their own (Jira). */
    templates: v.array(v.object({ tracker: trackerValidator, destinationId: v.string(), templateId: v.string(), name: v.string(), body: v.optional(v.string()) })),
    resolveWhenDone: v.boolean(),
    defaults: v.array(v.object({ tracker: trackerValidator, destinationId: v.string(), name: v.string() })),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]),

  /** A tracker sign-in in progress, found by the OAuth state the tracker returns. */
  trackerSignIns: defineTable({
    state: v.string(),
    userId: v.id("users"),
    tracker: trackerValidator,
    expiresAt: v.number(),
    /** The PKCE code verifier, sent only to the tracker with the code. */
    verifier: v.optional(v.string()),
    /** Hash of a secret only the starting interface gets; its window brings it to open the sign-in, and its cookie to finish it. */
    bindingHash: v.optional(v.string()),
    /** When the starting interface's window opened the sign-in; it opens once. */
    openedAt: v.optional(v.number()),
    /** When the tracker sent the window back; kept until its tokens are saved, so disconnecting cancels it. */
    claimedAt: v.optional(v.number()),
    /** The site the person chose to connect (a Jira site's host). */
    site: v.optional(v.string()),
  })
    .index("by_state", ["state"])
    .index("by_expiry", ["expiresAt"])
    .index("by_user", ["userId", "tracker"]),

  /**
   * A status webhook a person's sign-in registered with Jira, which sends
   * webhooks only to those its users register and expires them after 30 days:
   * one per person, tracker, and site, following the projects of the tickets
   * they linked there, renewed on a schedule.
   */
  trackerWebhooks: defineTable({
    userId: v.id("users"),
    tracker: trackerValidator,
    accountId: v.string(),
    site: v.object({ id: v.string(), name: v.string() }),
    /** Jira's ID for the webhook, unique only within its site; empty while the first registration runs. */
    hookId: v.string(),
    scopes: v.array(v.string()),
    expiresAt: v.number(),
    updatedAt: v.number(),
    lease: v.optional(v.object({ id: v.string(), until: v.number() })),
  })
    .index("by_user_tracker_site", ["userId", "tracker", "site.id"])
    // Jira's webhook IDs are unique only within a site: a delivery's webhook is found by its site and ID together.
    .index("by_tracker_site_hook", ["tracker", "site.id", "hookId"])
    .index("by_tracker_host_hook", ["tracker", "site.name", "hookId"])
    .index("by_expiry", ["expiresAt"]),

  /** Critiqs AI credits held while a request's model answers, per payer's counter scope. */
  creditHolds: defineTable({ scope: v.string(), credits: v.number(), expiresAt: v.number() }).index("by_scope_expiry", ["scope", "expiresAt"]),

  /** Short-window counters for operational limits, such as searches per minute. */
  aiRateLimits: defineTable({ key: v.string(), count: v.number(), expiresAt: v.number() })
    .index("by_key", ["key"])
    .index("by_expiry", ["expiresAt"]),

  /** People who have commented in a project; the people who can be mentioned there. */
  participants: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    lastActiveAt: v.number(),
  })
    .index("by_project_user", ["projectId", "userId"])
    .index("by_project_activity", ["projectId", "lastActiveAt"]),

  /**
   * One email owed to one reviewer about one thread. Mentions gather into it
   * for a short pause; once a send is attempted its content and key are fixed.
   */
  deliveries: defineTable({
    recipientId: v.id("users"),
    projectId: v.id("projects"),
    threadId: v.id("threads"),
    status: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("skipped"), v.literal("failed")),
    attempts: v.number(),
    dueAt: v.number(),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    message: v.optional(v.object({ to: v.string(), subject: v.string(), text: v.string(), html: v.string() })),
    /** The email as first prepared, stored as a private file, and the address it goes to. */
    payload: v.optional(v.object({ fileId: v.id("_storage"), to: v.string() })),
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  })
    .index("by_status_due", ["status", "dueAt"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_recipient_thread", ["recipientId", "threadId", "status", "attempts"])
    .index("by_project_status", ["projectId", "status"])
    .index("by_finished", ["finishedAt"]),

  /** An email owed to an organization's admins about its Critiqs AI credits, at most one of each kind per month and plan. */
  planAlerts: defineTable({
    organizationId: v.id("organizations"),
    /** `included`: the plan's credits are used and extra credits are billed; `paused`: no credits are left. */
    kind: v.union(v.literal("included"), v.literal("paused")),
    /** `YYYY-MM` (UTC). */
    month: v.string(),
    /** The plan's name, which keys the alert, and its label for the email. */
    plan: v.string(),
    planLabel: v.string(),
    included: v.number(),
    overage: v.optional(v.object({ cap: v.union(v.number(), v.null()) })),
    projectId: v.optional(v.id("projects")),
    status: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("skipped"), v.literal("failed")),
    attempts: v.number(),
    dueAt: v.number(),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  })
    .index("by_organization_kind_month_plan", ["organizationId", "kind", "month", "plan"])
    .index("by_status_due", ["status", "dueAt"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_project", ["projectId"]),

  /**
   * An organization's Autumn customer (same ID), on deployments that take
   * payment: its subscription as last read from Autumn.
   */
  billingAccounts: defineTable({
    organizationId: v.id("organizations"),
    /** Absent until the customer is first read after it was created. */
    state: v.optional(
      v.object({
        plan: v.union(v.literal("free"), v.literal("plus"), v.literal("pro")),
        pastDue: v.boolean(),
        currentPeriodEnd: v.union(v.number(), v.null()),
        cancelAtPeriodEnd: v.boolean(),
        scheduledPlan: v.union(v.literal("free"), v.literal("plus"), v.literal("pro"), v.null()),
        storageUnits: v.number(),
        storageRenewing: v.number(),
        storageEnding: v.optional(v.array(v.union(v.number(), v.null()))),
      }),
    ),
    /** When the state was read from Autumn; an older read never replaces a newer one. */
    readAt: v.optional(v.number()),
    /** A billing change is in progress until then; another is refused meanwhile. */
    busyUntil: v.optional(v.number()),
    /**
     * Autumn subscription IDs of the storage add-ons set to end because Pro
     * is: keeping Pro keeps them. Only while Pro is set to end; one is
     * forgotten each time the admin removes storage meanwhile.
     */
    storageEndingWithPlan: v.optional(v.array(v.string())),
  }).index("by_organization", ["organizationId"]),

  /**
   * Critiqs Cloud's prices as last read from Autumn's catalog, to show; one
   * row. Autumn owns prices: the daily check reads them again, and the page
   * asks for a read while none has succeeded.
   */
  billingPrices: defineTable({
    /** Absent until a read succeeds. */
    prices: v.optional(billingPricesValidator),
    readAt: v.optional(v.number()),
    /** When the page last asked for a read; it asks at most once a minute. */
    askedAt: v.optional(v.number()),
  }),

  /**
   * Critiqs AI credits a paying organization used, waiting to be reported to
   * Autumn. Written in the same transaction as the charge; each is sent with
   * its own `Idempotency-Key`, so Autumn records it once however often it is sent.
   */
  billingUsage: defineTable({
    organizationId: v.id("organizations"),
    credits: v.number(),
    createdAt: v.number(),
    status: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("failed")),
    attempts: v.number(),
    dueAt: v.number(),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  })
    .index("by_status_due", ["status", "dueAt"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_status_finished", ["status", "finishedAt"]),

  /** The mentions a delivery reports. */
  notifications: defineTable({
    deliveryId: v.id("deliveries"),
    recipientId: v.id("users"),
    messageId: v.id("messages"),
    authorId: v.id("users"),
    createdAt: v.number(),
    /** A mention (absent, from before reply emails, means one) or a reply in a thread the recipient is in. */
    kind: v.optional(v.union(v.literal("mention"), v.literal("reply"))),
  }).index("by_delivery", ["deliveryId"]),

  /** People in a thread (started it, replied, or were mentioned), who get its reply emails. */
  threadFollowers: defineTable({
    threadId: v.id("threads"),
    userId: v.id("users"),
    /** The thread's message count once they joined; replies numbered above it are emailed to them. */
    since: v.number(),
  }).index("by_thread_user", ["threadId", "userId"]),

  /** Replies whose emails to everyone in their thread the background worker is still queuing, a page at a time. */
  replyEmailJobs: defineTable({
    projectId: v.id("projects"),
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    authorId: v.id("users"),
    createdAt: v.number(),
    /** The reply's number in its thread. */
    position: v.number(),
    stage: v.union(v.literal("scan"), v.literal("notify")),
    cursor: v.union(v.string(), v.null()),
  })
    .index("by_created", ["createdAt"])
    .index("by_project", ["projectId"]),

  /** A reviewer's email notification choices. */
  preferences: defineTable({
    userId: v.id("users"),
    mentionEmails: v.boolean(),
    /** Emails about replies in threads the reviewer is in; absent means on. */
    replyEmails: v.optional(v.boolean()),
    mutedProjects: v.array(v.id("projects")),
  }).index("by_user", ["userId"]),

  /** Values a deployment keeps for itself, such as the key that signs mute and unsubscribe links, and each background worker's last run. */
  settings: defineTable({ key: v.string(), value: v.string() }).index("by_key", ["key"]),

  /** Named `@agent` handles configured on a project for tagging bots/agents in comments and replies. */
  projectAgents: defineTable({
    projectId: v.id("projects"),
    handle: v.string(),
    name: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project_handle", ["projectId", "handle"]),

  /** Outgoing agent webhooks configured on a project; secrets are AES-256-GCM encrypted at rest. */
  webhooks: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    url: v.string(),
    enabled: v.boolean(),
    triggers: webhookTriggersValidator,
    secretId: v.string(),
    secret: storedWebhookSecretValidator,
    secretRotatedAt: v.number(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId", "createdAt"]),

  /** Durable outgoing webhook delivery queue and history. */
  webhookDeliveries: defineTable({
    projectId: v.id("projects"),
    webhookId: v.id("webhooks"),
    event: webhookEventValidator,
    threadId: v.union(v.id("threads"), v.null()),
    messageId: v.union(v.id("messages"), v.null()),
    status: webhookDeliveryStatusValidator,
    attempts: v.number(),
    maxAttempts: v.number(),
    dueAt: v.number(),
    claimToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    httpStatus: v.optional(v.union(v.number(), v.null())),
    responseSnippet: v.optional(v.union(v.string(), v.null())),
    error: v.optional(v.union(v.string(), v.null())),
    durationMs: v.optional(v.union(v.number(), v.null())),
    payloadJson: v.string(),
    createdAt: v.number(),
    lastAttemptAt: v.optional(v.union(v.number(), v.null())),
    finishedAt: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_webhook_created", ["webhookId", "createdAt"])
    .index("by_status_due", ["status", "dueAt"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_project_status", ["projectId", "status"])
    .index("by_finished", ["finishedAt"]),

  reactions: defineTable({
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    userId: v.id("users"),
    emoji: v.string(),
  })
    .index("by_thread", ["threadId"])
    .index("by_message_user_emoji", ["messageId", "userId", "emoji"]),

  // Sign-in tables. Only Critiqs's sign-in deployment (the hosted one) uses them.

  /**
   * Reviewers known to the sign-in service. The document ID is the reviewer's
   * permanent Critiqs ID, the token subject every deployment sees; it never
   * changes with the sign-in method or display name.
   */
  reviewers: defineTable({
    /** Verified email address, lowercased. */
    email: v.string(),
    /** The name the reviewer chose to show on their comments. */
    name: v.string(),
    /** Increases with each name change; tokens carry it as `profile_version`. */
    nameVersion: v.number(),
    createdAt: v.number(),
  }).index("by_email", ["email"]),

  /** Transactional sign-in start counters; no untrusted IP headers. */
  signInLimits: defineTable({ key: v.string(), count: v.number(), expiresAt: v.number() })
    .index("by_key", ["key"]).index("by_expiry", ["expiresAt"]),

  /** A sign-in popup or panel in progress: which site asked, its email code, and the reviewer once verified. */
  signInAttempts: defineTable({
    key: v.string(),
    origin: v.string(),
    clientState: v.string(),
    /** Hash of the cookie that ties the attempt to the browser that started it. */
    bindingHash: v.string(),
    createdAt: v.number(),
    /** Left over from WorkOS sign-in; attempts expire within the hour, then this can go. */
    codeVerifier: v.optional(v.string()),
    /** The address the latest code went to. */
    email: v.optional(v.string()),
    /** Codes sent so far, and which one is current. */
    codesSent: v.optional(v.number()),
    codeGeneration: v.optional(v.number()),
    /** Keyed digest of the current code, never the code itself. */
    codeDigest: v.optional(v.string()),
    codeExpiresAt: v.optional(v.number()),
    /** Wrong guesses still allowed, across every code this attempt sends. */
    guessesLeft: v.optional(v.number()),
    /** Set once a code matched; a new reviewer then chooses a name. */
    verifiedEmail: v.optional(v.string()),
    profile: v.optional(profileValidator),
    /** Hash of the token the consent page must return. */
    consentHash: v.optional(v.string()),
    /** Set when this sign-in approves setup on another device rather than signing in to a site. */
    device: v.optional(v.id("deviceGrants")),
    /**
     * Set when one of Critiqs's own panels signs in without a popup. The
     * binding then covers the attempt key and the panel's origin, not a cookie.
     */
    panel: v.optional(v.boolean()),
    /**
     * Enterprise SSO (lib/workos.ts). While the window is away at the identity
     * provider: the hash of the OAuth state it carries, removed when the
     * callback claims it, so a callback works once. From the redirect until the
     * sign-in finishes: the domain the address had, and the organization that
     * claimed it, which the identity provider's answer must still match, and
     * which must still have SSO enabled for the domain at every later step.
     */
    ssoStateHash: v.optional(v.string()),
    ssoExpectedDomain: v.optional(v.string()),
    ssoOrganizationId: v.optional(v.id("organizations")),
    /** Set once the organization's identity provider verified the address, rather than an email code. */
    ssoVerified: v.optional(v.boolean()),
    /**
     * Social sign-in through WorkOS (lib/workos.ts): the provider the window
     * went to, set with `ssoStateHash` (and no expected domain or
     * organization). The provider's answer must come from that provider. Its
     * address then counts as verified the way an email code's does, never as
     * `ssoVerified`.
     */
    socialProvider: v.optional(v.union(v.literal("google"), v.literal("microsoft"), v.literal("apple"))),
    /**
     * A social account seen for the first time (no `socialIdentities` row yet):
     * the provider, the provider's own ID for the person (WorkOS's `idp_id`),
     * and the address and name it claimed. A provider's claim about an address
     * proves nothing, so a code goes to that address, and only a matching code
     * connects the account (`verifyCode`). Cleared when the window turns to
     * another address or way of signing in.
     */
    pendingSocialProvider: v.optional(v.union(v.literal("google"), v.literal("microsoft"), v.literal("apple"))),
    pendingSocialSubject: v.optional(v.string()),
    pendingSocialEmail: v.optional(v.string()),
    pendingSocialName: v.optional(v.string()),
    /**
     * Set with `verifiedEmail` once the code proved the pending social account's
     * address, while a new reviewer still chooses a name; `registerReviewer`
     * then connects the account to the reviewer it creates.
     */
    verifiedSocialProvider: v.optional(v.union(v.literal("google"), v.literal("microsoft"), v.literal("apple"))),
    verifiedSocialSubject: v.optional(v.string()),
    /**
     * A connected social account signed in while reporting an address other
     * than its reviewer's: that address, so each later step also refuses the
     * sign-in once an organization enforces SSO for it. Cleared with the
     * waiting account.
     */
    socialReportedEmail: v.optional(v.string()),
    /**
     * Counts each window sent to an identity provider or social provider
     * (`beginSso`, `beginSocial`). The callback claims the current one, and
     * its answer counts only while no later one replaced it.
     */
    ssoGeneration: v.optional(v.number()),
  })
    .index("by_key", ["key"])
    .index("by_created", ["createdAt"])
    .index("by_sso_state", ["ssoStateHash"]),

  /**
   * A social account (Google, Microsoft, Apple) connected to a reviewer,
   * keyed by the provider's own unchanging ID for the person (WorkOS's
   * `idp_id`), never by the address it reports. Created only after the
   * reviewer proved that address with an email code, once; from then on the
   * account signs that reviewer in directly, whatever address it later reports.
   */
  socialIdentities: defineTable({
    provider: v.union(v.literal("google"), v.literal("microsoft"), v.literal("apple")),
    subject: v.string(),
    reviewerId: v.id("reviewers"),
    /** The address the code proved when the account was connected. */
    email: v.string(),
    createdAt: v.number(),
  })
    .index("by_provider_subject", ["provider", "subject"])
    .index("by_reviewer", ["reviewerId"]),

  /**
   * An organization's enterprise SSO through WorkOS (sso.ts), set up by the
   * operator. While `enabled` and WorkOS is configured, addresses on its
   * domains sign in through its identity provider; `enforced` also refuses
   * them email codes.
   */
  ssoSettings: defineTable({
    organizationId: v.id("organizations"),
    /** WorkOS's ID for the organization, `org_…`. */
    workosOrganizationId: v.string(),
    /** WorkOS's ID for one connection, `conn_…`; when set, only that connection's sign-ins are accepted. */
    workosConnectionId: v.optional(v.string()),
    enabled: v.boolean(),
    enforced: v.boolean(),
    updatedAt: v.number(),
  }).index("by_organization", ["organizationId"]),

  /** The email domains an organization's SSO covers. Each domain belongs to at most one organization. */
  ssoDomains: defineTable({
    /** Lowercased hostname, such as `acme.com`; matched exactly, never as a suffix. */
    domain: v.string(),
    organizationId: v.id("organizations"),
  })
    .index("by_domain", ["domain"])
    .index("by_organization_domain", ["organizationId", "domain"]),

  /**
   * Setup waiting on another device (`critiqs init --remote`): the command
   * line holds a device secret and polls; the person enters a short code in a
   * browser anywhere, signs in, and approves. Both are stored only as hashes.
   */
  deviceGrants: defineTable({
    deviceHash: v.string(),
    userCodeHash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    /** Seconds the command line waits between polls. */
    interval: v.number(),
    lastPolledAt: v.optional(v.number()),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("denied")),
    /** Who approved, once approved. */
    profile: v.optional(profileValidator),
    /**
     * Set when the approver's organization's identity provider verified their
     * address, rather than an email code, with that organization. The poll
     * checks it still has SSO enabled for the address's domain.
     */
    ssoVerified: v.optional(v.boolean()),
    ssoOrganizationId: v.optional(v.id("organizations")),
    /** The approver's `socialReportedEmail`, for the poll to check again. */
    socialReportedEmail: v.optional(v.string()),
    /**
     * Approval keeps the command line signed in (a session, as a site's),
     * for reading feedback with `critiqs sign-in`; setup gets 15 minutes only.
     */
    keepSignedIn: v.optional(v.boolean()),
    /**
     * The backend (an origin) the command line says the approval is for, shown
     * on the approval page. Older command lines don't say.
     */
    backend: v.optional(v.string()),
    /**
     * Where that backend serves screenshots and page copies (an origin; its
     * Convex HTTP actions), also shown on the approval page.
     */
    site: v.optional(v.string()),
  })
    .index("by_device", ["deviceHash"])
    .index("by_user_code", ["userCodeHash"])
    .index("by_expiry", ["expiresAt"]),

  /** Sites a reviewer allowed to use their Critiqs account. */
  siteGrants: defineTable({
    subject: v.string(),
    origin: v.string(),
    grantedAt: v.number(),
  }).index("by_subject_origin", ["subject", "origin"]),

  /** A signed-in component on one site. Refresh tokens are stored only as hashes. */
  sessions: defineTable({
    refreshHash: v.string(),
    origin: v.string(),
    profile: profileValidator,
    createdAt: v.number(),
    /** Ends this long after last use… */
    expiresAt: v.number(),
    /** …but never after this, however often it is used. */
    endsAt: v.optional(v.number()),
    /**
     * Started without a site grant because the origin was one of Critiqs's own
     * panels. It renews only while the origin is still listed.
     */
    firstParty: v.optional(v.boolean()),
  })
    .index("by_refresh_hash", ["refreshHash"])
    .index("by_expiry", ["expiresAt"])
    .index("by_first_party_origin", ["firstParty", "origin"]),

  /**
   * Panel origins that have consent-free sessions, so cleanup can end them
   * once an origin is no longer listed, even if they aren't used meanwhile.
   */
  panelSessionOrigins: defineTable({ origin: v.string() }).index("by_origin", ["origin"]),

  /**
   * Refresh tokens a refresh replaced. Sending one again with exactly the
   * token that replaced it, before that is used, repeats a refresh whose
   * answer was lost; any other use means someone else holds it, and its
   * session ends. Kept until the session's absolute end (at most 90 days
   * after sign-in), however often it is renewed.
   */
  replacedRefreshTokens: defineTable({
    refreshHash: v.string(),
    sessionId: v.id("sessions"),
    nextRefreshHash: v.string(),
    expiresAt: v.number(),
  })
    .index("by_refresh_hash", ["refreshHash"])
    .index("by_expiry", ["expiresAt"]),

  /** Personal read state (F5). Never affects other reviewers or thread status. */
  readStates: defineTable({
    userId: v.id("users"),
    threadId: v.id("threads"),
    lastReadAt: v.number(),
    manualUnread: v.boolean(),
  })
    .index("by_user_thread", ["userId", "threadId"])
    .index("by_thread", ["threadId"]),
});
