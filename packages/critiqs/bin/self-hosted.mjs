/**
 * Single-pass self-hosted setup (SQLite and Postgres) and plain-language Cloud
 * vs. Self-hosted copy for `critiqs init`. Dependency-free so it runs under
 * Node and Bun without a build.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chooseWiring, envTargetOf, isFile, isFolder, readLocalValue, readUsage, shown, UNRECOGNIZED, workspaceApps, workspaceRefusal, writeConnection } from "./app.mjs";
import { checkWritable, describeApp } from "./env.mjs";
import { isValidProjectId } from "./init.mjs";
import { checkProjectName, CLOUD_BACKEND_URL, isLocalAddress, resolveBackend, SetupError, shortenProjectName } from "./setup.mjs";

/** Self-hosted project ID format: `p_` followed by 32 lowercase hex digits. */
export const SELF_HOSTED_PROJECT_ID_PATTERN = /^p_[0-9a-f]{32}$/;

/** Plain-language explanation of where Critiqs Cloud projects live. */
export const CLOUD_PROJECTS_NOTE = "Critiqs Cloud: projects live in critiqs.app/projects.";

/** Plain-language explanation of where self-hosted (SQLite / Postgres) projects live. */
export const SELF_HOSTED_PROJECTS_NOTE =
  "Self-hosted (SQLite / Postgres): projects live in your own database and are managed directly inside your app's Critiqs sidebar — they do not appear on critiqs.app/projects.";

/** Generates a valid self-hosted project ID matching the server and client validators. */
export function generateSelfHostedProjectId() {
  return `p_${randomBytes(16).toString("hex")}`;
}

export function isSelfHostedProjectId(id) {
  return typeof id === "string" && SELF_HOSTED_PROJECT_ID_PATTERN.test(id);
}

/** Parses a CLI target value into a self-hosted database choice, or null if not a self-hosted target. */
export function parseSelfHostedTarget(target) {
  if (target === "self-hosted" || target === "self-hosted:sqlite") return "sqlite";
  if (target === "self-hosted:postgres") return "postgres";
  return null;
}

/**
 * Interactive hosting prompt shown when `critiqs init` runs in a terminal with
 * no explicit hosting flag and no existing backend in code.
 */
export async function chooseHosting(io) {
  const answer = await io.ask(
    "Where should Critiqs store this project's feedback?\n" +
      `  1. Critiqs Cloud (default) — ${CLOUD_PROJECTS_NOTE} No database or email setup needed.\n` +
      `  2. Self-hosted (SQLite) — ${SELF_HOSTED_PROJECTS_NOTE}\n` +
      `  3. Self-hosted (Postgres) — ${SELF_HOSTED_PROJECTS_NOTE}\n` +
      "  4. Self-hosted (your own Convex) — Deploy Critiqs to your own Convex account.\n" +
      "Choose [1]: ",
  );
  if (answer === "" || answer === "1") return "cloud";
  if (answer === "2") return "self-hosted:sqlite";
  if (answer === "3") return "self-hosted:postgres";
  if (answer === "4") return "own-convex";
  throw new SetupError("No hosting option was chosen, so nothing was changed. Run init again, or pass --cloud, --self-hosted, --sqlite, --postgres, or --own-convex.");
}

function usesTypeScript(root, usageFile) {
  if (existsSync(join(root, "tsconfig.json"))) return true;
  return typeof usageFile === "string" && /\.[cm]?tsx?$/.test(usageFile);
}

function serverImportFor(adapter) {
  return adapter.install.ecosystem === "npm" && adapter.install.packages.includes("critiqs-react") ? "critiqs-react/server" : "critiqs/server";
}

function hasDir(root, rel) {
  return isFolder(join(root, rel));
}

/**
 * Chooses the default mount path for a self-hosted handler in `root`.
 * Next.js Pages Router only serves API routes under `/api/*`, so it uses `/api/critiqs`.
 */
