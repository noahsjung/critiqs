---
critiqs-react: patch

---

Self-hosted servers with Critiqs's own sign-in now look up who is asking in the same database transaction as what they ask for. On Postgres, most requests make 3 fewer round trips to the database, and the check each open tab repeats makes 4 fewer. A request that Postgres runs again after a conflict looks the session up again, so it is refused if the person signed out meanwhile.
