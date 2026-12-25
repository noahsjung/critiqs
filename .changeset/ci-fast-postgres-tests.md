---
---

Tests only: reuse pre-migrated schemas with `TRUNCATE ... RESTART IDENTITY CASCADE` between sequential Postgres contract tests (plus `synchronous_commit = off` on throwaway test databases) in `packages/server/test/postgres.test.ts`; no shipped package files changed.
