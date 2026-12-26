---
critiqs: patch
critiqs-react: patch

---

Load long thread lists faster on self-hosted servers that use Postgres: the server now reads a project's threads 200 at a time instead of 40, so a project with 41 or more takes fewer round trips to the database.
