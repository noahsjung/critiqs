import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCritiqsHandler, type CritiqsHandler } from "@critiqs/server/http";
import { parseCommand, runCli, USAGE } from "../bin/cli.mjs";
import { CLOUD_PROJECTS_NOTE, SELF_HOSTED_PROJECT_ID_PATTERN, SELF_HOSTED_PROJECTS_NOTE } from "../bin/self-hosted.mjs";
import { CLOUD_BACKEND_URL } from "../bin/setup.mjs";

const folders: string[] = [];
const handlers: CritiqsHandler[] = [];
afterEach(() => {
  for (const handler of handlers.splice(0)) handler.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function nextAppRouter({ src = false, ts = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "critiqs-self-hosted-next-"));
  folders.push(root);
  const appDir = join(root, src ? "src/app" : "app");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "my-next-app", dependencies: { next: "^15.0.0", react: "^19.0.0", "critiqs-react": "0.6.0" } }));
  if (ts) writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "preserve" } }));
  const ext = ts ? "tsx" : "jsx";
  writeFileSync(
    join(appDir, `layout.${ext}`),
    `export default function RootLayout({ children }${ts ? ": { children: React.ReactNode }" : ""}) {\n  return <html lang="en"><body>{children}</body></html>;\n}\n`,
  );
  return { root, layout: join(appDir, `layout.${ext}`) };
}

function nextPagesRouter() {
  const root = mkdtempSync(join(tmpdir(), "critiqs-self-hosted-pages-"));
  folders.push(root);
  mkdirSync(join(root, "pages"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "pages-app", dependencies: { next: "^15.0.0", react: "^19.0.0", "critiqs-react": "0.6.0" } }));
  writeFileSync(join(root, "tsconfig.json"), "{}");
  writeFileSync(
    join(root, "pages/_app.tsx"),
    `import type { AppProps } from "next/app";\nexport default function App({ Component, pageProps }: AppProps) {\n  return <Component {...pageProps} />;\n}\n`,
  );
  return root;
}

function viteReactApp() {
  const root = mkdtempSync(join(tmpdir(), "critiqs-self-hosted-vite-"));
  folders.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "vite-proto", dependencies: { react: "^19.0.0", "critiqs-react": "0.6.0" }, devDependencies: { vite: "^6.0.0" } }));
  writeFileSync(join(root, "tsconfig.json"), "{}");
  writeFileSync(
    join(root, "src/main.tsx"),
    `import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n`,
  );
  return root;
}

test("CLI help and command parser document and parse self-hosted flags and Cloud vs. Self-hosted split", () => {
  expect(USAGE).toContain(CLOUD_PROJECTS_NOTE);
  expect(USAGE).toContain(SELF_HOSTED_PROJECTS_NOTE);
  expect(parseCommand(["init", "--self-hosted"])).toMatchObject({ command: "init", target: "self-hosted:sqlite" });
  expect(parseCommand(["init", "--self-hosted=sqlite"])).toMatchObject({ command: "init", target: "self-hosted:sqlite" });
  expect(parseCommand(["init", "--self-hosted=postgres"])).toMatchObject({ command: "init", target: "self-hosted:postgres" });
  expect(parseCommand(["init", "--self-hosted", "postgres"])).toMatchObject({ command: "init", target: "self-hosted:postgres" });
  expect(parseCommand(["init", "--sqlite"])).toMatchObject({ command: "init", target: "self-hosted:sqlite" });
  expect(parseCommand(["init", "--postgres"])).toMatchObject({ command: "init", target: "self-hosted:postgres" });
  expect(parseCommand(["init", "--self-hosted", "--project", "p_0123456789abcdef0123456789abcdef"])).toMatchObject({
    command: "init",
    target: "self-hosted:sqlite",
    project: "p_0123456789abcdef0123456789abcdef",
  });
  expect(parseCommand(["init", "--self-hosted=mysql"])).toEqual({ error: "--self-hosted accepts sqlite or postgres." });
});

