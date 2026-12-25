---
---

Split and parallelize the CI workflow across sharded runners, move ephemeral CI Postgres to RAM tmpfs with synchronous_commit=off, and preserve the required `check` status check via an aggregator gate (CI workflow only; no shipped package changes).
