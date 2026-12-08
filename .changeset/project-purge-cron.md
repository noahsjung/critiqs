---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
---

Expired soft-deleted projects (`deletedAt != null && purgeAfter <= now`) are now permanently erased in the background after their 30-day restore window ends. On Convex, an hourly scheduled cron (`projectPurge.run`) removes Cloudflare R2 `captureFiles` objects (including attached captures and thumbnails) in bounded action batches and then erases all project-scoped tables, Convex `_storage` blobs, and `preferences.mutedProjects` references in bounded mutation batches before freeing `captureBytes` storage quota and deleting the project row last. On self-hosted SQLite (schema v27) and Postgres (schema v3), `purgeExpiredProjects` erases all project-scoped tables, FTS/search indexes, stored `files` BLOBs, and `preferences.muted_projects` references in bounded transactions, runs automatically on the server's maintenance tick, and is exposed on `CritiqsHandler.purgeExpiredProjects()`. Historical monthly and billing usage counters, sign-in records, and active projects stay untouched.
