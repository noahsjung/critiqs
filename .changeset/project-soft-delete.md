---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Project owners and creators can now soft-delete a project and restore it within 30 days. Soft-deleting hides the project from active queries, blocks mutations and widget health checks (`project: "missing"`), immediately releases the organization's active project slot, revokes active review links and builds, cancels pending mention and reply emails, and notifies organization admins by email. Restoring re-enforces active project quota so delete -> create -> restore cannot bypass plan limits. Both Convex and the self-hosted server (SQLite schema v26 and Postgres schema v2) support soft delete and restore, and `/critiqs/config` advertises `projectDeletion: true`. All existing endpoints and earlier packages continue to work unchanged.