test("single-pass SQLite init scaffolds Next.js App Router /critiqs, wires env + backend, and states the self-hosted split", async () => {
  const { root, layout } = nextAppRouter();
  const out: string[] = [];
  const code = await runCli(["init", "--self-hosted"], { cwd: root, print: (line) => out.push(line) });
  expect(code).toBe(0);

  const envLocal = readFileSync(join(root, ".env.local"), "utf8");
  const match = /^NEXT_PUBLIC_CRITIQS_PROJECT_ID=(p_[0-9a-f]{32})$/m.exec(envLocal);
  expect(match).not.toBeNull();
  const projectId = match![1]!;
  expect(SELF_HOSTED_PROJECT_ID_PATTERN.test(projectId)).toBe(true);

  const layoutSource = readFileSync(layout, "utf8");
  expect(layoutSource).toContain('backend="/critiqs"');
  expect(layoutSource).toContain("process.env.NEXT_PUBLIC_CRITIQS_PROJECT_ID");
  expect(layoutSource).toContain("requireProjectId");

  const routeFile = join(root, "app/critiqs/[[...critiqs]]/route.ts");
  expect(existsSync(routeFile)).toBe(true);
  const routeSource = readFileSync(routeFile, "utf8");
  expect(routeSource).toContain('import { createCritiqsHandler } from "critiqs-react/server"');
  expect(routeSource).toContain('process.env.CRITIQS_DATABASE_URL || "critiqs.sqlite"');
  expect(routeSource).toContain("process.env.NEXT_PUBLIC_CRITIQS_PROJECT_ID");
  expect(routeSource).toContain('name: "my-next-app"');
  new Bun.Transpiler({ loader: "ts" }).transformSync(routeSource);

  const text = out.join("\n");
  expect(text).toContain(SELF_HOSTED_PROJECTS_NOTE);
  expect(text).toContain("no second critiqs init needed");

  // Re-running init is idempotent and never overwrites a customized route file.
  writeFileSync(routeFile, `${routeSource}\n// custom edit\n`);
  const rerunOut: string[] = [];
  const rerunCode = await runCli(["init", "--self-hosted"], { cwd: root, print: (line) => rerunOut.push(line) });
  expect(rerunCode).toBe(0);
  expect(readFileSync(join(root, ".env.local"), "utf8")).toContain(`NEXT_PUBLIC_CRITIQS_PROJECT_ID=${projectId}`);
  expect(readFileSync(routeFile, "utf8")).toContain("// custom edit");
  expect(rerunOut.join("\n")).toContain("already uses self-hosted project");
  expect(rerunOut.join("\n")).toContain(SELF_HOSTED_PROJECTS_NOTE);
});

test("single-pass Postgres init scaffolds Postgres handler in src/app and instructs setting CRITIQS_DATABASE_URL", async () => {
  const { root } = nextAppRouter({ src: true });
  const out: string[] = [];
  const code = await runCli(["init", "--postgres", "--name", "Team Portal"], { cwd: root, print: (line) => out.push(line) });
  expect(code).toBe(0);

  const routeFile = join(root, "src/app/critiqs/[[...critiqs]]/route.ts");
  expect(existsSync(routeFile)).toBe(true);
  const routeSource = readFileSync(routeFile, "utf8");
  expect(routeSource).toContain("Set CRITIQS_DATABASE_URL (or DATABASE_URL) to your Postgres connection URL");
  expect(routeSource).toContain('name: "Team Portal"');
  new Bun.Transpiler({ loader: "ts" }).transformSync(routeSource);

  const text = out.join("\n");
  expect(text).toContain("Uses Postgres");
  expect(text).toContain("CRITIQS_DATABASE_URL");
  expect(text).toContain("pg package");
  expect(text).toContain(SELF_HOSTED_PROJECTS_NOTE);
});

test("single-pass Next.js Pages Router init mounts at /api/critiqs and Vite SPA scaffolds critiqs.server.ts", async () => {
  const pagesRoot = nextPagesRouter();
  expect(await runCli(["init", "--sqlite"], { cwd: pagesRoot, print: () => {} })).toBe(0);
  expect(readFileSync(join(pagesRoot, "pages/_app.tsx"), "utf8")).toContain('backend="/api/critiqs"');
  const pagesRoute = join(pagesRoot, "pages/api/critiqs/[[...critiqs]].ts");
  expect(existsSync(pagesRoute)).toBe(true);
  const pagesSource = readFileSync(pagesRoute, "utf8");
  expect(pagesSource).toContain("bodyParser: false");
  expect(pagesSource).toContain("toNodeListener");
  new Bun.Transpiler({ loader: "ts" }).transformSync(pagesSource);

  const viteRoot = viteReactApp();
  const viteOut: string[] = [];
  expect(await runCli(["init", "--self-hosted"], { cwd: viteRoot, print: (line) => viteOut.push(line) })).toBe(0);
  expect(readFileSync(join(viteRoot, "src/main.tsx"), "utf8")).toContain('backend="/critiqs"');
  const serverFile = join(viteRoot, "critiqs.server.ts");
  expect(existsSync(serverFile)).toBe(true);
  const serverSource = readFileSync(serverFile, "utf8");
  expect(serverSource).toContain("export async function critiqsNodeListener");
  expect(serverSource).toContain("export async function critiqsFetch");
  new Bun.Transpiler({ loader: "ts" }).transformSync(serverSource);
  expect(viteOut.join("\n")).toContain("critiqsNodeListener");
});