export function defaultSelfHostedBasePath(root, adapter) {
  if (adapter.id === "next") {
    const hasApp = hasDir(root, "app") || hasDir(root, "src/app");
    const hasPages = hasDir(root, "pages") || hasDir(root, "src/pages");
    if (!hasApp && hasPages) return "/api/critiqs";
  }
  return "/critiqs";
}

function normalizeBasePath(basePath) {
  const cleaned = `/${String(basePath).replace(/^\/+|\/+$/g, "")}`;
  return cleaned === "/" ? "/critiqs" : cleaned;
}

function databaseSetupLines(database) {
  if (database === "postgres") {
    return [
      'const database = process.env.CRITIQS_DATABASE_URL || process.env.DATABASE_URL || "";',
      'if (!database) throw new Error("Set CRITIQS_DATABASE_URL (or DATABASE_URL) to your Postgres connection URL before starting Critiqs.");',
    ];
  }
  return ['const database = process.env.CRITIQS_DATABASE_URL || "critiqs.sqlite";'];
}

function checkWritableTarget(file) {
  if (existsSync(file)) {
    checkWritable(file);
    return;
  }
  let dir = dirname(file);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  accessSync(dir, constants.W_OK);
  if (!isFolder(dir)) throw new Error(`${dir} is not a folder.`);
}

function projectConfigLines({ envVar, projectId, projectName, reviewUrl }) {
  const idExpr = envVar ? `process.env.${envVar}` : JSON.stringify(projectId);
  const fields = [`id: projectId`, `name: ${JSON.stringify(projectName)}`];
  if (reviewUrl) fields.push(`reviewUrl: ${JSON.stringify(reviewUrl)}`);
  return [
    `const projectId = ${idExpr};`,
    `const project = projectId ? { ${fields.join(", ")} } : undefined;`,
  ];
}

function handlerFactoryLines({ database, basePath, envVar, projectId, projectName, reviewUrl, ts, exportName = "getCritiqsHandler" }) {
  const dbLines = databaseSetupLines(database);
  const projLines = projectConfigLines({ envVar, projectId, projectName, reviewUrl });
  const globalDecl = ts
    ? [
        "const globalForCritiqs = globalThis as typeof globalThis & {",
        "  __critiqsHandler?: ReturnType<typeof createCritiqsHandler>;",
        "};",
      ]
    : ["const globalForCritiqs = globalThis;"];
  return [
    ...globalDecl,
    "",
    `${exportName ? `export ` : ""}function ${exportName || "getHandler"}() {`,
    "  if (!globalForCritiqs.__critiqsHandler) {",
    ...dbLines.map((line) => `    ${line}`),
    ...projLines.map((line) => `    ${line}`),
    "    const email =",
    "      process.env.RESEND_API_KEY && process.env.CRITIQS_EMAIL_FROM",
    "        ? { resendApiKey: process.env.RESEND_API_KEY, from: process.env.CRITIQS_EMAIL_FROM }",
    "        : undefined;",
    "    globalForCritiqs.__critiqsHandler = createCritiqsHandler({",
    "      database,",
    `      basePath: ${JSON.stringify(basePath)},`,
    "      ...(email ? { email } : {}),",
    '      developmentSignIn: process.env.NODE_ENV !== "production",',
    "      ...(project ? { project } : {}),",
    "    }).catch((error) => {",
    "      globalForCritiqs.__critiqsHandler = undefined;",
    "      throw error;",
    "    });",
    "  }",
    "  return globalForCritiqs.__critiqsHandler;",
    "}",
  ];
}

function remoteAddressHelper(ts) {
  const param = ts ? "request: Request" : "request";
  return [
    `function remoteAddressOf(${param}) {`,
    '  if (process.env.NODE_ENV === "production") return undefined;',
    "  const host = new URL(request.url).hostname;",
    '  return host === "localhost" || host === "127.0.0.1" || host === "::1" ? "127.0.0.1" : undefined;',
    "}",
  ];
}

/**
 * Plans the `/critiqs` server route or handler scaffold for `root`.
 * Never overwrites an existing file.
 */
