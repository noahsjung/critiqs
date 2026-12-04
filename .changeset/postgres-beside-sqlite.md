---
"critiqs": minor
"critiqs-react": minor
---

`critiqs/server` (and `critiqs-react/server`) can store feedback in Postgres, for several servers sharing one database: pass a `postgres://` or `postgresql://` URL as `database`, or a driver from `pgDriver(pool)` (node-postgres) or `bunPgDriver(sql)` (Bun's built-in client). Under Bun a URL needs nothing else; under Node, install `pg` in your app. Critiqs creates its tables on first start, once even when several servers start together, and refuses a database a newer Critiqs wrote. Every operation runs in its own serializable transaction and runs again when another server's changes conflict with it, and each server's clients see changes made through the others when they next check. Servers take turns sending mention emails by claiming each one in the database for two minutes, and pass the same idempotency key to your mail provider each time an email is tried, so a provider that honors the key (Resend does) delivers it once even when a server stalls past its claim and another sends it again. SQLite files keep working as before; the version clients check is now kept in the database, so it carries on after a restart.
