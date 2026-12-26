---
critiqs: patch
critiqs-react: patch

---

Load the thread list faster on self-hosted servers that use Postgres when a project has more than 40 threads: the person's access is now checked once for each request, instead of again for every 40 threads.