export function planServerScaffold({ root, adapter, database, basePath, projectId, projectName, envVar, reviewUrl = null, usageFile = null }) {
  const ts = usesTypeScript(root, usageFile);
  const ext = ts ? "ts" : "js";
  const serverImport = serverImportFor(adapter);
  const normalizedBase = normalizeBasePath(basePath);
  const segments = normalizedBase.slice(1).split("/");

  // Next.js App Router
  if (adapter.id === "next" && (hasDir(root, "app") || hasDir(root, "src/app"))) {
    const appDir = hasDir(root, "src/app") ? "src/app" : "app";
    const file = join(root, appDir, ...segments, "[[...critiqs]]", `route.${ext}`);
    const reqParam = ts ? "request: Request" : "request";
    const source = [
      `import { createCritiqsHandler } from ${JSON.stringify(serverImport)};`,
      "",
      'export const runtime = "nodejs";',
      'export const dynamic = "force-dynamic";',
      "",
      ...handlerFactoryLines({ serverImport, database, basePath: normalizedBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "" }),
      "",
      ...remoteAddressHelper(ts),
      "",
      `export async function GET(${reqParam}) {`,
      "  const handler = await getHandler();",
      "  return handler.fetch(request, { remoteAddress: remoteAddressOf(request) });",
      "}",
      "",
      `export async function POST(${reqParam}) {`,
      "  const handler = await getHandler();",
      "  return handler.fetch(request, { remoteAddress: remoteAddressOf(request) });",
      "}",
      "",
    ].join("\n");
    return { file, source, basePath: normalizedBase, wiredInRouter: true, mountHint: null };
  }

  // Next.js Pages Router
  if (adapter.id === "next" && (hasDir(root, "pages") || hasDir(root, "src/pages"))) {
    const pagesDir = hasDir(root, "src/pages") ? "src/pages" : "pages";
    const apiBase = normalizedBase.startsWith("/api/") ? normalizedBase : `/api${normalizedBase}`;
    const apiSegments = apiBase.slice(1).split("/");
    const file = join(root, pagesDir, ...apiSegments, `[[...critiqs]].${ext}`);
    const typeImport = ts ? 'import type { IncomingMessage, ServerResponse } from "node:http";\n' : "";
    const params = ts ? "req: IncomingMessage, res: ServerResponse" : "req, res";
    const source = [
      typeImport + `import { createCritiqsHandler, toNodeListener } from ${JSON.stringify(serverImport)};`,
      "",
      "export const config = { api: { bodyParser: false } };",
      "",
      ...handlerFactoryLines({ serverImport, database, basePath: apiBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "" }),
      "",
      `export default async function handler(${params}) {`,
      "  const listener = toNodeListener(await getHandler());",
      "  await listener(req, res);",
      "}",
      "",
    ].join("\n");
    return { file, source, basePath: apiBase, wiredInRouter: true, mountHint: null };
  }

  // SvelteKit
  if (adapter.id === "sveltekit" && hasDir(root, "src/routes")) {
    const file = join(root, "src/routes", ...segments, "[...critiqs]", `+server.${ext}`);
    const param = ts ? "{ request }: { request: Request }" : "{ request }";
    const source = [
      `import { createCritiqsHandler } from ${JSON.stringify(serverImport)};`,
      "",
      ...handlerFactoryLines({ serverImport, database, basePath: normalizedBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "" }),
      "",
      ...remoteAddressHelper(ts),
      "",
      `export async function GET(${param}) {`,
      "  const handler = await getHandler();",
      "  return handler.fetch(request, { remoteAddress: remoteAddressOf(request) });",
      "}",
      "",
      `export async function POST(${param}) {`,
      "  const handler = await getHandler();",
      "  return handler.fetch(request, { remoteAddress: remoteAddressOf(request) });",
      "}",
      "",
    ].join("\n");
    return { file, source, basePath: normalizedBase, wiredInRouter: true, mountHint: null };
  }

  // Astro
  if (adapter.id === "astro" && hasDir(root, "src/pages")) {
    const file = join(root, "src/pages", ...segments, `[...critiqs].${ext}`);
    const param = ts ? "{ request }: { request: Request }" : "{ request }";
    const source = [
      `import { createCritiqsHandler } from ${JSON.stringify(serverImport)};`,
      "",
      "export const prerender = false;",
      "",
      ...handlerFactoryLines({ serverImport, database, basePath: normalizedBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "" }),
      "",
      ...remoteAddressHelper(ts),
      "",
      `export async function ALL(${param}) {`,
      "  const handler = await getHandler();",
      "  return handler.fetch(request, { remoteAddress: remoteAddressOf(request) });",
      "}",
      "",
    ].join("\n");
    return { file, source, basePath: normalizedBase, wiredInRouter: true, mountHint: null };
  }

  // Nuxt
  if (adapter.id === "nuxt") {
    const file = join(root, "server/routes", ...segments, `[...critiqs].${ext}`);
    const source = [
      `import { createCritiqsHandler, toNodeListener } from ${JSON.stringify(serverImport)};`,
      "",
      ...handlerFactoryLines({ serverImport, database, basePath: normalizedBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "" }),
      "",
      "export default defineEventHandler(async (event) => {",
      "  const listener = toNodeListener(await getHandler());",
      "  await listener(event.node.req, event.node.res);",
      "});",
      "",
    ].join("\n");
    return { file, source, basePath: normalizedBase, wiredInRouter: true, mountHint: null };
  }

  // General Node / Bun / Express / Vite server handler module
  const fileExt = ts ? "ts" : "mjs";
  const file = join(root, `critiqs.server.${fileExt}`);
  const typeImport = ts ? 'import type { IncomingMessage, ServerResponse } from "node:http";\n' : "";
  const nodeParams = ts ? "request: IncomingMessage, response: ServerResponse" : "request, response";
  const webParams = ts ? "request: Request, connection?: { remoteAddress?: string }" : "request, connection";
  const source = [
    typeImport + `import { createCritiqsHandler, toNodeListener } from ${JSON.stringify(serverImport)};`,
    "",
    ...handlerFactoryLines({ serverImport, database, basePath: normalizedBase, envVar, projectId, projectName, reviewUrl, ts, exportName: "getCritiqsHandler" }),
    "",
    `export async function critiqsFetch(${webParams}) {`,
    "  const handler = await getCritiqsHandler();",
    "  return handler.fetch(request, connection);",
    "}",
    "",
    `export async function critiqsNodeListener(${nodeParams}) {`,
    "  const listener = toNodeListener(await getCritiqsHandler());",
    "  await listener(request, response);",
    "}",
    "",
  ].join("\n");
  return {
    file,
    source,
    basePath: normalizedBase,
    wiredInRouter: false,
    mountHint: `Mount ${normalizedBase} in your server with critiqsNodeListener (Express/Node: app.use(${JSON.stringify(normalizedBase)}, critiqsNodeListener)) or critiqsFetch (Bun.serve) from ./critiqs.server.${fileExt}.`,
  };
}

