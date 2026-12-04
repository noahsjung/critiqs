# Self-hosting Critiqs on Postgres

The pilot prototype served by its own Bun server, with Critiqs inside it
storing feedback in Postgres. Use Postgres when more than one copy of your
server runs, such as behind a load balancer or in several regions; one server
on one machine can keep using a SQLite file (see `../self-host`).

1. Start a Postgres database, for example in Docker:

   ```sh
   docker run -d --name critiqs-postgres -e POSTGRES_PASSWORD=critiqs -e POSTGRES_DB=critiqs -p 127.0.0.1:5432:5432 postgres:16-alpine
   ```

2. Build the prototype, and start two servers on the same database:

   ```sh
   bun run build
   DATABASE_URL=postgres://postgres:critiqs@127.0.0.1:5432/critiqs PORT=4320 bun server.ts
   DATABASE_URL=postgres://postgres:critiqs@127.0.0.1:5432/critiqs PORT=4321 bun server.ts
   ```

3. Open http://localhost:4320/ and http://localhost:4321/. A comment left
   through one appears in the other at its next check, a few seconds later.

Critiqs creates its tables the first time it starts, once even when several
servers start together, in a schema of its own named `critiqs`, so they can
share a database with your app's tables. Under Node, install `pg` in your app; Bun needs
nothing else. To pass your own pool, with TLS settings for example, give
`database: pgDriver(new pg.Pool({ connectionString, ssl }))`, with `pgDriver`
from `critiqs/server`.
