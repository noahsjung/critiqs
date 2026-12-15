---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Add backend, schema, and cross-storage parity for admin-managed project-level access and invitations:

- Add member project scopes (`all` | `specific`), project audience `invited` alongside `organization` and `anyone`, explicit `projectMemberships`, and project-scoped `projectInvites` across Convex, SQLite (schema v29), and Postgres (schema v5).
- Enforce unified `inProjectTeam` and `canReview` access rules across project reads, creation (`specific` org members cannot create projects in that org, while still allowed in their personal home org), workspace listing, sites/review links, extension address lookup, thread pages, `@mentions`, and mention/reply email delivery.
- Add `projects:access`, `projects:addMember`, `projects:removeMember`, `projects:invite`, `projects:withdrawInvite`, `organizations:memberProjects`, `organizations:setMemberProjectScope`, and extended `organizations:invite` (`projectScope` + `projectIds`) with split control (org admins manage external invites; non-admin project creators manage existing org members), permanent purge cleanup, and `/critiqs/config` capability `projectAccess: true`.