function writeServerScaffold(plan, { cwd, dryRun = false }) {
  if (existsSync(plan.file)) {
    return {
      ok: true,
      action: "existing",
      file: plan.file,
      basePath: plan.basePath,
      wiredInRouter: plan.wiredInRouter,
      mountHint: plan.mountHint,
      message: `Kept existing self-hosted handler at ${shown(cwd, plan.file)}.`,
    };
  }
  if (!dryRun) {
    mkdirSync(dirname(plan.file), { recursive: true });
    writeFileSync(plan.file, plan.source);
  }
  return {
    ok: true,
    action: "created",
    file: plan.file,
    basePath: plan.basePath,
    wiredInRouter: plan.wiredInRouter,
    mountHint: plan.mountHint,
    message: `${dryRun ? "Would scaffold" : "Scaffolded"} self-hosted handler at ${shown(cwd, plan.file)}.`,
  };
}

function connectedSelfHosted(root, wiring, shell) {
  const located = readUsage(root);
  if ("error" in located) return null;
  const { projectId: id, backend } = located.usage;
  if (backend !== null && backend.kind !== "literal") return null;
  const backendUrl = backend?.value.replace(/\/$/, "") ?? CLOUD_BACKEND_URL;
  if (id?.kind === "literal") return isValidProjectId(id.value) ? { projectId: id.value, backendUrl } : null;
  if (wiring.mode !== "env" || id?.kind !== "env" || id.variable !== wiring.env.variable) return null;
  const found = readLocalValue(wiring, shell);
  if (found === null || !isValidProjectId(found.value)) return null;
  return { projectId: found.value, backendUrl, env: { name: wiring.env.variable, file: found.file } };
}