test("interactive hosting picker clearly explains Cloud vs. Self-hosted and routes each choice", async () => {
  const questions: string[] = [];

  // Choice 2: Self-hosted (SQLite)
  const sqliteApp = nextAppRouter();
  const sqliteOut: string[] = [];
  const sqliteCode = await runCli(["init"], {
    cwd: sqliteApp.root,
    print: (line) => sqliteOut.push(line),
    ask: async (question) => {
      questions.push(question);
      return "2";
    },
  });
  expect(sqliteCode).toBe(0);
  expect(questions[0]).toContain("critiqs.app/projects");
  expect(questions[0]).toContain("do not appear on critiqs.app/projects");
  expect(existsSync(join(sqliteApp.root, "app/critiqs/[[...critiqs]]/route.ts"))).toBe(true);

  // Choice 3: Self-hosted (Postgres)
  const pgApp = nextAppRouter();
  const pgCode = await runCli(["init"], {
    cwd: pgApp.root,
    print: () => {},
    ask: async () => "3",
  });
  expect(pgCode).toBe(0);
  expect(readFileSync(join(pgApp.root, "app/critiqs/[[...critiqs]]/route.ts"), "utf8")).toContain("Postgres");

  // Choice 1 (or Enter): Critiqs Cloud, printing the Cloud projects note on completion
  const cloudApp = viteReactApp();
  const cloudOut: string[] = [];
  const cloudFetch = (async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.endsWith("/critiqs/config")) return Response.json({ signInUrl: "https://brazen-snail-591.convex.site", protocol: 5, deviceSignIn: true });
    if (url.endsWith("/auth/device/start")) {
      return Response.json({
        deviceCode: "secret",
        userCode: "BCDF-GHJK",
        expiresIn: 600,
        interval: 1,
        backend: CLOUD_BACKEND_URL,
        site: "https://brazen-snail-591.convex.site",
      });
    }
    if (url.endsWith("/auth/device/token")) {
      return Response.json({
        accessToken: "access",
        expiresAt: Date.now() + 60_000,
        reviewer: { name: "Dana", email: "dana@example.com" },
        backend: CLOUD_BACKEND_URL,
        site: "https://brazen-snail-591.convex.site",
      });
    }
    if (url.endsWith("/api/query")) return Response.json({ status: "success", value: { page: [], isDone: true, continueCursor: "" } });
    if (url.endsWith("/api/mutation")) return Response.json({ status: "success", value: body.path === "projects:create" ? "js71q5kzssedhq0rp6myv7zdf58gbb1t" : "Dana" });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const cloudCode = await runCli(["init", "--remote"], {
    cwd: cloudApp,
    print: (line) => cloudOut.push(line),
    fetchFn: cloudFetch,
    sleep: async () => {},
    ask: async () => "",
  });
  expect(cloudCode).toBe(0);
  expect(cloudOut.join("\n")).toContain(CLOUD_PROJECTS_NOTE);
});

