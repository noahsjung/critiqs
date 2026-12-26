---
critiqs: patch
critiqs-react: patch

---

Self-hosted servers with Critiqs's own sign-in now look up who is asking in the same database transaction that reads what they asked for. On Postgres, loading a project, its threads, or a screenshot makes 3 fewer round trips to the database, and the check each open tab repeats makes 4 fewer. Changes such as comments work as before.