/**
 * Completes self-hosted setup (SQLite, Postgres, or an already-running self-hosted
 * HTTP server) in one clean pass: wires `<Critiqs />` and `projectId`, scaffolds
 * `/critiqs` with auto-bootstrap (unless connecting to an already-running external
 * URL), and returns readiness stages with clear Cloud vs. Self-hosted copy.
 */
export async function setupSelfHosted({
  root,
  cwd = root,
  database = "sqlite",
  backendUrl: explicitBackendUrl = null,
  projectId: requestedProjectId = null,
  name,
  reviewUrl,
  env = process.env,
  entry = null,
  mount = null,
  newProject = false,
  envFile = null,
  dryRun = false,
  fetchFn = fetch,
}) {
  if (reviewUrl !== undefined && reviewUrl !== null && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(reviewUrl)) {
    throw new SetupError("The review address must be the prototype's https:// address (or http://localhost while testing).");
  }
  let apps = null;
  try {
    apps = workspaceApps(root);
  } catch {}
  if (apps !== null && apps.length > 0) {
    throw new SetupError(workspaceRefusal(apps, shown(cwd, root), (dir) => shown(cwd, dir), "npx critiqs init --self-hosted"));
  }
  const wiring = chooseWiring(root, { envFile, cwd, entry, mount });
  if (wiring.problem) throw new SetupError(wiring.problem);
  let configured;
  try {
    configured = connectedSelfHosted(root, wiring, env);
  } catch (error) {
    throw new SetupError(`Couldn't read ${error?.file === undefined ? "this app's .env files" : shown(cwd, error.file)}. Restore access, then run setup again; nothing was changed.`);
  }
  const existing = newProject ? null : configured;
  let usage = null;
  try {
    usage = readUsage(root).usage ?? null;
  } catch {}
  const configuredBackend = usage?.backend?.kind === "literal" ? usage.backend.value.replace(/\/$/, "") : null;

  const isExternalHttp = explicitBackendUrl !== null && !explicitBackendUrl.startsWith("/");
  if (existing !== null) {
    const existingIsSelfHosted = existing.backendUrl.startsWith("/") || (isExternalHttp && existing.backendUrl === explicitBackendUrl.replace(/\/$/, ""));
    if (!existingIsSelfHosted && (explicitBackendUrl !== null || database !== null)) {
      throw new SetupError(
        `The code already uses project ${existing.projectId} on ${existing.backendUrl === CLOUD_BACKEND_URL ? "Critiqs Cloud" : existing.backendUrl}, so setup didn't replace it. Pass --new-project to switch to self-hosted.`,
      );
    }
    if (reviewUrl !== undefined && reviewUrl !== null) {
      throw new SetupError(
        `This app uses a self-hosted Critiqs server at ${existing.backendUrl}. Change this project's review address in the Critiqs sidebar's Project setup on the running app.`,
      );
    }
    if (requestedProjectId === null || requestedProjectId === existing.projectId) {
      return {
        connected: existing,
        backendUrl: existing.backendUrl,
        selfHosted: true,
        database: isExternalHttp ? null : database,
      };
    }
  }

  checkProjectName(name);
  if (requestedProjectId !== null && !isSelfHostedProjectId(requestedProjectId)) {
    throw new SetupError(`"${requestedProjectId}" is not a self-hosted Critiqs project ID. Use "p_" followed by 32 lowercase hex digits, or omit --project to generate one.`);
  }
  if (entry !== null && wiring.usages.length === 0 && !isFile(resolve(root, entry))) {
    throw new SetupError(`${entry} is not a file in ${shown(cwd, root)}. Name the file where the app renders, relative to that folder.`);
  }

  // If connecting to an already-running self-hosted server URL, verify it speaks HTTP transport and check project health.
  let serverStatus = null;
  let resolvedBackendUrl = null;
  if (isExternalHttp) {
    const resolved = await resolveBackend(explicitBackendUrl, { fetchFn });
    if (resolved.transport !== "http") {
      throw new SetupError(`${resolved.backendUrl} is not a self-hosted SQLite/Postgres Critiqs server.`);
    }
    resolvedBackendUrl = resolved.backendUrl;
  }

  const projectId = requestedProjectId ?? generateSelfHostedProjectId();
  const fullName = (name ?? describeApp(root).projectName).trim() || "Prototype";
  const projectName = shortenProjectName(fullName);

  // Plan server scaffold first so Next.js Pages Router can choose `/api/critiqs` before wiring the frontend.
  let scaffoldPlan = null;
  let targetBackend = resolvedBackendUrl;
  if (!isExternalHttp) {
    const preferredBase =
      explicitBackendUrl !== null && explicitBackendUrl.startsWith("/")
        ? normalizeBasePath(explicitBackendUrl)
        : configuredBackend !== null && configuredBackend.startsWith("/")
          ? normalizeBasePath(configuredBackend)
          : defaultSelfHostedBasePath(root, wiring.adapter);
    scaffoldPlan = planServerScaffold({
      root,
      adapter: wiring.adapter,
      database,
      basePath: preferredBase,
      projectId,
      projectName,
      envVar: wiring.mode === "env" ? wiring.env.variable : null,
      reviewUrl: reviewUrl ?? null,
      usageFile: usage?.file ?? null,
    });
    targetBackend = scaffoldPlan.basePath;
  }

  // Precheck frontend writes before modifying anything on disk.
  const precheck = writeConnection({ root, cwd, wiring, projectId, backend: targetBackend, dryRun: true, entry, mount, shell: env });
  if (!precheck.ok) {
    throw new SetupError(precheck.reason === "manual" && !wiring.detected ? `${precheck.message}\n${UNRECOGNIZED}` : precheck.message);
  }
  for (const write of precheck.writes) {
    try {
      checkWritable(write.file);
    } catch {
      throw new SetupError(`Can't write ${shown(cwd, write.file)}. Check the file's permissions, then run setup again; nothing was changed.`);
    }
  }
  if (scaffoldPlan !== null && !existsSync(scaffoldPlan.file)) {
    try {
      checkWritableTarget(scaffoldPlan.file);
    } catch {
      throw new SetupError(`Can't write ${shown(cwd, scaffoldPlan.file)}. Check the folder's permissions, then run setup again; nothing was changed.`);
    }
  }

  if (isExternalHttp && resolvedBackendUrl !== null) {
    try {
      const healthRes = await fetchFn(`${resolvedBackendUrl}/critiqs/health?projectId=${encodeURIComponent(projectId)}`);
      if (healthRes.ok) {
        const health = await healthRes.json();
        serverStatus = health.project === "found" ? "found" : health.project === "missing" ? "missing" : "restricted";
      }
    } catch {
      serverStatus = null;
    }
  }

  const written = writeConnection({ root, cwd, wiring, projectId, backend: targetBackend, dryRun, entry, mount, shell: env });
  const scaffold = scaffoldPlan === null ? null : writeServerScaffold(scaffoldPlan, { cwd, dryRun });

  return {
    selfHosted: true,
    database: isExternalHttp ? null : database,
    projectId,
    projectName,
    backendUrl: targetBackend,
    written,
    scaffold,
    serverStatus,
    reviewAddress: reviewUrl ?? null,
    reused: requestedProjectId !== null && serverStatus === "found",
    connected: false,
  };
}