test("end-to-end: single-pass init -> start SQLite server with generated projectId -> first user comments immediately", async () => {
  const { root } = nextAppRouter();
  const jsonOut: string[] = [];
  const code = await runCli(["init", "--self-hosted", "--name", "E2E Prototype", "--json"], {
    cwd: root,
    print: (line) => jsonOut.push(line),
  });
  expect(code).toBe(0);
  const parsed = JSON.parse(jsonOut.join("\n"));
  expect(parsed).toMatchObject({
    ok: true,
    selfHosted: true,
    database: "sqlite",
    projectName: "E2E Prototype",
    backendUrl: "/critiqs",
  });
  const projectId = parsed.projectId as string;
  expect(SELF_HOSTED_PROJECT_ID_PATTERN.test(projectId)).toBe(true);

  // Start a real Critiqs SQLite server on disk using the exact projectId and name init wired.
  const dbPath = join(root, "critiqs.sqlite");
  const identify = (request: Request) => {
    const who = request.headers.get("X-User");
    if (who === "first") return { id: "u1", name: "First Reviewer", email: "first@example.com" };
    if (who === "second") return { id: "u2", name: "Second Reviewer", email: "second@example.com" };
    return null;
  };
  const handler = await createCritiqsHandler({
    database: dbPath,
    basePath: "/critiqs",
    identify,
    project: { id: projectId, name: "E2E Prototype" },
  });
  handlers.push(handler);

  // Connect against the running server with `init --backend` using the same --project ID.
  const secondApp = viteReactApp();
  const connectOut: string[] = [];
  const connectCode = await runCli(["init", "--backend", "http://localhost:3000/critiqs", "--project", projectId], {
    cwd: secondApp,
    print: (line) => connectOut.push(line),
    fetchFn: ((input: string | URL, init?: RequestInit) => handler.fetch(new Request(String(input), init))) as typeof fetch,
  });
  expect(connectCode).toBe(0);
  expect(existsSync(join(secondApp, "critiqs.server.ts"))).toBe(false);
  expect(connectOut.join("\n")).toContain("Connected to your running self-hosted server");

  // First user opens the app and posts a comment right away — no second init required!
  const api = async (who: string, name: string, body: unknown) => {
    const res = await handler.fetch(
      new Request(`http://localhost:3000/critiqs/api/${name}`, {
        method: "POST",
        headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "http://localhost:3000", "X-User": who },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  const anchor = {
    screen: "home",
    viewState: {},
    target: {
      purposeId: "home.save",
      recordKey: null,
      clues: { tagName: "button", role: "button", label: "Save", path: "main:1/button:1" },
    },
    scope: "shared",
    evidence: {
      url: "http://localhost:3000/home",
      viewport: { width: 1280, height: 720 },
      marker: null,
      capturedAt: 1,
      revision: "v1",
      persona: null,
      userAgent: null,
    },
  };
  const thread = await api("first", "createThread", {
    projectId,
    anchor,
    body: "Works in one pass!",
    tags: [],
    capture: { status: "failed", failureReason: "test" },
  });
  expect(thread.status).toBe(200);
  expect((await api("first", "threads", { projectId })).body.value).toHaveLength(1);
  // Second user is refused under safe organization-only default until invited.
  expect((await api("second", "threads", { projectId })).status).toBe(403);

  // Restart server on the same SQLite file: comment and ownership survive, no duplicate project created.
  handler.close();
  const restarted = await createCritiqsHandler({
    database: dbPath,
    basePath: "/critiqs",
    identify,
    project: { id: projectId, name: "E2E Prototype" },
  });
  handlers.push(restarted);
  const resAfter = await restarted.fetch(
    new Request("http://localhost:3000/critiqs/api/threads", {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "http://localhost:3000", "X-User": "first" },
      body: JSON.stringify({ projectId }),
    }),
  );
  expect(resAfter.status).toBe(200);
  expect((await resAfter.json()).value).toHaveLength(1);
});

test("custom --project validation and existing manual / doctor / sign-in guardrails stay intact", async () => {
  const { root } = nextAppRouter();
  const badOut: string[] = [];
  expect(await runCli(["init", "--self-hosted", "--project", "js71q5kzssedhq0rp6myv7zdf58gbb1t"], { cwd: root, print: (l) => badOut.push(l) })).toBe(1);
  expect(badOut.join("\n")).toContain('Use "p_" followed by 32 lowercase hex digits');

  // Standalone --project connects an existing project ID without sign-in.
  expect(await runCli(["init", "--project", "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"], { cwd: root, print: () => {} })).toBe(0);
  expect(readFileSync(join(root, ".env.local"), "utf8")).toContain("NEXT_PUBLIC_CRITIQS_PROJECT_ID=p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

  // doctor and sign-in reject --self-hosted with usage code 2.
  expect(await runCli(["doctor", "--self-hosted"], { cwd: root, print: () => {} })).toBe(2);
  expect(await runCli(["sign-in", "--self-hosted"], { cwd: root, print: () => {} })).toBe(2);
});
