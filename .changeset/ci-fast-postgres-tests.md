---
---

Tests only: disable `synchronous_commit` on throwaway Postgres test databases in `packages/server/test/postgres.test.ts` to eliminate WAL fsync commit stalls; no shipped package files changed.