/**
 * Plain-language readiness summary for single-pass self-hosted setup.
 */
export function selfHostedReadiness({ written, scaffold, database, projectId, projectName, backendUrl, reviewAddress, serverStatus }) {
  const stages = [];
  const add = (status, name, detail) => stages.push({ status, name, detail });
  if (written.ok) add("pass", "Code", written.message);
  else add("fail", "Code", written.message);

  const dbLabel = database === "postgres" ? "Postgres" : database === "sqlite" ? "SQLite" : "your self-hosted database";
  if (scaffold !== null) {
    if (scaffold.action === "created") {
      add(
        "pass",
        "Server",
        `${scaffold.message} Uses ${dbLabel}. On first start, Critiqs creates "${projectName}" (${projectId}) automatically and makes the first reviewer who signs in its owner.`,
      );
    } else {
      add(
        "pass",
        "Server",
        `${scaffold.message} Make sure createCritiqsHandler receives project: { id: ${written.env ? `process.env.${written.env.name}` : JSON.stringify(projectId)}, name: ${JSON.stringify(projectName)} } so "${projectName}" auto-bootstraps on first start.`,
      );
    }
  } else if (serverStatus === "found" || serverStatus === "restricted") {
    add("pass", "Server", `Connected to your running self-hosted server at ${backendUrl} for project ${projectId}.`);
  } else {
    add(
      "pass",
      "Server",
      `Connected to your self-hosted server at ${backendUrl}. Pass project: { id: ${JSON.stringify(projectId)}, name: ${JSON.stringify(projectName)} } to createCritiqsHandler and restart so "${projectName}" (${projectId}) is created automatically.`,
    );
  }

  add("info", "Where projects live", SELF_HOSTED_PROJECTS_NOTE);

  const finishSteps = [];
  if (written.ok && written.next?.length > 0) finishSteps.push(...written.next.map((step) => `${step.replace(/\.$/, "")}.`));
  if (scaffold !== null && !scaffold.wiredInRouter && scaffold.mountHint) finishSteps.push(scaffold.mountHint);
  if (database === "postgres") {
    finishSteps.push("Set CRITIQS_DATABASE_URL (or DATABASE_URL) to your Postgres connection URL. Under Node.js, also install the pg package (Bun uses its built-in Postgres client).");
  } else if (database === "sqlite") {
    finishSteps.push("Keep critiqs.sqlite* out of Git (SQLite needs Node.js 22.13+ or Bun and a persistent disk).");
  }
  if (finishSteps.length > 0) add("next", "Finish setup", finishSteps.join(" "));

  add(
    "next",
    "Try it locally",
    `Start your app${written.env ? " (restart it if it's running so it reads the new setting)" : ""}, open it in a browser, and sign in from the Critiqs toolbar to comment right away — no second critiqs init needed.`,
  );

  for (const warning of written.env?.warnings ?? []) add("warn", "This computer", warning);
  for (const note of written.env?.notes ?? []) add("pass", "This computer", note);
  if (written.env) add("next", "Deployments", written.env.advice);

  if (reviewAddress && isLocalAddress(reviewAddress)) {
    add(
      "warn",
      "Reviewers elsewhere",
      `The review address ${reviewAddress} only opens on this computer or a private network. When deployed, update it in the Critiqs sidebar's Project setup.`,
    );
  } else if (backendUrl.startsWith("/")) {
    add(
      "next",
      "Check later",
      `Once the app is running, verify anytime with: npx critiqs doctor --backend http://localhost:<port>${backendUrl}`,
    );
  } else {
    add("next", "Check later", `Verify anytime with: npx critiqs doctor --backend ${backendUrl}`);
  }
  return stages;
}
