// A host app's own server with Critiqs inside it, storing feedback in the
// Postgres database DATABASE_URL names. Run it more than once, on other ports,
// and every copy shares that database: what one copy's reviewers change, the
// others' see on their next check. The prototype passes backend="/critiqs" to <Critiqs />.
import { createCritiqsHandler } from "critiqs-react/server";

const database = process.env.DATABASE_URL;
if (!database?.startsWith("postgres://") && !database?.startsWith("postgresql://")) {
  throw new Error("Set DATABASE_URL to a Postgres database, such as postgres://postgres:critiqs@127.0.0.1:5432/critiqs.");
}

// Critiqs creates its tables in the database the first time it starts. Under
// Bun it connects with Bun's built-in client; under Node, install `pg`.
const critiqs = await createCritiqsHandler({
  database,
  // With a Resend key, reviewers get sign-in codes and mention emails by email.
  ...(process.env.RESEND_API_KEY && process.env.CRITIQS_EMAIL_FROM
    ? { email: { resendApiKey: process.env.RESEND_API_KEY, from: process.env.CRITIQS_EMAIL_FROM } }
    : { developmentSignIn: true }),
});

const site = new URL(process.env.STATIC_DIR ?? "../pilot/dist/", import.meta.url).pathname;
const server = Bun.serve({
  port: Number(process.env.PORT ?? 4320),
  // This computer only: development sign-in shows codes to anyone who can reach it.
  hostname: "127.0.0.1",
  async fetch(request, server) {
    const { pathname } = new URL(request.url);
    if (pathname === "/critiqs" || pathname.startsWith("/critiqs/")) {
      return critiqs.fetch(request, { remoteAddress: server.requestIP(request)?.address });
    }
    const file = Bun.file(`${site}${pathname === "/" ? "index.html" : pathname.slice(1)}`);
    // The prototype routes in the browser, so unknown paths get its page.
    return new Response((await file.exists()) && !pathname.includes("..") ? file : Bun.file(`${site}index.html`));
  },
});
console.log(`The prototype, with Critiqs self-hosted on Postgres, is at http://localhost:${server.port}/`);

// Closes the database connections when the server stops.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    critiqs.close();
    void server.stop().then(() => process.exit(0));
  });
}
