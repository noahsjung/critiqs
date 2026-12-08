---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
---

Soft-deleted projects are now permanently erased in the background once their 30-day restore window expires. Both the Convex backend (via an hourly scheduled job) and the self-hosted server (SQLite schema v27 and Postgres schema v3, running automatically on the server's maintenance loop and exposed as `CritiqsHandler.purgeExpiredProjects()`) delete all project-scoped feedback, mockups, review links, shared builds, stored screenshots/files (including R2 captures), and muted-project entries in bounded paginated batches, freeing the organization's image storage quota on erasure while preserving active projects, sign-in sessions, and historical billing/monthly usage counters.
