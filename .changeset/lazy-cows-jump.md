---
critiqs: patch
critiqs-react: patch

---

Self-hosted servers that use Postgres through a database URL or `pgDriver` now make one round trip less in every store transaction, so each request waits less when the database is on another machine. Your own `PgDriver`, and `bunPgDriver`, get the same queries as before.
