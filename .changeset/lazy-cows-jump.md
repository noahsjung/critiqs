---
critiqs: patch
critiqs-react: patch

---

Send one round trip less in every database transaction on self-hosted servers that use Postgres, so each request waits less when the database is on another machine.
