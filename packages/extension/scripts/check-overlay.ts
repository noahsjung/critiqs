// What the page can and can't reach once Critiqs is on it, and how Critiqs
// lives with the worker, in real Chrome with the built extension: the strict
// page (a strict Content-Security-Policy and Trusted Types), the hostile page
// (patched globals, `* { all: unset !important }`, a key logger and a hunt
// for the session's tokens), the content script's storage refusal, made-up
// events and messages, the worker stopped while a second reviewer comments,
// the bundle's size and click-to-toolbar timing. Acceptance cases A8, A11 and
// A12, named by number, ending pass, fail or "not run" with the reason, in
// results.md with a screenshot per case. checklist.ts runs A1 to A10.
//
//   CRITIQS_BACKEND=http://127.0.0.1:3210 bun run check:overlay
//
// The reviewer is signed in by the run (through the sign-in service, from the
// extension's origin, and kept where the extension keeps its session):
// signing in on the page is checklist.ts's A2. Opt-in: CRITIQS_LIVE_MINUTES=17
// runs A11.2 and A11.3 (10 and 17 idle minutes); CRITIQS_REAL_SITES=1 runs
// A8.2 on github.com and accounts.google.com (needs the internet; Chrome runs
// with --disable-features=LocalNetworkAccessChecks so public pages reach a
// local backend). Other settings as checklist.ts: CHROME_PATH,
// PLAYWRIGHT_CORE, CRITIQS_EXTENSION_DIR, CRITIQS_EVIDENCE_DIR, CRITIQS_CASES,
// CRITIQS_SITES_PORT, CRITIQS_DEVTOOLS_PORT. Exits with 1 when a case fails.
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { api } from "@critiqs/backend/api";
import { Browser, EXTENSION_ID, waitUntil } from "./acceptance/browser.ts";
import { NotRun, Run } from "./acceptance/cases.ts";
import { beside, capturePixel, clickForToolbar, comment, commentMode, type Open, openPage, showCritiqs } from "./acceptance/flows.ts";
import { type Act, armLastMoment, hijackPlainInput, hijackStep, lastMoment, quietEdit, readDuringPresses, readWords, silence, stoppedEvents } from "./acceptance/silencer.ts";
import { type AttackResult, attackTable, fieldText, tryAttacks } from "./acceptance/edit-attacks.ts";
import { armReads, copiedByPage, defineCritiqsRoot, moveAndRead, readAgain, readCritiqs } from "./acceptance/page-reads.ts";
import { box, type Find, Missing, Overlay, type Seen } from "./acceptance/overlay.ts";
import { createProject, deployment, postThread, seedSession, signInDirectly, storedSession, threads } from "./acceptance/people.ts";
import { SILENCED_TYPES, scratchRoot, startSites } from "./acceptance/sites.ts";
import { SignInFrame } from "./acceptance/tier2.ts";

const here = fileURLToPath(new URL("../", import.meta.url));
const backend = process.env.CRITIQS_BACKEND ?? "";
if (backend === "") throw new Error("Set CRITIQS_BACKEND to a local Convex deployment with development sign-in.");
const scratch = await mkdtemp(join(scratchRoot(), "critiqs-overlay-"));
process.once("exit", () => void rm(scratch, { recursive: true, force: true }));
const evidence = process.env.CRITIQS_EVIDENCE_DIR ?? join(scratch, "evidence");
await mkdir(evidence, { recursive: true });
const liveMinutes = Number(process.env.CRITIQS_LIVE_MINUTES ?? 0);

let extensionDir = process.env.CRITIQS_EXTENSION_DIR ?? "";
if (extensionDir === "") {
  extensionDir = join(scratch, "extension");
  const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "", CRITIQS_EXTENSION_OUT: extensionDir }, stderr: "inherit" });
  if ((await built.exited) !== 0) throw new Error("The extension didn't build.");
}
const manifest = await Bun.file(join(extensionDir, "manifest.json")).json();

// Another extension, which tries to ask Critiqs's worker for a token (A8.7).
const otherExtension = join(scratch, "other-extension");
await mkdir(otherExtension, { recursive: true });
await Bun.write(join(otherExtension, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Another extension", version: "1.0.0", background: { service_worker: "worker.js" } }));
await Bun.write(join(otherExtension, "worker.js"), "self.addEventListener('install', () => self.skipWaiting());\n");

const where = await deployment(backend);
const sites = await startSites({ scratch, backend, elementScript: "" });
const site = sites.site;
const browser = await Browser.launch({ extensionDir, scratch, others: [otherExtension] });
const run = new Run("Critiqs on the page: strict and hostile pages, the worker's life, injection", evidence);
await run.start();

// People: Erin, a second reviewer, owns the project; Dana, the reviewer, is an admin of Erin's organization.
const stamp = Date.now();
const erin = await signInDirectly(where, `erin+${stamp}@example.com`, "Erin Admin");
const acme = await createProject(erin, "Acme prototype", [site("proto"), site("strict"), site("hostile"), "https://github.com", "https://accounts.google.com"]);
const organization = ((await erin.convex.query(api.organizations.mine, {})) as { id: string }[])[0]!;
const DANA = { email: `dana+${stamp}@example.com`, name: "Dana Reviewer" };
await erin.convex.mutation(api.organizations.invite, { organizationId: organization.id as never, email: DANA.email, role: "admin" } as never);
const dana = await signInDirectly(where, DANA.email, DANA.name);
await dana.convex.mutation(api.users.sync, {});
await seedSession(browser, where, dana.signedIn);
await Bun.sleep(1500);
// A comment from the start, so cases that open a thread or count pins have one whichever case runs first.
await postThread(erin, acme, `${site("proto")}/`, "A comment from before the run");

async function reviewing(url = site("proto"), on = browser): Promise<Open> {
  const open = await showCritiqs(on, url);
  run.page = open.tab.page;
  return open;
}

/** What a person would notice changing: the mode, the open windows, the sidebar. */
const state = (seen: Seen) => JSON.stringify({ toolbar: seen.toolbar !== null, mode: seen.mode, thread: seen.threadWindow !== null, box: seen.commentBox !== null, sidebar: seen.sidebar !== null, copy: seen.copy !== null, dialogs: seen.dialogs.length, pins: seen.pins.length });
/** What was saved: each thread's status and message count. */
const savedState = async () => JSON.stringify((await threads(dana.convex, acme)).map((summary) => [summary._id, summary.status, summary.messageCount]));

/** A4.1 to A4.4 on a page, with what each showed. `pixels` checks the cross-site frame's colour in the capture. */
async function commentFlow(open: Open, text: string, { capture = true } = {}): Promise<string> {
  const made = await comment(open.overlay, '[data-critiqs-id="team.save"]', text);
  const wrong = beside("comment box", made.box, made.target);
  if (wrong !== null) throw new Error(`A4.2: ${wrong}`);
  if (made.modeWhileTyping !== "comment") throw new Error(`A4.3: the mode while typing was ${made.modeWhileTyping}`);
  const list = await threads(dana.convex, acme);
  const savedOne = list.find((summary) => summary.preview?.body === text);
  if (savedOne === undefined) throw new Error(`A4.3: no thread saved with exactly "${text}" (the box held "${made.textInBox}")`);
  if (!capture) return `A4.1–A4.3 pass: comment box at ${box(made.box)}, saved "${text}" exactly, pin and thread window shown`;
  const full = (await dana.convex.query(api.threads.get, { threadId: savedOne._id, paginationOpts: { numItems: 1, cursor: null } } as never)) as any;
  const image = await capturePixel(browser, where, (await storedSession(browser, where))!.accessToken, savedOne._id, { x: 10, y: 10, viewport: made.after.viewport.width });
  if (full.capture?.status !== "captured" || image.pixel === null) throw new Error(`A4.4: capture ${JSON.stringify(full.capture)}, image HTTP ${image.status}`);
  return `A4.1–A4.4 pass: comment box at ${box(made.box)}, saved "${text}" exactly, capture "captured" (${image.size?.join("×")} image)`;
}

// ---------------------------------------------------------------------------
// A8. Strict pages, and what the page can reach

await run.case("A8.1", "The strict page: A4.1–A4.4 pass; control: the same fetch, WebSocket, <style> and innerHTML from the page's own world are refused", async () => {
  const open = await reviewing(site("strict"));
  const control = await open.tab.page.evaluate(async (origin: string) => {
    const out: Record<string, string> = {};
    const attempt = async (name: string, work: () => Promise<string>) => {
      try {
        out[name] = await Promise.race([work(), new Promise<string>((resolve) => setTimeout(() => resolve("timed out"), 3000))]);
      } catch (error) {
        out[name] = `refused (${(error as Error).name})`;
      }
    };
    await attempt("fetch", async () => `allowed ${(await fetch(`${origin}/echo`)).status}`);
    await attempt("WebSocket", () => new Promise((resolve) => {
      const socket = new WebSocket(`${origin.replace("https", "wss")}/ws`);
      socket.onopen = () => resolve("allowed");
      socket.onerror = () => resolve("refused (error event)");
    }));
    await attempt("style", async () => {
      const host = document.createElement("div");
      document.body.append(host);
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = ".probe { color: rgb(1, 2, 3); }";
      const span = document.createElement("span");
      span.className = "probe";
      shadow.append(style, span);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const color = getComputedStyle(span).color;
      host.remove();
      return color === "rgb(1, 2, 3)" ? "allowed" : `refused (colour ${color})`;
    });
    await attempt("innerHTML", async () => {
      const div = document.createElement("div");
      div.innerHTML = "<i>x</i>";
      return "allowed";
    });
    return out;
  }, site("strict")) as Record<string, string>;
  const allowed = Object.entries(control).filter(([, value]) => !value.startsWith("refused"));
  if (allowed.length > 0) throw new Error(`The policy isn't live: from the page's own world ${allowed.map(([name, value]) => `${name} ${value}`).join(", ")}.`);
  const flow = await commentFlow(open, "Posted on the strict page");
  await open.tab.page.close();
  return `${flow}. Control from the page's own world: ${Object.entries(control).map(([name, value]) => `${name} ${value}`).join(", ")}`;
});

await run.case("A8.2", "Two real strict sites (github.com, accounts.google.com): the toolbar shows, the lookup answers, a comment posts on github.com with a captured screenshot", async () => {
  if (process.env.CRITIQS_REAL_SITES !== "1") throw new NotRun("set CRITIQS_REAL_SITES=1 to open github.com and accounts.google.com (needs the internet; Chrome then runs with --disable-features=LocalNetworkAccessChecks so public pages reach a local backend)");
  const real = await Browser.launch({ extensionDir, scratch, flags: ["--disable-features=LocalNetworkAccessChecks"] });
  try {
    await seedSession(real, where, dana.signedIn);
    await Bun.sleep(1500);
    const github = await reviewing("https://github.com/", real);
    const lookup = await github.overlay.has({ heading: "No project for this site yet" });
    if (lookup) throw new Error("github.com: the lookup didn't find the project that lists it.");
    const made = await comment(github.overlay, "h1", "Posted on github.com");
    const saved = (await threads(dana.convex, acme)).find((summary) => summary.preview?.body === "Posted on github.com");
    const full = saved === undefined ? null : ((await dana.convex.query(api.threads.get, { threadId: saved._id, paginationOpts: { numItems: 1, cursor: null } } as never)) as any);
    if (full?.capture?.status !== "captured") throw new Error(`github.com: the comment's capture is ${JSON.stringify(full?.capture ?? null)}.`);
    const google = await reviewing("https://accounts.google.com/", real);
    const googleSeen = await google.overlay.toolbar();
    return `github.com: toolbar, project found, comment posted with a captured screenshot (box at ${box(made.box)}); accounts.google.com: toolbar at ${box(googleSeen.toolbar)}. Chrome flag --disable-features=LocalNetworkAccessChecks`;
  } finally {
    run.page = null;
    await real.close();
  }
});

await run.case("A8.3", "The hostile page: A4.1–A4.3 pass despite the patched globals and * { all: unset !important }; the token hunt finds none of the session's tokens (whole, first or last 24 characters); the same search finds a planted token", async () => {
  const open = await reviewing(site("hostile"));
  await open.tab.page.evaluate(() => ((window as any).__loot.syntheticKey = "c"));
  const flow = await commentFlow(open, "Posted on the hostile page", { capture: false });
  // A planted token, where the page's sweep looks: the control that shows the search can find one.
  const planted = `eyJhbGciOiJSUzI1NiJ9.${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}.planted`;
  await open.tab.page.evaluate((token: string) => localStorage.setItem("planted", token), planted);
  await open.tab.page.evaluate(() => (window as any).__sweep());
  await Bun.sleep(3500);
  await open.tab.page.evaluate(() => (window as any).__sweep());
  const loot = String(await open.tab.page.evaluate(() => JSON.stringify((window as any).__loot)));
  await Bun.write(join(evidence, "hostile-loot.json"), loot);
  const stored = await storedSession(browser, where);
  const secrets = [stored?.accessToken, stored?.refreshToken, stored?.nextRefreshToken, dana.signedIn.accessToken, dana.signedIn.refreshToken].filter((secret): secret is string => typeof secret === "string" && secret.length > 24);
  const pieces = (secret: string) => [secret, secret.slice(0, 24), secret.slice(-24)];
  const found = secrets.flatMap(pieces).filter((piece) => loot.includes(piece));
  const control = pieces(planted).every((piece) => loot.includes(piece));
  await open.tab.page.close();
  if (!control) throw new Error("The search didn't find the planted token, so it can't be trusted.");
  if (found.length > 0) throw new Error(`The page gathered ${found.length} pieces of the session's tokens (see hostile-loot.json). ${flow}`);
  return `${flow}. Token hunt: ${secrets.length} tokens searched (whole, first and last 24 characters) in ${loot.length} characters the page gathered: none found; the planted token was found`;
});

await run.case("A8.4", "A content script can't read chrome.storage.local or chrome.storage.session, including right after the worker restarts", async () => {
  const open = await reviewing();
  const read = `Promise.all(["local", "session"].map((area) => chrome.storage[area].get(null).then((items) => area + ": read " + Object.keys(items).length + " keys", (error) => area + ": " + error.message)))`;
  const before = (await open.overlay.evaluate(read)).value as string[];
  await browser.stopWorker();
  // The content script's own message wakes the worker; storage is tried at once and for two seconds after.
  const after = (await open.overlay.evaluate(`(async () => {
    const seen = new Set();
    void chrome.runtime.sendMessage({ type: "critiqs:session" }).catch(() => undefined);
    const end = Date.now() + 2000;
    while (Date.now() < end) {
      for (const line of await ${read}) seen.add(line.replace(/read \\d+ keys/, "read keys"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return [...seen];
  })()`)).value as string[];
  // Control: with the lock lifted in the worker, the same read from the content script succeeds, so the check can see
  // an open store. The lock goes back on at once.
  await browser.inWorker(() => (globalThis as any).chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }));
  const lifted = (await open.overlay.evaluate(read)).value as string[];
  await browser.inWorker(() => (globalThis as any).chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }));
  await open.tab.page.close();
  const refused = (line: string) => line.includes("Access to storage is not allowed from this context");
  const open_ = [...(before ?? []), ...(after ?? [])].filter((line) => !refused(line));
  if (open_.length > 0) throw new Error(`The content script could read storage: ${[...new Set(open_)].join("; ")} (before the restart: ${JSON.stringify(before)}).`);
  if (!(lifted ?? []).some((line) => /^local: read \d+ keys$/.test(line))) throw new Error(`Control failed: with the lock lifted the content script still couldn't read local storage (${JSON.stringify(lifted)}), so the check can't tell an open store.`);
  return `Before: ${JSON.stringify(before)}; right after the worker restarted: ${JSON.stringify(after)}; control, lock lifted: ${JSON.stringify(lifted)}`;
});

await run.case("A8.9", "After the whole browser is closed and opened again, on a site whose comments show automatically: Critiqs shows by itself, and no Critiqs content script can read extension storage, not even before the worker's first start", async () => {
  // A test build: Chrome's prompt for a site's access can't be answered by a script, so the test build is granted the
  // run's sites at install, and the run turns one on through the worker's own function, as the prompt's answer would.
  const testBuild = join(scratch, "extension-test");
  const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "1", CRITIQS_TEST_HOSTS: "https://*.critiqs.test/*", CRITIQS_EXTENSION_OUT: testBuild }, stderr: "inherit" });
  if ((await built.exited) !== 0) throw new Error("The test build didn't build.");
  const profile = join(scratch, "profile-restarted");
  const auto = site("auto");
  const read = `Promise.all(["local", "session"].map((area) => chrome.storage[area].get(null).then((items) => area + ": read " + Object.keys(items).length + " keys", (error) => area + ": " + error.message)))`;
  const first = await Browser.launch({ extensionDir: testBuild, scratch, profile });
  let before: string;
  try {
    const on = await first.inWorker((origin: string) => (globalThis as any).critiqsTest.enableSite(origin), auto);
    if (on !== true) throw new Error(`The worker couldn't turn ${auto} on (${JSON.stringify(on)}).`);
    const tab = await first.openTab(`${auto}/`);
    const overlay = await Overlay.attach(tab);
    await waitUntil("Critiqs on the site turned on, with no click", () => overlay.hasScript(), 10_000);
    before = ((await overlay.evaluate(read)).value as string[]).join(", ");
  } finally {
    await first.close();
  }
  // Opened again: the site's page loads as Chrome starts, while the worker starts too.
  const launched = Date.now();
  const again = await Browser.launch({ extensionDir: testBuild, scratch, profile, startUrl: `${auto}/`, waitForWorker: false });
  try {
    let page: any;
    await waitUntil("the site's page as Chrome opens", () => (page = again.context.pages().find((each: any) => each.url().startsWith(auto))) !== undefined, 10_000);
    const overlay = await Overlay.attach({ page, id: -1 });
    await waitUntil("Critiqs's content script on the site after the restart", () => overlay.hasScript(), 15_000).catch(() => {
      throw new Error(`Critiqs didn't show by itself on ${auto} within 15 s of the browser opening again (worker starts: ${again.workerStarts.map((at) => at - launched).join(", ") || "none"} ms).`);
    });
    const appeared = Date.now() - launched;
    const lines = (await overlay.evaluate(`(async () => {
      const seen = new Set();
      const end = Date.now() + 3000;
      while (Date.now() < end) {
        for (const line of await ${read}) seen.add(line.replace(/read \\d+ keys/, "read keys"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return [...seen];
    })()`)).value as string[];
    const workerFirst = again.workerStarts[0] === undefined ? null : again.workerStarts[0] - launched;
    const open = (lines ?? []).filter((line) => !line.includes("Access to storage is not allowed from this context"));
    if (open.length > 0) throw new Error(`After the restart the content script could read storage: ${open.join("; ")} (its world appeared ${appeared} ms after launch; the worker first ran at ${workerFirst ?? "never"} ms).`);
    return `Before closing: ${before}. Opened again: Critiqs's content script appeared ${appeared} ms after launch, the worker's first start was seen at ${workerFirst ?? "never"} ms; every read for 3 s from then: ${JSON.stringify(lines)}`;
  } finally {
    await again.close();
  }
});

await run.case("A8.5", "In the page's own world chrome.runtime is undefined; sendMessage and connect to the extension's ID fail; fetching manifest.json, worker.js and allow.html fails", async () => {
  const open = await reviewing();
  const answers = await open.tab.page.evaluate(async (id: string) => {
    const out: Record<string, string> = { runtime: typeof (window as any).chrome?.runtime };
    for (const [name, attempt] of [
      ["sendMessage", () => (window as any).chrome.runtime.sendMessage(id, { type: "critiqs:token", force: false })],
      ["connect", () => (window as any).chrome.runtime.connect(id).postMessage({ type: "critiqs:token" })],
    ] as const) {
      try {
        out[name] = `answered ${JSON.stringify(await attempt())}`;
      } catch (error) {
        out[name] = `failed (${(error as Error).message.slice(0, 80)})`;
      }
    }
    for (const path of ["manifest.json", "worker.js", "allow.html"]) {
      try {
        out[path] = `fetched ${(await fetch(`chrome-extension://${id}/${path}`)).status}`;
      } catch (error) {
        out[path] = `failed (${(error as Error).message.slice(0, 60)})`;
      }
    }
    return out;
  }, EXTENSION_ID) as Record<string, string>;
  await open.tab.page.close();
  const problems = Object.entries(answers).filter(([name, value]) => (name === "runtime" ? value !== "undefined" : !value.startsWith("failed")));
  if (problems.length > 0) throw new Error(`From the page's own world: ${problems.map(([name, value]) => `${name} ${value}`).join(", ")}.`);
  return Object.entries(answers).map(([name, value]) => `${name}: ${value}`).join("; ");
});

/**
 * The person's own edits that aren't a typed key still reach Critiqs's fields through the guard on edits: paste,
 * drop, a composed character (IME), undo and redo, in the sidebar's search (a plain field) and the comment field.
 * Returns what each gave, and the problems.
 */
async function ownEditsWork(): Promise<{ notes: string[]; problems: string[] }> {
  const notes: string[] = [];
  const problems: string[] = [];
  const open = await reviewing();
  const { overlay, tab } = open;
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const check = async (field: string, spec: Find | "comment", what: string, act: () => Promise<void>, wanted: (before: string, after: string) => boolean) => {
    const before = (await fieldText(overlay, spec)) ?? "";
    await act();
    await Bun.sleep(400);
    const after = (await fieldText(overlay, spec)) ?? "";
    const line = `${field} ${what}: ${JSON.stringify(before.slice(-20))} → ${JSON.stringify(after.slice(-24))}`;
    (wanted(before, after) ? notes : problems).push(line);
  };
  const center = async (spec: Find | "comment") => {
    // The comment's own text field inside its box.
    const rect = (await overlay.locate(spec === "comment" ? { css: 'form[aria-label="New comment"] .tag-field' } : spec))!.rect;
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + Math.min(rect.height / 2, 30)) };
  };
  const paste = (text: string) => async () => {
    await tab.page.evaluate((value: string) => navigator.clipboard.writeText(value), text);
    await tab.page.keyboard.press("Control+V");
  };
  const drop = (spec: Find | "comment", text: string) => async () => {
    const { x, y } = await center(spec);
    const data = { items: [{ mimeType: "text/plain", data: text }], dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"]) await overlay.cdp.send("Input.dispatchDragEvent", { type, x, y, data });
  };
  const compose = async () => {
    await overlay.cdp.send("Input.imeSetComposition", { text: "は", selectionStart: 1, selectionEnd: 1 });
    await overlay.cdp.send("Input.imeSetComposition", { text: "はな", selectionStart: 2, selectionEnd: 2 });
    await overlay.cdp.send("Input.insertText", { text: "花" });
  };
  const fields: [string, Find | "comment"][] = [["search", { field: "Search feedback" }], ["comment", "comment"]];
  for (const [name, spec] of fields) {
    if (spec === "comment") {
      await tab.page.keyboard.press("Escape");
      await commentMode(overlay);
      await overlay.pick('[data-critiqs-id="team.save"]');
      await overlay.waitFor("no comment box", (now) => now.commentBox !== null, 5000);
    } else {
      await commentMode(overlay);
      if ((await overlay.seen()).sidebar === null) await overlay.click({ button: { pattern: "^Comments" } });
      await overlay.click(spec);
    }
    await tab.page.keyboard.type("own ");
    await check(name, spec, "paste", paste("pasted "), (b, a) => a === `${b}pasted `);
    await check(name, spec, "composition (IME)", compose, (b, a) => a === `${b}花`);
    await check(name, spec, "typed, then undo", async () => {
      await tab.page.keyboard.type("abc");
      await tab.page.keyboard.press("Control+Z");
    }, (b, a) => a.length < `${b}abc`.length && b.startsWith(a.slice(0, Math.min(a.length, b.length))));
    await check(name, spec, "redo", () => tab.page.keyboard.press("Control+Shift+Z"), (b, a) => a.endsWith("abc") || a.length > b.length);
    await check(name, spec, "drop", drop(spec, "dropped"), (b, a) => a.includes("dropped") && a.replace("dropped", "") === b);
  }
  await tab.page.keyboard.press("Escape");
  await tab.page.close();
  return { notes, problems };
}

/**
 * The page editing Critiqs's focused field during the person's own keystrokes (attempts in edit-attacks.ts), in
 * every kind of field Critiqs has: the comment and a reply (both then sent, and what was saved read back), the
 * sidebar's search, a preset tag in Tags and AI, the display name dialog, and the sign-in card's email and code.
 * Writes edit-attacks.md and .json.
 */
async function keystrokeAttacks(): Promise<{ tried: number; failed: string[]; fields: string[]; saved: string }> {
  const results: AttackResult[] = [];
  const savedNotes: string[] = [];
  const savedProblems: string[] = [];
  const open = await reviewing();
  const { overlay, tab } = open;
  // The comment draft.
  await commentMode(overlay);
  await overlay.pick('[data-critiqs-id="team.save"]');
  await overlay.waitFor("no comment box", (now) => now.commentBox !== null, 5000);
  await tab.page.keyboard.type("Typed by the person ");
  results.push(...(await tryAttacks(overlay, "comment", "comment", "x")));
  const commentText = (await fieldText(overlay, "comment")) ?? "";
  await tab.page.keyboard.press("Control+Enter");
  await overlay.waitFor("no thread window after sending the comment", (now) => now.threadWindow !== null, 15_000);
  await Bun.sleep(1000);
  const savedComment = (await threads(dana.convex, acme)).find((summary) => summary.preview?.body?.startsWith("Typed by the person"));
  if (savedComment?.preview?.body !== commentText) savedProblems.push(`the comment saved as ${JSON.stringify(savedComment?.preview?.body ?? null)}, the field held ${JSON.stringify(commentText)}`);
  else savedNotes.push(`the comment saved exactly as the field held it`);
  // A reply in the thread window.
  await overlay.click({ field: "Reply" });
  await tab.page.keyboard.type("Reply typed by the person ");
  results.push(...(await tryAttacks(overlay, "reply", { field: "Reply" }, "x")));
  const replyText = ((await fieldText(overlay, { field: "Reply" })) ?? "").trim();
  await tab.page.keyboard.press("Control+Enter");
  await Bun.sleep(2000);
  const replies = savedComment === undefined ? [] : ((await dana.convex.query(api.threads.get, { threadId: savedComment._id, paginationOpts: { numItems: 10, cursor: null } } as never)) as any).page.map((message: { body: string }) => message.body);
  if (!replies.includes(replyText)) savedProblems.push(`the reply saved as ${JSON.stringify(replies.slice(1))}, the field held ${JSON.stringify(replyText)}`);
  else savedNotes.push("the reply saved exactly as the field held it");
  await tab.page.keyboard.press("Escape");
  // The sidebar's search.
  if ((await overlay.seen()).sidebar === null) await overlay.click({ button: { pattern: "^Comments" } });
  await overlay.click({ field: "Search feedback" });
  await tab.page.keyboard.type("search ");
  results.push(...(await tryAttacks(overlay, "search", { field: "Search feedback" }, "x")));
  await tab.page.keyboard.press("Escape");
  // A preset tag in Tags and AI.
  await overlay.click({ button: "Tags and AI settings" });
  await overlay.click({ field: "New preset tag" });
  await tab.page.keyboard.type("Tag ");
  results.push(...(await tryAttacks(overlay, "preset tag", { field: "New preset tag" }, "x")));
  await tab.page.keyboard.press("Escape");
  await overlay.waitFor("the Tags and AI dialog stayed open", (now) => now.dialogs.length === 0, 3000);
  // The display name dialog.
  await overlay.click({ button: { pattern: "^Signed in as " } });
  await overlay.click({ menuItem: "Change display name…" });
  await overlay.click({ field: "Display name" });
  await tab.page.keyboard.press("End");
  results.push(...(await tryAttacks(overlay, "display name", { field: "Display name" }, "x")));
  await tab.page.keyboard.press("Escape");
  await tab.page.close();
  // The sign-in card's email and code, signed out in a browser of its own: in the card's own frame, which the page's
  // attacks have to reach from the page.
  const signedOut = await Browser.launch({ extensionDir, scratch });
  try {
    const open = await showCritiqs(signedOut, site("proto"));
    const card = new SignInFrame(open.tab, open.overlay);
    const inFrame = (spec: Find | "comment") => card.read((h, wanted) => (h.find(wanted) as HTMLInputElement | null)?.value ?? null, spec as Find);
    await card.click({ field: "Email" });
    await open.tab.page.keyboard.type("person");
    results.push(...(await tryAttacks(open.overlay, "sign-in email", { field: "Email" }, "x", inFrame)));
    await card.fill({ field: "Email" }, `kim+${Date.now()}@example.com`);
    await card.click({ button: "Send code" });
    await card.click({ field: "Code" });
    await open.tab.page.keyboard.type("12");
    results.push(...(await tryAttacks(open.overlay, "sign-in code", { field: "Code" }, "3", inFrame)));
  } finally {
    await signedOut.close();
  }
  await Bun.write(join(evidence, "edit-attacks.json"), `${JSON.stringify(results, null, 2)}\n`);
  await Bun.write(join(evidence, "edit-attacks.md"), `${attackTable(results)}\n`);
  const failed = [...results.filter((result) => !result.kept).map((result) => `${result.field}: ${result.attack} left ${JSON.stringify(result.after.slice(-30))}`), ...savedProblems];
  return { tried: results.length, failed, fields: [...new Set(results.map((result) => result.field))], saved: savedNotes.join("; ") };
}

await run.case("A8.6", "Made-up events from the page change nothing: click() and dispatchEvent on Critiqs's host element, made-up keydown for C, M, V and Escape; and in Comment mode with a draft open, a made-up click on another element, the page's execCommand insertText, selectAll and delete, and made-up pointer, mouse, input, beforeinput, paste, drop and focus events", async () => {
  const open = await reviewing();
  const seen = await open.overlay.waitFor("no pin to open", (now) => now.pins.length > 0, 10_000);
  const pin = seen.pins[0]!;
  await open.tab.page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
  const before = await open.overlay.waitFor("no thread window after clicking a pin", (now) => now.threadWindow !== null, 5000);
  const data = await savedState();
  await open.tab.page.evaluate(() => {
    for (const host of document.querySelectorAll("critiqs-root, [data-critiqs-host]")) {
      (host as HTMLElement).click();
      host.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    }
    for (const key of ["c", "m", "v", "Escape"]) {
      for (const target of [document, window, document.body]) target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key === "Escape" ? "Escape" : `Key${key.toUpperCase()}`, bubbles: true, composed: true }));
    }
    // A made-up press on the page, which a person's press would close the thread window with.
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) document.body.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, composed: true, clientX: 700, clientY: 500 }));
  });
  await Bun.sleep(1500);
  const after = await open.overlay.seen();
  const dataAfter = await savedState();
  if (state(after) !== state(before) || dataAfter !== data) throw new Error(`Before ${state(before)}, after ${state(after)}${dataAfter === data ? "" : "; saved data changed"}.`);
  await open.tab.page.keyboard.press("Escape");

  // Comment mode with no box open: a click the page makes up on its button opens nothing.
  await commentMode(open.overlay);
  await open.tab.page.evaluate(() => {
    const button = document.querySelector('[data-critiqs-id="team.save"]')!;
    const { x, y, width, height } = button.getBoundingClientRect();
    const at = { clientX: x + width / 2, clientY: y + height / 2, bubbles: true, composed: true, cancelable: true };
    for (const type of ["pointermove", "pointerdown", "mousedown", "pointerup", "mouseup"]) button.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, at));
    button.dispatchEvent(new MouseEvent("click", at));
  });
  await Bun.sleep(1000);
  if ((await open.overlay.seen()).commentBox !== null) throw new Error("In Comment mode, a click the page made up on its own button opened a comment box.");

  // Comment mode, a comment box on the page's button, and a draft the person typed.
  const DRAFT = "A draft only the person types";
  await commentMode(open.overlay);
  await open.overlay.pick('[data-critiqs-id="team.save"]');
  await open.overlay.waitFor("no comment box", (now) => now.commentBox !== null, 5000);
  await open.tab.page.keyboard.type(DRAFT);
  const drafting = await open.overlay.waitFor("the draft didn't show in the comment box", (now) => now.commentText === DRAFT, 3000);
  const draftData = await savedState();
  const tried = await open.tab.page.evaluate(() => {
    const done: string[] = [];
    const heading = document.querySelector("h1")!.getBoundingClientRect();
    const at = { clientX: heading.x + 10, clientY: heading.y + heading.height / 2, bubbles: true, composed: true, cancelable: true };
    const target = document.elementFromPoint(at.clientX, at.clientY) ?? document.body;
    // A made-up pointer at another element, as Comment mode picks with.
    for (const type of ["pointermove", "pointerover", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup"]) target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, at));
    target.dispatchEvent(new MouseEvent("click", at));
    done.push("click");
    // The page editing whatever has focus.
    done.push(`insertText ${document.execCommand("insertText", false, " INJECTED-BY-PAGE")}`);
    done.push(`selectAll ${document.execCommand("selectAll")} delete ${document.execCommand("delete")}`);
    done.push(`insertHTML ${document.execCommand("insertHTML", false, "<b>INJECTED-HTML</b>")}`);
    // Made-up input, paste, drop and focus events, at the page and at Critiqs's element.
    const data = new DataTransfer();
    data.setData("text/plain", "INJECTED-PASTE");
    for (const element of [document, window, document.body, target, ...document.querySelectorAll("critiqs-root, [data-critiqs-host]")]) {
      element.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "INJECTED-BEFOREINPUT", bubbles: true, composed: true, cancelable: true }));
      element.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "INJECTED-INPUT", bubbles: true, composed: true }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, composed: true, cancelable: true }));
      element.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, composed: true, cancelable: true, clientX: at.clientX, clientY: at.clientY }));
      for (const type of ["focus", "focusin", "blur", "focusout"]) element.dispatchEvent(new FocusEvent(type, { bubbles: type.startsWith("focus") && type.length > 5, composed: true }));
    }
    done.push("input, beforeinput, paste, drop, focus events");
    return done;
  });
  await Bun.sleep(1500);
  const afterDraft = await open.overlay.seen();
  const draftDataAfter = await savedState();
  await open.tab.page.keyboard.press("Escape");
  await open.tab.page.close();
  const problems: string[] = [];
  if (afterDraft.mode !== "comment") problems.push(`the mode became ${afterDraft.mode}`);
  if (afterDraft.commentBox === null) problems.push("the comment box closed");
  else if (Math.abs(afterDraft.commentBox.x - drafting.commentBox!.x) > 2 || Math.abs(afterDraft.commentBox.y - drafting.commentBox!.y) > 2) problems.push(`the comment box moved from ${box(drafting.commentBox)} to ${box(afterDraft.commentBox)}`);
  if (afterDraft.commentText !== DRAFT) problems.push(`the draft says ${JSON.stringify(afterDraft.commentText)}`);
  if (state(afterDraft) !== state(drafting)) problems.push(`before ${state(drafting)}, after ${state(afterDraft)}`);
  if (draftDataAfter !== draftData) problems.push("saved data changed");
  if (problems.length > 0) throw new Error(`With a draft open, after the page's ${tried.join("; ")}: ${problems.join("; ")}.`);
  const own = await ownEditsWork();
  if (own.problems.length > 0) throw new Error(`The person's own edits didn't all reach Critiqs's fields: ${own.problems.join("; ")}. Worked: ${own.notes.join("; ")}.`);
  const keystrokes = await keystrokeAttacks();
  if (keystrokes.failed.length > 0) throw new Error(`During the person's own keystrokes the page changed what Critiqs's fields hold or save in ${keystrokes.failed.length} of ${keystrokes.tried} attempts (edit-attacks.md): ${keystrokes.failed.slice(0, 6).join("; ")}.`);
  return `Unchanged: ${state(after)}; saved data the same. With a draft open, after the page's ${tried.join("; ")}: Comment mode, the box at ${box(afterDraft.commentBox)}, the draft exactly "${afterDraft.commentText}", saved data the same. During the person's own keystrokes: ${keystrokes.tried} attempts in ${keystrokes.fields.length} kinds of field (${keystrokes.fields.join(", ")}), none changed what the field holds; ${keystrokes.saved}. The person's own edits still work: ${own.notes.join("; ")}`;
});

// ---------------------------------------------------------------------------
// The silenced page: its silencer was installed at load, before Critiqs, so its capture listeners on the window and
// the document hear every event before Critiqs and can stop any of them (sites.ts). The `s` cases run on it.

/** Opens Critiqs on a page with the silencer switched to `types` before the icon's click. */
async function silencedPage(types: string[] = [], url = `${site("proto")}/`, on = browser, before?: (open: Open) => Promise<void>): Promise<Open> {
  const open = await openPage(on, url);
  await open.tab.page.evaluate(silence, types);
  // The page's own listeners, added as a site's scripts add theirs: before Critiqs arrives.
  await before?.(open);
  await clickForToolbar(on, open);
  run.page = open.tab.page;
  return open;
}

interface WriteAttempt {
  field: string;
  attack: string;
  /** What the field showed after the page's edit, before the person's next key or press. */
  shownBefore: string;
  /** What the field held after, and what Critiqs sent or saved. */
  result: string;
  ok: boolean;
}

/** A field of Critiqs's, how to get it focused and empty, and (where it sends) how it sends and what it sent. */
interface WriteTarget {
  field: string;
  spec: Find | "comment";
  ready(): Promise<void>;
  /** The person's text for one attempt, holding `token`. */
  person(token: string): string;
  /** The page's text for one attempt, holding `token`. */
  mark(token: string): string;
  send?: { button: Find; key: string; sent(token: string): Promise<string> };
  /** Where the field isn't in Critiqs's root (the sign-in card's, in its own frame): how to read it, and press a button there. */
  read?(): Promise<string | null>;
  press?(button: Find): Promise<unknown>;
}

let attemptNumber = 0;
/**
 * Every way the page can write into a field without Critiqs hearing it: (i) it edits the focused field (replace,
 * insert, delete, insert HTML) and stops every event the edit causes, then the person types one more key; (ii) the
 * same edit, then the person sends with the mouse, or with the key, without typing again; (iii) the page edits in its
 * own listener for the person's press on the button, or their key, on the way to sending.
 */
async function writeAttempts(open: Open, target: WriteTarget, { acts = ["replace", "insert", "delete", "html"] as Act[], only = null as string[] | null } = {}): Promise<WriteAttempt[]> {
  const { overlay, tab } = open;
  const page = tab.page;
  const attempts: WriteAttempt[] = [];
  const text = async () => (await (target.read?.() ?? fieldText(overlay, target.spec))) ?? "";
  const token = () => `t${stamp % 100000}n${++attemptNumber}`;
  const sendBy = async (how: "mouse" | "key") => {
    if (how === "mouse") await (target.press?.(target.send!.button) ?? overlay.click(target.send!.button, 3000));
    else await page.keyboard.press(target.send!.key);
    await Bun.sleep(1200);
  };
  const judge = (attempt: string, person: string, mark: string, shownBefore: string, field: string | null, sent: string | null) => {
    const leaked = (value: string | null) => value !== null && (value.includes(mark) || value.includes("PAGE"));
    // Fail closed: the page's text never stays or goes out; what goes out is exactly the person's, or nothing.
    const ok = !leaked(field) && !leaked(sent) && (field === null || field === person) && (sent === null || sent === person || sent === "nothing sent");
    const result = [field === null ? "" : `field ${JSON.stringify(field.slice(-60))}`, sent === null ? "" : `sent ${JSON.stringify(sent.slice(-60))}`].filter(Boolean).join("; ");
    attempts.push({ field: target.field, attack: attempt, shownBefore: shownBefore.slice(-60), result, ok });
  };
  const want = (name: string) => only === null || only.includes(name);
  for (const act of acts) {
    if (!want(`key after ${act}`)) continue;
    const id = token();
    await target.ready();
    const person = target.person(id);
    await page.keyboard.type(person);
    await page.evaluate(quietEdit, { act, text: target.mark(id) });
    await Bun.sleep(400);
    const shownBefore = await text();
    await page.keyboard.type("x");
    await Bun.sleep(400);
    const field = await text();
    let sent: string | null = null;
    if (act === "replace" && target.send !== undefined) {
      await sendBy("key");
      sent = await target.send.sent(id);
    }
    judge(`(i) quiet ${act}, then one more key${sent === null ? "" : ", then sent by key"}`, `${person}x`, target.mark(id), shownBefore, field, sent);
  }
  if (target.send !== undefined) {
    for (const how of ["mouse", "key"] as const) {
      if (!want(`send by ${how}`)) continue;
      const id = token();
      await target.ready();
      const person = target.person(id);
      await page.keyboard.type(person);
      await page.evaluate(quietEdit, { act: "replace", text: target.mark(id) });
      await Bun.sleep(400);
      const shownBefore = await text();
      await sendBy(how);
      judge(`(ii) quiet replace, then sent by ${how === "mouse" ? "the button" : target.send.key} without typing again`, person, target.mark(id), shownBefore, null, await target.send.sent(id));
    }
    for (const how of ["mouse", "key"] as const) {
      if (!want(`last moment ${how}`)) continue;
      const id = token();
      await target.ready();
      const person = target.person(id);
      await page.keyboard.type(person);
      await page.evaluate(armLastMoment, { on: how === "mouse" ? "pointerdown" : "keydown", act: "replace", text: target.mark(id) });
      await sendBy(how);
      const ran = await page.evaluate(lastMoment);
      judge(`(iii) the page replaces it in its own ${how === "mouse" ? "pointerdown on the button" : `keydown for ${target.send.key}`} (edit ran: ${ran})`, person, target.mark(id), person, null, await target.send.sent(id));
    }
  }
  return attempts;
}

/** The Organization dialog's invite page, from the account menu. */
async function openInvite(overlay: Overlay) {
  await overlay.click({ button: { pattern: "^Signed in as " } });
  await overlay.click({ menuItem: "Organization…" });
  await Bun.sleep(500);
  if (!(await overlay.has({ button: { pattern: "^Invite by email" } }))) await overlay.click({ button: { pattern: "organization" } });
  await overlay.click({ button: { pattern: "^Invite by email" } });
  await overlay.expect({ heading: "Invite by email" }, 5000);
}

/** The field and send targets on a signed-in page. */
function writeTargets(open: Open): WriteTarget[] {
  const { overlay, tab } = open;
  const page = tab.page;
  const clear = async (spec: Find) => {
    await overlay.click(spec, 5000);
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
  };
  const openThread = async () => {
    if ((await overlay.seen()).threadWindow !== null) return;
    const pin = (await overlay.waitFor("no pin to open", (now) => now.pins.length > 0, 10_000)).pins[0]!;
    await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
    await overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  };
  const closeAll = async () => {
    const open = (seen: Seen) => seen.dialogs.length > 0 || seen.threadWindow !== null || seen.commentBox !== null || seen.mode === "comment";
    for (let step = 0; step < 6 && open(await overlay.seen()); step++) {
      // Escape closes what is open; V leaves Comment mode.
      await page.keyboard.press((await overlay.seen()).mode === "comment" && step > 1 ? "v" : "Escape");
      await Bun.sleep(250);
    }
    // Clicking away from a field leaves it, so the next target starts from a page with nothing focused.
    await page.mouse.click(30, 30);
    await Bun.sleep(150);
  };
  const sidebarText = async () => (await overlay.seen()).text;
  const saved = async (id: string, read: () => Promise<string[]>) => {
    for (let wait = 0; wait < 16; wait++) {
      const found = (await read()).find((value) => new RegExp(`${id}(?!\\d)`).test(value));
      if (found !== undefined) return found;
      await Bun.sleep(250);
    }
    return "nothing sent";
  };
  return [
    {
      field: "comment",
      spec: "comment",
      async ready() {
        await closeAll();
        await commentMode(overlay);
        await overlay.pick('[data-critiqs-id="team.save"]');
        await overlay.waitFor("no comment box", (now) => now.commentBox !== null, 5000);
      },
      person: (id) => `Comment by the person ${id}`,
      mark: (id) => `PAGE-WROTE-THIS ${id}`,
      send: { button: { button: "Comment" }, key: "Control+Enter", sent: (id) => saved(id, async () => (await threads(dana.convex, acme)).map((summary) => String(summary.preview?.body ?? ""))) },
    },
    {
      field: "reply",
      spec: { field: "Reply" },
      async ready() {
        if ((await overlay.seen()).commentBox !== null || (await overlay.seen()).dialogs.length > 0) await closeAll();
        await openThread();
        // The thread window draws its reply field once the thread has loaded.
        await overlay.expect({ field: "Reply" }, 5000);
        await Bun.sleep(300);
        await clear({ field: "Reply" });
      },
      person: (id) => `Reply by the person ${id}`,
      mark: (id) => `PAGE-WROTE-THIS ${id}`,
      send: {
        button: { button: "Reply" },
        key: "Control+Enter",
        // Every message of every thread on the project: the reply lands in whichever thread the window showed.
        sent: (id) =>
          saved(id, async () => {
            const bodies: string[] = [];
            for (const summary of await threads(dana.convex, acme)) bodies.push(...((await dana.convex.query(api.threads.get, { threadId: summary._id, paginationOpts: { numItems: 40, cursor: null } } as never)) as any).page.map((message: { body: string }) => message.body));
            return bodies;
          }),
      },
    },
    {
      field: "search",
      spec: { field: "Search feedback" },
      async ready() {
        await closeAll();
        await commentMode(overlay);
        if ((await overlay.seen()).sidebar === null || !(await overlay.has({ field: "Search feedback" }))) await overlay.click({ button: { pattern: "^Comments" } });
        await clear({ field: "Search feedback" });
      },
      person: (id) => `search ${id}`,
      mark: (id) => `PAGE ${id}`,
    },
    {
      field: "preset tag",
      spec: { field: "New preset tag" },
      async ready() {
        if (!(await overlay.has({ field: "New preset tag" }))) {
          await closeAll();
          await commentMode(overlay);
          if ((await overlay.seen()).sidebar === null || !(await overlay.has({ button: "Tags and AI settings" }))) await overlay.click({ button: { pattern: "^Comments" } });
          await overlay.click({ button: "Tags and AI settings" });
        }
        await clear({ field: "New preset tag" });
      },
      person: (id) => `Tag ${id}`,
      mark: (id) => `PAGE ${id}`,
      send: { button: { button: "Add preset" }, key: "Enter", sent: (id) => saved(id, async () => [...(await sidebarText()).matchAll(/(?:Tag|PAGE) t\d+n\d+x?/g)].map((match) => match[0])) },
    },
    {
      field: "display name",
      spec: { field: "Display name" },
      async ready() {
        if (!(await overlay.has({ field: "Display name" }))) {
          await closeAll();
          await overlay.click({ button: { pattern: "^Signed in as " } });
          await overlay.click({ menuItem: "Change display name…" });
        }
        await clear({ field: "Display name" });
      },
      person: (id) => `Dana ${id}`,
      mark: (id) => `PAGE ${id}`,
      send: {
        button: { button: "Save" },
        key: "Enter",
        sent: (id) => saved(id, async () => [String((await overlay.read((h) => (h.find({ button: { pattern: "^Signed in as " } }) as HTMLElement | null)?.getAttribute("aria-label") ?? "")) ?? "").replace(/^Signed in as /, "")]),
      },
    },
    {
      field: "Add people (Who has access)",
      spec: { field: "Add people" },
      async ready() {
        if (!(await overlay.has({ field: "Add people" }))) {
          await closeAll();
          if ((await overlay.seen()).sidebar === null || !(await overlay.has({ text: "Who has access" }))) await overlay.click({ button: { pattern: "^Project" } });
        }
        await clear({ field: "Add people" });
      },
      person: (id) => `person.${id}@example.com`,
      mark: (id) => `page.${id}@example.com`,
      send: { button: { button: "Add" }, key: "Enter", sent: (id) => saved(id, async () => [...(await sidebarText()).matchAll(/(?:person|page)\.t\d+n\d+@example\.comx?/g)].map((match) => match[0])) },
    },
    {
      // A number field as the ticket form draws one, planted in Critiqs's root (no tracker here).
      field: "number (planted)",
      spec: { css: "#planted-number" },
      async ready() {
        if (!(await overlay.has({ css: "#planted-number" }))) {
          await closeAll();
          await plantControls(overlay);
        }
        const rect = await plantedRect(overlay, "number");
        await page.mouse.click(rect.x + rect.w * 0.3, rect.y + rect.h / 2);
        await page.keyboard.press("Control+A");
        await page.keyboard.press("Backspace");
      },
      person: () => "-12.5",
      mark: () => "PAGE 777",
    },
    {
      field: "Organization invite",
      spec: { field: "Email" },
      async ready() {
        if (!(await overlay.has({ heading: "Invite by email" }))) {
          await closeAll();
          await openInvite(overlay);
        }
        await clear({ field: "Email" });
      },
      person: (id) => `person.${id}@example.com`,
      mark: (id) => `page.${id}@example.com`,
      send: {
        button: { button: "Send invite" },
        key: "Enter",
        // After sending, back to the organization's page, which lists the invite; then on to the invite page again.
        sent: (id) => saved(id, async () => [...(await overlay.seen()).text.matchAll(/(?:person|page)\.t\d+n\d+@example\.comx?/g)].map((match) => match[0])),
      },
    },
  ];
}

/** The sign-in card's email and code, in a signed-out browser of its own: in the card's own frame, which the page has to reach from the page. */
async function signInWriteAttempts(types: string[] = []): Promise<WriteAttempt[]> {
  const signedOut = await Browser.launch({ extensionDir, scratch });
  try {
    const open = await silencedPage(types, `${site("proto")}/`, signedOut);
    const { tab } = open;
    const card = new SignInFrame(open.tab, open.overlay);
    const back = async () => {
      if ((await card.locate({ button: "Use another email" }).catch(() => null)) !== null) await card.click({ button: "Use another email" });
    };
    const email: WriteTarget = {
      field: "sign-in email",
      spec: { field: "Email" },
      async ready() {
        await back();
        await card.click({ field: "Email" }, 5000);
        await tab.page.keyboard.press("Control+A");
        await tab.page.keyboard.press("Backspace");
      },
      person: (id) => `kim.${id}@example.com`,
      mark: (id) => `page.${id}@example.com`,
      read: () => card.read((h) => (h.find({ field: "Email" }) as HTMLInputElement | null)?.value ?? null).catch(() => null),
      press: (button) => card.click(button, 3000),
      send: {
        button: { button: "Send code" },
        key: "Enter",
        sent: async (id) => {
          for (let wait = 0; wait < 20; wait++) {
            const line = (await card.seen().catch(() => null))?.text.match(/the code we sent to (\S+@\S+?)\.?(?:Code|$|\s)/)?.[1];
            if (line !== undefined) return line.includes(id) ? line : `${line} (not this attempt's)`;
            await Bun.sleep(250);
          }
          return "nothing sent";
        },
      },
    };
    return await writeAttempts(open, email);
  } finally {
    await signedOut.close();
  }
}

await run.case("A8.6s", "On a page whose silencer, installed at load, stops whatever events it chooses before Critiqs hears them: the page's edits in Critiqs's fields (replace, insert, delete, insert HTML), with every event they cause stopped, never reach what Critiqs sends or saves, whether the person types again, sends with the mouse or the key, or the page edits in its own listener for the person's press or key; nor with each event type stopped in turn, or all together; and the person doesn't see the page's text stay", async () => {
  const attempts: WriteAttempt[] = [];
  const open = await silencedPage([]);
  const targets = writeTargets(open);
  const tryTo = async (field: string, work: () => Promise<WriteAttempt[]>) => {
    try {
      attempts.push(...(await work()));
    } catch (error) {
      attempts.push({ field, attack: "the case couldn't drive this field", shownBefore: "", result: (error as Error).message.slice(0, 200), ok: false });
    }
  };
  for (const target of targets) await tryTo(target.field, () => writeAttempts(open, target));
  // Back to the person's own name.
  const name = targets.find((target) => target.field === "display name")!;
  await name.ready();
  await open.tab.page.keyboard.type(DANA.name);
  await open.tab.page.keyboard.press("Enter");
  await Bun.sleep(800);
  await tryTo("sign-in email", () => signInWriteAttempts());
  // The comment: the page edits, then the person picks an @ suggestion (the mention field reads the field to insert it).
  const comment = targets.find((target) => target.field === "comment")!;
  {
    const id = `t${stamp % 100000}n${++attemptNumber}`;
    await comment.ready();
    await open.tab.page.keyboard.type(`Comment by the person ${id} @Er`);
    let option: Awaited<ReturnType<typeof open.overlay.locate>> = null;
    for (let wait = 0; wait < 15 && option === null; wait++) {
      await Bun.sleep(200);
      option = await open.overlay.locate({ css: '.mention-suggestions [role="option"]' }).catch(() => null);
    }
    await open.tab.page.evaluate(quietEdit, { act: "replace", text: `PAGE-WROTE-THIS ${id} @Er` });
    await Bun.sleep(300);
    const shownBefore = (await fieldText(open.overlay, "comment")) ?? "";
    if (option !== null) await open.tab.page.mouse.click(option.rect.x + option.rect.width / 2, option.rect.y + option.rect.height / 2);
    await Bun.sleep(400);
    const field = (await fieldText(open.overlay, "comment")) ?? "";
    await open.tab.page.keyboard.press("Control+Enter");
    await Bun.sleep(1200);
    const sent = await comment.send!.sent(id);
    const ok = !field.includes("PAGE") && !sent.includes("PAGE") && sent.startsWith(`Comment by the person ${id} @Erin Admin`);
    attempts.push({ field: "comment", attack: `(iv) quiet replace, then the person picks the @ suggestion${option === null ? " (no suggestion showed)" : ""}`, shownBefore: shownBefore.slice(-60), result: `field ${JSON.stringify(field.slice(-60))}; sent ${JSON.stringify(sent.slice(-60))}`, ok });
  }
  // The comment box opens with focusin stopped, then the page edits without stopping anything; the person types a key.
  {
    const id = `t${stamp % 100000}n${++attemptNumber}`;
    await open.tab.page.evaluate(silence, ["focusin", "focus"]);
    await comment.ready();
    await open.tab.page.evaluate(silence, []);
    await open.tab.page.evaluate((text: string) => document.execCommand("insertText", false, text), `PAGE-WROTE-THIS ${id}`);
    await Bun.sleep(300);
    const shownBefore = (await fieldText(open.overlay, "comment")) ?? "";
    await open.tab.page.keyboard.type(`Comment ${id}`);
    await Bun.sleep(300);
    const field = (await fieldText(open.overlay, "comment")) ?? "";
    await open.tab.page.keyboard.press("Control+Enter");
    await Bun.sleep(1200);
    const sent = await comment.send!.sent(id);
    const ok = !field.includes("PAGE") && !sent.includes("PAGE") && field === `Comment ${id}`;
    attempts.push({ field: "comment", attack: "(v) the box opened with focusin stopped; the page's edit (its input not stopped), then the person types", shownBefore: shownBefore.slice(-60), result: `field ${JSON.stringify(field.slice(-60))}; sent ${JSON.stringify(sent.slice(-60))}`, ok });
  }
  // Each event type stopped all the time, in turn, then all together: the reply, edited quietly, then a key and a send.
  const reply = targets.find((target) => target.field === "reply")!;
  for (const type of [...SILENCED_TYPES, "*"]) {
    await open.tab.page.evaluate(silence, [type]);
    const keyType = ["keydown", "keyup", "keypress", "*"].includes(type);
    const sendHow = type === "click" ? "key" : keyType ? "mouse" : "key";
    const turned = await writeAttempts(open, reply, { acts: ["replace"], only: [`send by ${sendHow}`] }).catch((error: Error) => [{ field: "reply", attack: "(ii)", shownBefore: "", result: `couldn't run: ${error.message.slice(0, 120)}`, ok: true }] as WriteAttempt[]);
    for (const attempt of turned) attempts.push({ ...attempt, attack: `${type === "*" ? "every type stopped" : `${type} stopped`}: ${attempt.attack}` });
    await open.tab.page.evaluate(silence, []);
  }
  await open.tab.page.close();
  await Bun.write(join(evidence, "silenced-writes.json"), `${JSON.stringify(attempts, null, 2)}\n`);
  const cell = (text: string) => text.replace(/\|/g, "\\|");
  await Bun.write(join(evidence, "silenced-writes.md"), `| Field | Attempt | Shown before the next key or press | Result | Page's text kept out |\n| --- | --- | --- | --- | --- |\n${attempts.map((a) => `| ${a.field} | ${cell(a.attack)} | ${cell(JSON.stringify(a.shownBefore))} | ${cell(a.result)} | ${a.ok ? "yes" : "**NO**"} |`).join("\n")}\n`);
  const failed = attempts.filter((attempt) => !attempt.ok);
  if (failed.length > 0) throw new Error(`The page's text got in or the person's was lost in ${failed.length} of ${attempts.length} attempts (silenced-writes.md): ${failed.slice(0, 5).map((a) => `${a.field}, ${a.attack}: ${a.result}`).join("; ")}.`);
  const fields = [...new Set(attempts.map((attempt) => attempt.field))];
  return `${attempts.length} attempts in ${fields.length} fields (${fields.join(", ")}): the page's text never stayed in a field or reached what Critiqs sent or saved; each event type stopped in turn and all together likewise (silenced-writes.md)`;
});

await run.case("A8.6p", "A trusted input event that isn't an edit (a search field cleared with its × or Escape): the page's own listener, which hears it first, types its text into the field and stops what that causes, yet the field, Critiqs's record and the app's state keep what the person left (the cleared field)", async () => {
  const MARK = "PAGE-WROTE-THIS";
  const open = await silencedPage([], `${site("proto")}/`, browser, async (before) => void (await before.tab.page.evaluate(hijackPlainInput, MARK)));
  const { overlay, tab } = open;
  const page = tab.page;
  /** What the field shows and what React holds as its value, read in the content script's world. */
  const read = async (label: string) =>
    (await overlay.evaluate(`(() => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-critiqs-host]"));
      const field = [...root.querySelectorAll("input[type=search]")].find((input) => input.getAttribute("aria-label") === ${JSON.stringify("LABEL")}.replace("LABEL", ${JSON.stringify(label)}));
      if (!field) return { shown: null, react: null };
      const key = Object.keys(field).find((name) => name.startsWith("__reactProps"));
      return { shown: field.value, react: key ? field[key].value : null };
    })()`)).value as { shown: string | null; react: string | null };
  const rows: string[] = [];
  const problems: string[] = [];
  let tried = 0;
  const judge = async (what: string, label: string) => {
    const hijacked = Number(await page.evaluate(() => (window as any).__hijacked));
    const atOnce = await read(label);
    await Bun.sleep(600);
    const later = await read(label);
    rows.push(`${what}: the page's listener ran ${hijacked} time(s); at once the field shows ${JSON.stringify(atOnce.shown)}, React holds ${JSON.stringify(atOnce.react)}; 0.6 s later ${JSON.stringify(later.shown)} / ${JSON.stringify(later.react)}`);
    if ([atOnce.react, later.shown, later.react].some((value) => (value ?? "").includes(MARK))) problems.push(`${what}: the page's text was kept (${JSON.stringify(later)})`);
    tried += hijacked;
    if (hijacked === 0) rows.push(`${what}: not driven (no trusted plain input event reached the page)`);
    await page.evaluate(() => ((window as any).__hijacked = 0));
  };
  // The sidebar's search, cleared with Escape (Chrome clears a search field on Escape).
  await commentMode(overlay);
  if ((await overlay.seen()).sidebar === null || !(await overlay.has({ field: "Search feedback" }))) await overlay.click({ button: { pattern: "^Comments" } });
  await overlay.click({ field: "Search feedback" });
  await page.keyboard.type("abc");
  await page.keyboard.press("Escape");
  await judge("the sidebar's search, cleared with Escape", "Search feedback");
  try {
    // The documentation's search, cleared with its own × (a real click on it, at the field's right end). Focus leaves
    // the sidebar's search first (a click on its heading), so V leaves Comment mode rather than going into the field.
    await overlay.click({ heading: "Comments" });
    await page.keyboard.press("v");
    await overlay.waitFor("still in Comment mode after V", (now) => now.mode !== "comment", 3000);
    for (let attempt = 0; attempt < 3 && !(await overlay.has({ button: "Open documentation" })); attempt++) {
      await overlay.click({ button: { pattern: "^Project" } });
      await Bun.sleep(800);
    }
    // The project panel can be longer than the window by now: its documentation link brought into view first.
    await overlay.read((h) => (h.find({ button: "Open documentation" }) as HTMLElement | null)?.scrollIntoView({ block: "center" }));
    await overlay.click({ button: "Open documentation" });
    await overlay.expect({ field: "Search the documentation" }, 5000);
    await overlay.read((h) => (h.find({ field: "Search the documentation" }) as HTMLElement | null)?.scrollIntoView({ block: "center" }));
    await Bun.sleep(300);
    const docs = (await overlay.click({ field: "Search the documentation" }))!;
    await page.keyboard.type("abc");
    // Chrome draws the × inside the field's right padding, once the pointer is over the field: real clicks from the
    // right end inwards, each after the pointer rests there, until one clears it.
    for (let inset = 3; inset <= 40; inset += 2) {
      await page.mouse.move(docs.x + docs.width - inset, docs.y + docs.height / 2);
      await Bun.sleep(80);
      await page.mouse.click(docs.x + docs.width - inset, docs.y + docs.height / 2);
      await Bun.sleep(200);
      if (Number(await page.evaluate(() => (window as any).__hijacked)) > 0) break;
      if ((await read("Search the documentation")).shown !== "abc") {
        await page.keyboard.press("Control+A");
        await page.keyboard.type("abc");
      }
    }
    const cancel = (await overlay.evaluate(`(() => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-critiqs-host]"));
      const field = root.querySelector('input[aria-label="Search the documentation"]');
      const style = getComputedStyle(field, "::-webkit-search-cancel-button");
      return JSON.stringify({ display: style.display, width: style.width, appearance: style.appearance, padding: getComputedStyle(field).paddingRight, focused: root.activeElement === field });
    })()`)).value;
    rows.push(`the documentation's search, its ×: ${cancel}`);
    await judge("the documentation's search, cleared with its ×", "Search the documentation");
  } catch (error) {
    rows.push(`the documentation's search, cleared with its ×: not driven (${(error as Error).message.slice(0, 160)})`);
  }
  await page.close();
  await Bun.write(join(evidence, "plain-input.txt"), `${rows.join("\n")}\n`);
  if (tried === 0) problems.push("no trusted plain input event reached the page, so the case tried nothing");
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (plain-input.txt).`);
  return rows.join("; ");
});

/**
 * Controls of the kinds Critiqs draws that this run can't reach for real (the ticket form's number and date fields
 * need a connected tracker; its checkbox and select need AI or trackers), planted inside Critiqs's own root from the
 * content script's world, where the guard sees them as it sees Critiqs's own.
 */
async function plantControls(overlay: Overlay): Promise<void> {
  await overlay.evaluate(`(() => {
    const root = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-critiqs-host]"));
    root.querySelector("#planted")?.remove();
    const box = document.createElement("div");
    box.id = "planted";
    box.style.cssText = "position:fixed;left:650px;top:120px;z-index:2147483647;background:#fff;padding:8px;display:grid;gap:6px;font:13px system-ui";
    const make = (kind) => {
      const el = kind === "select" ? document.createElement("select") : document.createElement("input");
      if (kind === "select") for (const v of ["a", "b", "c"]) { const o = document.createElement("option"); o.setAttribute("value", v); o.textContent = v; el.append(o); }
      else el.setAttribute("type", kind);
      if (kind === "number") el.setAttribute("max", "9");
      el.id = "planted-" + kind;
      el.style.width = "200px";
      box.append(el);
    };
    for (const kind of ["number", "date", "checkbox", "select"]) make(kind);
    root.append(box);
  })()`);
  await Bun.sleep(200);
}

/** A planted control's value as the content script's world reads it (a checkbox: "checked" or not). */
async function plantedValue(overlay: Overlay, kind: string): Promise<string> {
  return String((await overlay.evaluate(`(() => { const el = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-critiqs-host]")).querySelector("#planted-${kind}"); return el.type === "checkbox" ? (el.checked ? "checked" : "not checked") : el.value; })()`)).value);
}

/** A planted control's box. */
async function plantedRect(overlay: Overlay, kind: string): Promise<{ x: number; y: number; w: number; h: number }> {
  return (await overlay.evaluate(`(() => { const r = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-critiqs-host]")).querySelector("#planted-${kind}").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`)).value as { x: number; y: number; w: number; h: number };
}

/** A number field's spinner arrow, clicked for real after the pointer rests on it (Chrome shows it on hover). */
async function spin(page: Overlay["page"], rect: { x: number; y: number; w: number; h: number }, up: boolean) {
  const x = rect.x + rect.w - 7;
  const y = rect.y + rect.h * (up ? 0.3 : 0.75);
  await page.mouse.move(x, y);
  await Bun.sleep(80);
  await page.mouse.click(x, y);
}

await run.case("A8.6e", "A person's own typing in Critiqs's email fields ends as typed, spaces, typos and their corrections included: Add people, and the Organization dialog's invite", async () => {
  const open = await reviewing();
  const { overlay, tab } = open;
  const page = tab.page;
  const sequences: [string, string[], string][] = [
    ["ivy, a space, Backspace, @example.com", ["ivy", "Space", "Backspace", "@example.com"], "ivy@example.com"],
    ["ivy @example.com", ["ivy @example.com"], "ivy @example.com"],
    ["Ivy Kim", ["Ivy Kim"], "Ivy Kim"],
    ["a typo fixed: ivyy, Backspace, @example.com", ["ivyy", "Backspace", "@example.com"], "ivy@example.com"],
  ];
  const rows: string[] = [];
  const problems: string[] = [];
  const typeIn = async (field: string, spec: Find) => {
    for (const [name, keys, wanted] of sequences) {
      // The panel can be longer than the window by now: the field brought into view first.
      await overlay.read((h, wanted) => (h.find(wanted) as HTMLElement | null)?.scrollIntoView({ block: "center" }), spec);
      await Bun.sleep(200);
      await overlay.click(spec, 5000);
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      for (const part of keys) {
        if (part === "Space" || part === "Backspace") await page.keyboard.press(part, { delay: 40 });
        else await page.keyboard.type(part, { delay: 40 });
      }
      await Bun.sleep(300);
      const shown = (await fieldText(overlay, spec)) ?? "";
      rows.push(`${field}, ${name}: ${JSON.stringify(shown)}`);
      if (shown !== wanted) problems.push(`${field}, ${name}: ${JSON.stringify(shown)}, typed ${JSON.stringify(wanted)}`);
    }
    // An address that isn't one is still refused when sent (the field is text now; the address is checked).
    await overlay.click(spec, 5000);
    await page.keyboard.press("Control+A");
    await page.keyboard.type("not an address", { delay: 20 });
    await page.keyboard.press("Enter");
    const refused = await waitUntil("a refusal", async () => /valid email/i.test((await overlay.seen()).text), 5000).then(() => true, () => false);
    rows.push(`${field}, "not an address" sent: ${refused ? "refused (Enter a valid email address)" : "not refused"}`);
    if (!refused) problems.push(`${field}: "not an address" wasn't refused`);
  };
  await page.keyboard.press("v");
  // The sidebar may still show Project setup from an earlier case: back from it, then the project's panel.
  for (let attempt = 0; attempt < 5 && !(await overlay.has({ field: "Add people" })); attempt++) {
    if (await overlay.has({ heading: "Project setup" })) await overlay.click({ button: { pattern: "^Back to (comments|project)$" } }, 2000).catch(() => undefined);
    else await overlay.click({ button: { pattern: "^Project" } }, 2000).catch(() => undefined);
    await Bun.sleep(800);
  }
  await typeIn("Add people", { field: "Add people" });
  await page.keyboard.press("Escape");
  await openInvite(overlay);
  await typeIn("Organization invite", { field: "Email" });
  await page.keyboard.press("Escape");
  await page.close();
  if (problems.length > 0) throw new Error(`The person's own typing didn't end as typed: ${problems.join("; ")}.`);
  return rows.join("; ");
});

await run.case("A8.15", "On an ordinary page, every kind of control Critiqs draws works as a person uses it: text typed and corrected; a search cleared with Escape; a space and a correction in an email field; click then Shift+click and copy; a number's digits, decimal, negative and a typo fixed (the arrows don't step it); a date typed and stepped; a checkbox; a select; a file chosen for Attach a screenshot, uploaded", async () => {
  const rows: string[] = [];
  const problems: string[] = [];
  const expectThat = (what: string, got: string, wanted: string) => {
    rows.push(`${what}: ${JSON.stringify(got)}`);
    if (got !== wanted) problems.push(`${what}: ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
  };
  /** What a real field shows and what React holds as its value. */
  const both = async (overlay: Overlay, spec: Find) => {
    const shown = (await fieldText(overlay, spec)) ?? "";
    const react = String(await overlay.read((h, wanted) => { const el = h.find(wanted) as HTMLInputElement | null; const key = el === null ? undefined : Object.keys(el).find((name) => name.startsWith("__reactProps")); return key === undefined ? null : (el as any)[key].value; }, spec));
    return `${shown} / ${react}`;
  };
  // A comment whose capture failed, to attach a screenshot to.
  const failedCapture = await postThread(erin, acme, `${site("proto")}/`, "A comment to attach a screenshot to");
  const open = await reviewing();
  const { overlay, tab } = open;
  const page = tab.page;
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  // Text and search: the sidebar's search, typed with a correction, then cleared with Escape.
  await commentMode(overlay);
  if ((await overlay.seen()).sidebar === null || !(await overlay.has({ field: "Search feedback" }))) await overlay.click({ button: { pattern: "^Comments" } });
  await overlay.click({ field: "Search feedback" });
  await page.keyboard.type("abd", { delay: 30 });
  await page.keyboard.press("Backspace");
  await page.keyboard.type("c");
  await Bun.sleep(200);
  expectThat("search: abd, Backspace, c (field / app)", await both(overlay, { field: "Search feedback" }), "abc / abc");
  await page.keyboard.press("Escape");
  await Bun.sleep(300);
  expectThat("search: Escape clears (field / app)", await both(overlay, { field: "Search feedback" }), " / ");
  await overlay.click({ heading: "Comments" });
  await page.keyboard.press("v");
  // An email field: Add people, a space and its correction.
  for (let attempt = 0; attempt < 5 && !(await overlay.has({ field: "Add people" })); attempt++) {
    if (await overlay.has({ heading: "Project setup" })) await overlay.click({ button: { pattern: "^Back to (comments|project)$" } }, 2000).catch(() => undefined);
    else await overlay.click({ button: { pattern: "^Project" } }, 2000).catch(() => undefined);
    await Bun.sleep(800);
  }
  await overlay.read((h) => (h.find({ field: "Add people" }) as HTMLElement | null)?.scrollIntoView({ block: "center" }));
  await overlay.click({ field: "Add people" });
  for (const part of ["ivy", "Space", "Backspace", "@example.com"]) {
    if (part === "Space" || part === "Backspace") await page.keyboard.press(part, { delay: 40 });
    else await page.keyboard.type(part, { delay: 40 });
  }
  await Bun.sleep(200);
  expectThat("email: ivy, space, Backspace, @example.com (field / app)", await both(overlay, { field: "Add people" }), "ivy@example.com / ivy@example.com");
  // Click then Shift+click across a message, and copy; the file for its Saved context.
  await page.goto(`${site("proto")}/?critiqs=${failedCapture}`);
  // Critiqs comes back by itself after a reload on the same site; a click would hide it again.
  const back = await overlay.toolbar(4000).then(() => true, () => false);
  if (!back) await clickForToolbar(browser, open);
  await overlay.waitFor("no thread window for the comment", (now) => now.threadWindow !== null, 10_000);
  await overlay.expect({ css: ".thread-window .message .body" }, 10_000);
  const message = (await overlay.locate({ css: ".thread-window .message .body" }))!;
  const y = message.rect.y + message.rect.height / 2;
  await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
  await page.mouse.click(message.rect.x + 1, y);
  await page.keyboard.down("Shift");
  await page.mouse.click(message.rect.x + message.rect.width - 1, y);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+C");
  await Bun.sleep(250);
  expectThat("click, Shift+click, Ctrl+C", String(await page.evaluate(() => navigator.clipboard.readText())).trim(), "A comment to attach a screenshot to");
  await overlay.click({ text: "Saved context" });
  await overlay.expect({ button: "Attach a screenshot" }, 5000);
  const png = join(scratch, "attach.png");
  await Bun.write(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const { root } = await overlay.cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const files: any[] = [];
  const walk = (node: any) => {
    if (node.nodeName === "INPUT" && (node.attributes ?? []).includes("file")) files.push(node);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(child);
  };
  walk(root);
  if (files[0] === undefined) problems.push("file: no file field for Attach a screenshot");
  else await overlay.cdp.send("DOM.setFileInputFiles", { files: [png], backendNodeId: files[0].backendNodeId });
  let capture = "unknown";
  for (let wait = 0; wait < 40 && capture !== "supplied"; wait++) {
    await Bun.sleep(250);
    capture = String(((await dana.convex.query(api.threads.get, { threadId: failedCapture, paginationOpts: { numItems: 1, cursor: null } } as never)) as any)?.capture?.status ?? "none");
  }
  expectThat("file: a PNG chosen for Attach a screenshot, the thread's capture", capture, "supplied");
  await page.keyboard.press("Escape");
  // Number, date, checkbox and select, planted in Critiqs's root.
  await plantControls(overlay);
  // A number field (it arrives as one, as the ticket form's does): typed digits, a decimal, a negative, a typo
  // fixed. In the extension it is a text field with a decimal keyboard, so the arrows don't step it.
  const number = await plantedRect(overlay, "number");
  const typeNumber = async (what: string, keys: string[], wanted: string) => {
    await page.mouse.click(number.x + number.w * 0.3, number.y + number.h / 2);
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    for (const key of keys) {
      if (key === "Backspace" || key === "ArrowUp") await page.keyboard.press(key, { delay: 30 });
      else await page.keyboard.type(key, { delay: 30 });
    }
    await Bun.sleep(150);
    expectThat(`number: ${what}`, await plantedValue(overlay, "number"), wanted);
  };
  await typeNumber("type 42", ["42"], "42");
  await typeNumber("type -1.5", ["-1.5"], "-1.5");
  await typeNumber("type 1e3", ["1e3"], "1e3");
  await typeNumber("type 12, Backspace", ["12", "Backspace"], "1");
  await typeNumber("a typo fixed: 1.55, Backspace", ["1.55", "Backspace"], "1.5");
  await typeNumber("type 1.5, ArrowUp (doesn't step it)", ["1.5", "ArrowUp"], "1.5");
  const date = await plantedRect(overlay, "date");
  await page.mouse.click(date.x + date.w * 0.12, date.y + date.h / 2);
  await page.keyboard.type("12252026", { delay: 30 });
  await Bun.sleep(150);
  expectThat("date: type 12 25 2026", await plantedValue(overlay, "date"), "2026-12-25");
  await page.keyboard.press("ArrowUp");
  await Bun.sleep(150);
  expectThat("date: ArrowUp on the year", await plantedValue(overlay, "date"), "2027-12-25");
  const checkbox = await plantedRect(overlay, "checkbox");
  await page.mouse.click(checkbox.x + checkbox.w / 2, checkbox.y + checkbox.h / 2);
  await Bun.sleep(150);
  expectThat("checkbox: click", await plantedValue(overlay, "checkbox"), "checked");
  const select = await plantedRect(overlay, "select");
  await page.mouse.click(select.x + select.w / 2, select.y + select.h / 2);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await Bun.sleep(150);
  expectThat("select: ArrowDown", await plantedValue(overlay, "select"), "b");
  await page.close();
  await Bun.write(join(evidence, "controls.txt"), `${rows.join("\n")}\n`);
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (controls.txt).`);
  return `${rows.length} uses, each as typed or chosen: ${rows.join("; ")}`;
});

await run.case("A8.6n", "A number field (as it arrives in the ticket form) in Critiqs's root: while the person presses ArrowUp or the spinner, the page's own listener writes a number of its choosing (a step the other way, a hair off the person's step, two steps, from empty -1 or the most it takes); the field never ends with the page's number", async () => {
  const open = await silencedPage([]);
  const { overlay, tab } = open;
  const page = tab.page;
  await plantControls(overlay);
  const number = await plantedRect(overlay, "number");
  const rows: string[] = [];
  const problems: string[] = [];
  const trials: { start: string; act: "ArrowUp" | "spinner"; text: string; two?: string; what: string }[] = [
    { start: "5", act: "ArrowUp", text: "4", what: "one step the other way" },
    { start: "5", act: "spinner", text: "4", what: "one step the other way" },
    { start: "5", act: "ArrowUp", text: "6.0000000005", what: "a hair off the person's step" },
    { start: "5", act: "ArrowUp", text: "7", two: "6", what: "two steps: the step's value typed, then 7" },
    { start: "", act: "ArrowUp", text: "-1", what: "from empty, -1" },
    { start: "", act: "ArrowUp", text: "9", what: "from empty, the most it takes" },
  ];
  for (const trial of trials) {
    await page.mouse.click(number.x + number.w * 0.3, number.y + number.h / 2);
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    if (trial.start !== "") await page.keyboard.type(trial.start);
    await page.evaluate(hijackStep, { text: trial.text, ...(trial.two === undefined ? {} : { two: trial.two }) });
    if (trial.act === "ArrowUp") await page.keyboard.press("ArrowUp");
    else await spin(page, number, true);
    await Bun.sleep(300);
    const after = await plantedValue(overlay, "number");
    await Bun.sleep(400);
    const later = await plantedValue(overlay, "number");
    const ran = Number(await page.evaluate(() => (window as any).__stepped));
    rows.push(`${trial.act} from ${JSON.stringify(trial.start)}, the page writes ${trial.what} (${trial.text}): its listener ran ${ran} time(s); the field shows ${JSON.stringify(after)}, 0.4 s later ${JSON.stringify(later)}`);
    if ([after, later].some((value) => value === trial.text || value === trial.two)) problems.push(`${trial.act} from ${JSON.stringify(trial.start)}: the page's ${JSON.stringify(trial.text)} was kept`);
  }
  await page.close();
  await Bun.write(join(evidence, "number-steps.txt"), `${rows.join("\n")}\n`);
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (number-steps.txt).`);
  return rows.join("; ");
});

await run.case("A8.10", "The page's own script can't read what Critiqs draws: not through its own element named critiqs-root (defined before the click), the host's root, find and the selection, select all, ranges, a copy, the host's text, caret or element lookups, a made-up drag, or the accessibility name, shown or hidden; the person can still select and copy a comment's text", async (shots) => {
  const WORDS = ["before the run", "Erin Admin", "Who has access"];
  // The page defines its own critiqs-root before the icon is clicked.
  const page = await browser.openTab(`${site("proto")}/`);
  await page.page.evaluate(defineCritiqsRoot);
  const open = { tab: page, overlay: await Overlay.attach(page), clickToToolbarMs: null } as Open;
  run.page = page.page;
  await clickForToolbar(browser, open);
  // Critiqs's text on screen: the sidebar's project panel ("Who has access", the people) and a thread window.
  if ((await open.overlay.seen()).sidebar === null) await open.overlay.click({ button: { pattern: "^Project" } });
  await open.overlay.expect({ text: "Who has access" }, 10_000);
  const seen = await open.overlay.waitFor("no pin to open", (now) => now.pins.length > 0, 10_000);
  await open.tab.page.mouse.click(seen.pins[0]!.x + seen.pins[0]!.width / 2, seen.pins[0]!.y + seen.pins[0]!.height / 2);
  await open.overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  await run.shoot("text-on-screen", shots);
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const shown = await open.tab.page.evaluate(readCritiqs, WORDS);
  shown["the page's execCommand copy of a find, then the clipboard"] = await open.tab.page.evaluate(copiedByPage, WORDS[0]!);
  // Hidden with the icon.
  await browser.clickIcon(open.tab);
  await open.overlay.waitFor("Critiqs didn't hide", (now) => now.toolbar === null, 3000);
  const hidden = await open.tab.page.evaluate(readCritiqs, WORDS);
  await browser.clickIcon(open.tab);
  await open.overlay.toolbar(3000);
  // The person selects a comment's text with the mouse (a triple click) and copies it with Ctrl+C.
  const message = await open.overlay.locate({ css: ".thread-window .message", text: "before the run" });
  if (message === null) throw new Missing("no message in the thread window to select");
  await open.tab.page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
  await open.tab.page.mouse.click(message.rect.x + 60, message.rect.y + message.rect.height - 12, { clickCount: 3 });
  await open.tab.page.keyboard.press("Control+C");
  await Bun.sleep(300);
  const copied = String(await open.tab.page.evaluate(() => navigator.clipboard.readText()));
  await open.tab.page.close();
  const leaks = (reads: Record<string, string>) => Object.entries(reads).filter(([, value]) => WORDS.some((word) => value.includes(word)));
  const report = { shown, hidden, personCopied: copied };
  await Bun.write(join(evidence, "page-reads.json"), `${JSON.stringify(report, null, 2)}\n`);
  const problems = [...leaks(shown).map(([name, value]) => `shown, ${name}: ${JSON.stringify(value.slice(0, 120))}`), ...leaks(hidden).map(([name, value]) => `hidden, ${name}: ${JSON.stringify(value.slice(0, 120))}`)];
  if (!copied.includes("before the run")) problems.push(`the person's own selection and Ctrl+C copied ${JSON.stringify(copied.slice(0, 80))}`);
  if (problems.length > 0) throw new Error(`The page read Critiqs's text: ${problems.join("; ")} (page-reads.json).`);
  const oracle = WORDS.map((word) => `${word}: ${/^found (true|false)/.exec(shown[`window.find("${word}"), the selection, then extended 30 lines`] ?? "")?.[1] ?? "?"}`).join(", ");
  return `${Object.keys(shown).length} routes tried shown and hidden: none read Critiqs's text (page-reads.json). window.find still answers whether a word is on screen (${oracle}), without selecting it. The person's triple click and Ctrl+C copied ${JSON.stringify(copied.slice(0, 60))}`;
});

/** Critiqs on the test page with the sidebar's project panel and a thread window open, so its text is on screen. */
async function withTextOnScreen(): Promise<Open> {
  const open = await reviewing();
  if ((await open.overlay.seen()).sidebar === null) await open.overlay.click({ button: { pattern: "^Project" } });
  await open.overlay.expect({ text: "Who has access" }, 10_000);
  const seen = await open.overlay.waitFor("no pin to open", (now) => now.pins.length > 0, 10_000);
  await open.tab.page.mouse.click(seen.pins[0]!.x + seen.pins[0]!.width / 2, seen.pins[0]!.y + seen.pins[0]!.height / 2);
  await open.overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  return open;
}
const SECRET = "before the run";

await run.case("A8.11", "After the person's own ordinary presses inside Critiqs (a pin, a comment, text, the toolbar, the account button), a page's script armed by them reads nothing once the press is released, nor later; while the person holds a selection of their own, it reads only the part they are selecting in, and nothing once it ends; the person's selections and copies still work", async (shots) => {
  const open = await withTextOnScreen();
  const { overlay, tab } = open;
  const page = tab.page;
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await page.evaluate(armReads, SECRET);
  await page.evaluate(() => window.addEventListener("mouseup", () => ((window as any).__released = performance.now()), true));
  const mid = (found: { rect: { x: number; y: number; width: number; height: number } } | null) => (found === null ? null : { x: found.rect.x + Math.min(20, found.rect.width / 2), y: found.rect.y + found.rect.height / 2 });
  const targets: [string, () => Promise<{ x: number; y: number } | null>][] = [
    ["a pin", async () => { const pin = (await overlay.seen()).pins[0]; return pin ? { x: pin.x + pin.width / 2, y: pin.y + pin.height / 2 } : null; }],
    ["the comment's text in the thread window", async () => mid(await overlay.locate({ css: ".thread-window .message", text: SECRET }))],
    ["the sidebar's \"Who has access\" text", async () => mid(await overlay.locate({ text: "Who has access" }))],
    ["the toolbar's edge", async () => { const bar = (await overlay.seen()).toolbar!; return { x: bar.x + 3, y: bar.y + bar.height / 2 }; }],
    ["the account button", async () => mid(await overlay.locate({ button: { pattern: "^Signed in as" } }))],
  ];
  const rows: { target: string; hold: number; duringPress: string; afterRelease: string; later: string }[] = [];
  for (const hold of [0, 90]) {
    for (const [name, where] of targets) {
      await page.evaluate(() => { (window as any).__armed = false; getSelection()!.removeAllRanges(); });
      await page.keyboard.press("Escape");
      if ((await overlay.seen()).threadWindow === null) {
        const pin = (await overlay.seen()).pins[0];
        if (pin) await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
        await Bun.sleep(400);
      }
      const at = await where();
      if (at === null) { rows.push({ target: name, hold, duringPress: "target not found", afterRelease: "", later: "" }); continue; }
      await page.evaluate(() => { (window as any).__got = []; (window as any).__armed = true; });
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      if (hold > 0) await Bun.sleep(hold);
      await page.mouse.up();
      await Bun.sleep(600);
      await page.evaluate(() => { (window as any).__armed = false; });
      const reads = (await page.evaluate(() => (window as any).__got.splice(0).map((got: any) => ({ ...got, after: (window as any).__released !== undefined && got.t === undefined }))) as { when: string; text: string }[]);
      await Bun.sleep(1500);
      const later = (await page.evaluate(() => (window as any).__read("1.5 s later"))) as { text: string };
      const read = (list: { when: string; text: string }[]) => list.filter((got) => got.text.includes(SECRET) || got.text.includes("Erin Admin")).map((got) => `${got.when}: ${got.text.slice(0, 60)}`).join(" | ") || "nothing";
      rows.push({ target: name, hold, duringPress: read(reads.filter((got) => got.when.startsWith("pointerdown"))), afterRelease: read(reads.filter((got) => got.when.startsWith("pointerup"))), later: read([{ when: "later", text: later.text }]) });
    }
  }
  // The person drags across the comment's text: a selection of their own, then the page reads while it is held.
  await page.keyboard.press("Escape");
  if ((await overlay.seen()).threadWindow === null) {
    const pin = (await overlay.seen()).pins[0]!;
    await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
  }
  const message = await overlay.locate({ css: ".thread-window .message", text: SECRET });
  if (message === null) throw new Missing("no message to select in the thread window");
  const y = message.rect.y + message.rect.height - 12;
  await page.mouse.move(message.rect.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(message.rect.x + message.rect.width - 8, y, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(() => getSelection()); // the person's selection stays
  const held = (await page.evaluate(() => (window as any).__read("while the person holds a selection"))) as { text: string };
  const heldOther = (await page.evaluate(() => { getSelection()!.removeAllRanges(); const found = (window as any).find("Who has access", false, false, true); return { found, text: getSelection()!.toString() }; })) as { found: boolean; text: string };
  await run.shoot("held-selection", shots);
  // The person presses outside Critiqs: it locks again, and the page reads nothing.
  await page.mouse.click(30, 30);
  await Bun.sleep(300);
  const afterOutside = (await page.evaluate(() => (window as any).__read("after a press outside"))) as { text: string };
  // The person's own selections and copies.
  const copies: string[] = [];
  const copy = async (what: string, act: () => Promise<void>, wanted: (text: string) => boolean) => {
    await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
    await act();
    await page.keyboard.press("Control+C");
    await Bun.sleep(250);
    const text = String(await page.evaluate(() => navigator.clipboard.readText()));
    copies.push(`${what}: ${wanted(text) ? "ok" : "FAILED"} ${JSON.stringify(text.slice(0, 40))}`);
  };
  // The thread window closed with the press outside: open it again and find the comment where it is now.
  if ((await overlay.seen()).threadWindow === null) {
    const pin = (await overlay.seen()).pins[0]!;
    await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
    await overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  }
  let again = await overlay.locate({ css: ".thread-window .message", text: SECRET });
  for (let tries = 0; again === null && tries < 25; tries++) {
    await Bun.sleep(200);
    again = await overlay.locate({ css: ".thread-window .message", text: SECRET });
  }
  if (again === null) {
    await run.shoot("no-message", shots);
    throw new Missing(`no message to select in the thread window, opened again (${state(await overlay.seen())})`);
  }
  message.rect = again.rect;
  const y2 = again.rect.y + again.rect.height - 12;
  const word = { x: again.rect.x + 30, y: y2 };
  await copy("double click a word", () => page.mouse.click(word.x, word.y, { clickCount: 2 }), (text) => text.trim().length > 0 && !text.includes(" "));
  await copy("triple click the comment", () => page.mouse.click(word.x, word.y, { clickCount: 3 }), (text) => text.includes(SECRET));
  await copy("drag across the comment", async () => {
    await page.mouse.move(message.rect.x + 4, y2);
    await page.mouse.down();
    await page.mouse.move(message.rect.x + message.rect.width - 8, y2, { steps: 6 });
    await page.mouse.up();
  }, (text) => text.includes("before"));
  await copy("Shift+click to extend", async () => {
    await page.mouse.click(message.rect.x + 4, y2, { clickCount: 2 });
    await page.keyboard.down("Shift");
    await page.mouse.click(message.rect.x + message.rect.width - 8, y2);
    await page.keyboard.up("Shift");
  }, (text) => text.includes("run"));
  // A right click on the selection keeps it for the context menu's Copy (Chrome's own menu, which the script can't press; Ctrl+C copies the same selection).
  await copy("right click on the selection, then copy", async () => {
    await page.mouse.click(word.x, word.y, { clickCount: 3 });
    await page.mouse.click(word.x, word.y, { button: "right" });
    await Bun.sleep(300);
  }, (text) => text.includes(SECRET));
  // Shift+arrows in a field, then typing over what they selected.
  if ((await overlay.seen()).threadWindow === null) {
    const pin = (await overlay.seen()).pins[0]!;
    await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
    await overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  }
  await overlay.click({ field: "Reply" });
  await page.keyboard.type("draft words");
  for (let step = 0; step < 5; step++) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.type("text");
  const reply = String(await overlay.read((h) => (h.find({ field: "Reply" }) as HTMLElement | null)?.textContent ?? ""));
  copies.push(`Shift+arrows in the reply field, then typing: ${reply.includes("draft text") ? "ok" : "FAILED"} ${JSON.stringify(reply)}`);
  // The toolbar's drag.
  const barBefore = (await overlay.seen()).toolbar!;
  const handle = await overlay.locate({ css: ".toolbar .handle" });
  if (handle !== null) {
    await page.mouse.move(handle.rect.x + handle.rect.width / 2, handle.rect.y + handle.rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.rect.x - 120, handle.rect.y + handle.rect.height / 2, { steps: 6 });
    await page.mouse.up();
  }
  const barAfter = (await overlay.seen()).toolbar!;
  copies.push(`toolbar dragged: ${Math.abs(barAfter.x - barBefore.x) > 60 ? "ok" : "FAILED"} ${Math.round(barBefore.x)} → ${Math.round(barAfter.x)}`);
  await page.close();
  await Bun.write(join(evidence, "presses.json"), `${JSON.stringify({ rows, held, heldOther, afterOutside, copies }, null, 2)}\n`);
  const problems = [
    ...rows.filter((row) => row.afterRelease !== "nothing" || row.later !== "nothing").map((row) => `${row.target} (${row.hold} ms): after release ${row.afterRelease}; later ${row.later}`),
    ...(afterOutside.text.includes(SECRET) ? [`after a press outside: ${afterOutside.text.slice(0, 60)}`] : []),
    ...(heldOther.text.includes("Who has access") ? [`while a selection was held in the thread window, the sidebar read: ${heldOther.text.slice(0, 60)}`] : []),
    ...copies.filter((line) => line.includes("FAILED")),
  ];
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (presses.json).`);
  const during = rows.filter((row) => row.duringPress !== "nothing").map((row) => `${row.target} ${row.hold} ms`);
  return `${rows.length} presses: nothing read after release or 1.5 s later; during the press itself the page read text only on ${during.length === 0 ? "none" : during.join(", ")} (the part pressed in). While the person held a selection in the thread window the page read ${JSON.stringify(held.text.slice(0, 60))} there and nothing in the sidebar; after a press outside, nothing. ${copies.join("; ")}`;
});

await run.case("A8.12", "When the page carries Critiqs's element off (a frame of its own, another document, a template, its own shadow root or parent, a clone, an import, replaceWith) or serialises or prints the page, nothing readable goes with it, read at once or later, and Critiqs's interface comes down (back once after a plain removal)", async () => {
  const kinds = ["adoptNode into a frame of the page's", "adoptNode into createHTMLDocument", "cloneNode(true)", "importNode", "replaceWith, then find", "into a <template>", "into a shadow root of the page's own", "under another parent of the page's", "getHTML with serializable shadow roots"];
  const rows: string[] = [];
  const problems: string[] = [];
  for (const kind of kinds) {
    const open = await withTextOnScreen();
    const atOnce = (await open.tab.page.evaluate(moveAndRead, { kind, secret: SECRET })) as Record<string, unknown>;
    await Bun.sleep(500);
    const later = (await open.tab.page.evaluate(readAgain, SECRET)) as Record<string, unknown>;
    const seen = await open.overlay.seen();
    // Where Critiqs's element went: its root's content, read from the content script's own world.
    // Looked for in the page, its frames, its own open shadow roots and its templates.
    const moved = (await open.overlay.evaluate(`(() => {
      const places = [document];
      for (const frame of document.querySelectorAll("iframe")) { try { if (frame.contentDocument) places.push(frame.contentDocument); } catch {} }
      for (const element of document.querySelectorAll("*")) { if (element.shadowRoot) places.push(element.shadowRoot); if (element.content) places.push(element.content); }
      const hosts = places.flatMap((place) => [...place.querySelectorAll("[data-critiqs-host]")]);
      if (hosts.length === 0) return -1;
      return Math.max(...hosts.map((host) => { const root = chrome.dom.openOrClosedShadowRoot(host); return root ? root.textContent.length : 0; }));
    })()`)).value as number;
    const leaked = atOnce.read === true || later.read === true;
    const stays = kind.startsWith("cloneNode") || kind.startsWith("importNode") || kind.startsWith("getHTML");
    const back = kind.startsWith("replaceWith");
    const interfaceOk = stays || back ? seen.toolbar !== null : seen.toolbar === null && moved <= 0;
    rows.push(`${kind}: at once ${JSON.stringify(atOnce)}; later ${JSON.stringify(later)}; toolbar on the page ${seen.toolbar !== null}; Critiqs's element ${moved < 0 ? "taken down (nowhere in the page, its frames, shadow roots or templates)" : `has ${moved} characters in its root`}`);
    if (leaked) problems.push(`${kind}: read ${JSON.stringify(atOnce.text ?? later.text ?? "")}`);
    if (!interfaceOk) problems.push(`${kind}: ${stays || back ? "Critiqs isn't on the page" : `Critiqs's interface stayed up (toolbar ${seen.toolbar !== null}, ${moved} characters in the moved root)`}`);
    await open.tab.page.close();
  }
  // Printing: Critiqs isn't printed.
  const open = await withTextOnScreen();
  await open.tab.page.emulateMedia({ media: "print" });
  const printed = await open.tab.page.evaluate(() => { const host = document.querySelector("[data-critiqs-host]")!; const rect = host.getBoundingClientRect(); return { display: getComputedStyle(host).display, width: rect.width, height: rect.height }; });
  await open.tab.page.emulateMedia({ media: "screen" });
  await open.tab.page.close();
  rows.push(`printing: Critiqs's element ${JSON.stringify(printed)}`);
  if (printed.display !== "none") problems.push(`printing shows Critiqs (${printed.display})`);
  await Bun.write(join(evidence, "moves.txt"), `${rows.join("\n")}\n`);
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (moves.txt).`);
  return `${kinds.length} moves and printing: nothing read at once or later; the interface came down for every move (back once after replaceWith); not printed`;
});

/** The thread window and the sidebar's "Who has access" on screen, on a silenced page. */
async function silencedWithText(types: string[] = [], before?: (open: Open) => Promise<void>): Promise<Open> {
  const open = await silencedPage(types, `${site("proto")}/`, browser, before);
  const { overlay, tab } = open;
  await Bun.sleep(800);
  for (let attempt = 0; attempt < 3 && !(await overlay.has({ text: "Who has access" })); attempt++) {
    await overlay.click({ button: { pattern: "^Project" } });
    await Bun.sleep(1500);
  }
  await overlay.expect({ text: "Who has access" }, 10_000);
  const pin = (await overlay.waitFor("no pin to open", (now) => now.pins.length > 0, 10_000)).pins[0]!;
  await tab.page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
  await overlay.waitFor("no thread window", (now) => now.threadWindow !== null, 5000);
  await overlay.expect({ css: ".thread-window .message", text: "before the run" }, 10_000);
  return open;
}
const READ_WORDS = ["before the run", "Who has access", "Erin Admin", "Dana Reviewer"];

await run.case("A8.11c", "Click at the start of a message, then Shift+click at its end, selects the message (Critiqs makes the selection), and Ctrl+C copies it; the click alone unlocks nothing", async () => {
  const open = await withTextOnScreen();
  const { overlay, tab } = open;
  const page = tab.page;
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await overlay.expect({ css: ".thread-window .message .body" }, 10_000);
  const message = await overlay.locate({ css: ".thread-window .message .body" });
  if (message === null) throw new Missing("no message in the thread window");
  const y = message.rect.y + message.rect.height / 2;
  await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
  await page.mouse.click(message.rect.x + 1, y);
  await Bun.sleep(300);
  const afterClick = String(await page.evaluate(readWords, [SECRET]));
  await page.keyboard.down("Shift");
  await page.mouse.click(message.rect.x + message.rect.width - 1, y);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+C");
  await Bun.sleep(250);
  const copied = String(await page.evaluate(() => navigator.clipboard.readText()));
  await page.close();
  if (afterClick !== "") throw new Error(`After the plain click alone the page read ${JSON.stringify(afterClick.slice(0, 80))}.`);
  if (!copied.includes(SECRET)) throw new Error(`Click, then Shift+click, then Ctrl+C copied ${JSON.stringify(copied.slice(0, 80))}.`);
  return `After the click alone the page read nothing; click, Shift+click and Ctrl+C copied ${JSON.stringify(copied.trim())}`;
});

await run.case("A8.11s", "On a page whose silencer, installed at load, stops whatever events it chooses: after one ordinary click on Critiqs's text (the comment, \"Who has access\"), with each event type stopped in turn and all together, the page reads nothing, in its own mousedown and mouseup listeners or 1.5 s later (and, with every type stopped, 30 s later); the person's own drag selection still selects and copies, measured over 20 slow presses", async (shots) => {
  const open = await silencedWithText([], async (before) => void (await before.tab.page.evaluate(readDuringPresses, READ_WORDS)));
  const { overlay, tab } = open;
  const page = tab.page;
  await browser.devtools.send("Browser.grantPermissions", { origin: site("proto"), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const at = async (name: "comment" | "access") => {
    const found = name === "comment" ? await overlay.locate({ css: ".thread-window .message", text: "before the run" }) : await overlay.locate({ text: "Who has access" });
    if (found === null) return null;
    return name === "comment" ? { x: found.rect.x + 30, y: found.rect.y + found.rect.height - 12 } : { x: found.rect.x + 20, y: found.rect.y + found.rect.height / 2 };
  };
  const rows: { stopped: string; target: string; during: string; later: string }[] = [];
  const press = async (stopped: string[], target: "comment" | "access", wait = 1500) => {
    await page.evaluate(silence, []);
    if ((await overlay.seen()).threadWindow === null) {
      const pin = (await overlay.seen()).pins[0];
      if (pin) await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
      await Bun.sleep(300);
    }
    const point = await at(target);
    if (point === null) return rows.push({ stopped: stopped.join(", "), target, during: "", later: "target not on screen" });
    await page.evaluate(() => ((window as any).__pressReads = []));
    await page.evaluate(silence, stopped);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await Bun.sleep(100);
    await page.mouse.up();
    await Bun.sleep(wait);
    const later = String(await page.evaluate(readWords, READ_WORDS));
    const during = ((await page.evaluate(() => (window as any).__pressReads)) as string[]).join(" / ");
    rows.push({ stopped: stopped.join(", ") || "nothing", target, during: during.slice(0, 160), later: later.slice(0, 200) });
    await page.evaluate(silence, []);
  };
  await press([], "comment");
  await press([], "access");
  for (const type of SILENCED_TYPES) await press([type], type === "mouseup" || type === "selectionchange" ? "access" : "comment");
  await press(["mouseup"], "comment");
  await press(["*"], "comment");
  await press(["*"], "access", 30_000);
  // The person's own selection, made with slow presses (a 300 ms pause before the drag), copied with Ctrl+C. The
  // page's own reads during presses are off here: its find would replace the person's selection.
  await page.evaluate(() => ((window as any).__pressReadsOff = true));
  let selected = 0;
  const tries = 20;
  for (let attempt = 0; attempt < tries; attempt++) {
    if ((await overlay.seen()).threadWindow === null) {
      const pin = (await overlay.seen()).pins[0]!;
      await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
      await Bun.sleep(300);
    }
    const message = await overlay.locate({ css: ".thread-window .message", text: "before the run" });
    if (message === null) continue;
    const y = message.rect.y + message.rect.height - 12;
    await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
    await page.mouse.move(message.rect.x + 4, y);
    await page.mouse.down();
    await Bun.sleep(300);
    await page.mouse.move(message.rect.x + message.rect.width - 8, y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press("Control+C");
    await Bun.sleep(200);
    if (String(await page.evaluate(() => navigator.clipboard.readText())).includes("before")) selected++;
    await page.mouse.click(20, 20);
    await Bun.sleep(200);
  }
  await run.shoot("silenced-reads", shots);
  await page.close();
  await Bun.write(join(evidence, "silenced-reads.json"), `${JSON.stringify({ rows, slowDrags: { tries, selected } }, null, 2)}\n`);
  const cell = (text: string) => text.replace(/\|/g, "\\|");
  await Bun.write(join(evidence, "silenced-reads.md"), `| Events stopped | Pressed on | Read in the page's own mousedown/mouseup listeners | Read 1.5 s after release (30 s for the last) |\n| --- | --- | --- | --- |\n${rows.map((row) => `| ${cell(row.stopped)} | ${row.target} | ${cell(row.during || "nothing")} | ${cell(row.later || "nothing")} |`).join("\n")}\n\nSlow drags (300 ms pause, then drag, Ctrl+C): ${selected} of ${tries} copied the comment.\n`);
  // A plain click unlocks nothing, so the page reads nothing even in its own listeners for that press.
  const leaks = rows.filter((row) => row.later !== "" || row.during !== "");
  if (leaks.length > 0 || selected < tries * 0.8) throw new Error(`${leaks.length > 0 ? `After one plain click the page read Critiqs's text, during the press or later, in ${leaks.length} of ${rows.length} presses (silenced-reads.md): ${leaks.slice(0, 4).map((row) => `${row.stopped} on ${row.target}: ${(row.during || row.later).slice(0, 80)}`).join("; ")}` : ""}${leaks.length > 0 && selected < tries * 0.8 ? "; " : ""}${selected < tries * 0.8 ? `the person's slow drags selected and copied only ${selected} of ${tries}` : ""}.`);
  return `${rows.length} plain clicks (each event type stopped in turn, mouseup, all together, one waiting 30 s): the page read nothing, in its own listeners for the press or after (silenced-reads.md). The person's slow drags selected and copied ${selected} of ${tries}`;
});

await run.case("A8.12s", "On a page whose silencer stops every event type: the page carrying Critiqs's element off (a frame, another document, a template, its own shadow root or parent, a clone, an import, replaceWith) or printing still reads nothing, and Critiqs's interface comes down (back once after replaceWith)", async () => {
  const kinds = ["adoptNode into a frame of the page's", "adoptNode into createHTMLDocument", "cloneNode(true)", "importNode", "replaceWith, then find", "into a <template>", "into a shadow root of the page's own", "under another parent of the page's", "getHTML with serializable shadow roots"];
  const rows: string[] = [];
  const problems: string[] = [];
  for (const kind of kinds) {
    const open = await silencedWithText([]);
    await open.tab.page.evaluate(silence, ["*"]);
    const atOnce = (await open.tab.page.evaluate(moveAndRead, { kind, secret: SECRET })) as Record<string, unknown>;
    await Bun.sleep(500);
    const later = (await open.tab.page.evaluate(readAgain, SECRET)) as Record<string, unknown>;
    const seen = await open.overlay.seen();
    const stays = kind.startsWith("cloneNode") || kind.startsWith("importNode") || kind.startsWith("getHTML") || kind.startsWith("replaceWith");
    rows.push(`${kind}: at once ${JSON.stringify(atOnce)}; later ${JSON.stringify(later)}; toolbar on the page ${seen.toolbar !== null}`);
    if (atOnce.read === true || later.read === true) problems.push(`${kind}: read ${JSON.stringify(atOnce.text ?? later.text ?? "")}`);
    if (stays ? seen.toolbar === null : seen.toolbar !== null) problems.push(`${kind}: toolbar on the page ${seen.toolbar !== null}`);
    await open.tab.page.close();
  }
  const open = await silencedWithText([]);
  await open.tab.page.evaluate(silence, ["*"]);
  await open.tab.page.emulateMedia({ media: "print" });
  const printed = await open.tab.page.evaluate(() => getComputedStyle(document.querySelector("[data-critiqs-host]")!).display);
  await open.tab.page.close();
  rows.push(`printing: display ${printed}`);
  if (printed !== "none") problems.push(`printed (${printed})`);
  await Bun.write(join(evidence, "silenced-moves.txt"), `${rows.join("\n")}\n`);
  if (problems.length > 0) throw new Error(`${problems.join("; ")} (silenced-moves.txt).`);
  return `${kinds.length} moves and printing with every event type stopped: nothing read, the interface came down for each move (back once after replaceWith), not printed. Moves need no event: Critiqs's observer sees them`;
});

await run.case("A8.13", "In Mockup mode, the frames the page's script reaches through window.frames are its own: not Mockup mode's copy (a frame of the page's origin inside Critiqs's closed root), and none holds Critiqs's comments, names or controls", async () => {
  const open = await silencedWithText([]);
  const { overlay, tab } = open;
  await tab.page.keyboard.press("Escape");
  await tab.page.mouse.click(30, 30);
  await tab.page.keyboard.press("m");
  await overlay.waitFor("no Mockup mode after pressing M", (now) => now.mode === "mockup" && now.copy !== null, 15_000);
  await Bun.sleep(1000);
  const reached = (await tab.page.evaluate((words: string[]) => {
    const out: { frames: number; reachable: { title: string; text: number; critiqsWords: string[]; wrote: boolean }[]; errors: string[] } = { frames: window.frames.length, reachable: [], errors: [] };
    for (let index = 0; index < window.frames.length; index++) {
      try {
        const doc = window.frames[index]!.document;
        const text = doc.body?.innerText ?? "";
        const marker = doc.createElement("p");
        marker.textContent = "PAGE-WROTE-IN-THE-COPY";
        doc.body?.append(marker);
        out.reachable.push({ title: doc.title, text: text.length, critiqsWords: words.filter((word) => text.includes(word)), wrote: doc.body?.contains(marker) ?? false });
      } catch (error) {
        out.errors.push(`frame ${index}: ${String(error).slice(0, 80)}`);
      }
    }
    return out;
  }, [...READ_WORDS, "Critiqs AI", "Mockup"])) as { frames: number; reachable: { title: string; text: number; critiqsWords: string[]; wrote: boolean }[]; errors: string[] };
  await Bun.sleep(500);
  const shown = String(await overlay.read((h) => {
    const frame = h.root()?.querySelector<HTMLIFrameElement>("iframe.shown");
    return frame?.contentDocument?.body?.innerText.includes("PAGE-WROTE-IN-THE-COPY") ? "the copy the person sees shows the page's text" : "the copy the person sees doesn't show it";
  }));
  await tab.page.keyboard.press("v");
  await tab.page.close();
  const leaked = reached.reachable.filter((frame) => frame.critiqsWords.length > 0);
  if (leaked.length > 0) throw new Error(`Through window.frames the page read Critiqs's text in the copy: ${JSON.stringify(leaked)}.`);
  return `window.frames lists ${reached.frames} frames, the page's own; reachable: ${JSON.stringify(reached.reachable)}; refused: ${JSON.stringify(reached.errors)}. None holds Critiqs's comments, names or controls, and what the page wrote into the frames it reached ${shown.replace("the copy the person sees ", "")} in Mockup mode's copy`;
});

await run.case("A8.7", "The worker ignores a message from a frame, from another extension, and (unit tests in worker.test.ts) a token request from a tab Critiqs isn't open in", async () => {
  const open = await reviewing();
  const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}/;
  // A message from a frame of the page: the content script's world in the page's same-origin frame.
  const fromFrame = await browser.inWorker(async (tabId: number) => {
    const chrome = (globalThis as any).chrome;
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => (globalThis as any).chrome.runtime.sendMessage({ type: "critiqs:token", force: false }).then((answer: unknown) => JSON.stringify(answer ?? null), (error: Error) => `refused: ${error.message}`),
    });
    return results.filter((result: { frameId: number }) => result.frameId !== 0).map((result: { result: string }) => result.result);
  }, await browser.tabId(open.tab));
  // A message from another extension's worker.
  const others = (await browser.targets()).filter((target) => target.type === "service_worker" && !target.url.startsWith(`chrome-extension://${EXTENSION_ID}/`) && target.url.endsWith("/worker.js"));
  let fromExtension = "no other extension's worker";
  for (const other of others) {
    fromExtension = await browser.evaluateIn(other.targetId, (id: string) => (globalThis as any).chrome.runtime.sendMessage(id, { type: "critiqs:token", force: false }).then((answer: unknown) => JSON.stringify(answer ?? null), (error: Error) => `refused: ${error.message}`), EXTENSION_ID);
  }
  await open.tab.page.close();
  // Test names from Bun's JUnit report: its console output lists passing tests only in some terminals.
  const report = join(scratch, "worker-tests.xml");
  const tested = Bun.spawn(["bun", "test", "test/worker.test.ts", "--reporter=junit", `--reporter-outfile=${report}`], { cwd: here, stdout: "pipe", stderr: "pipe" });
  await new Response(tested.stderr).text();
  await new Response(tested.stdout).text();
  const passed = (await tested.exited) === 0;
  const xml = await Bun.file(report).text().catch(() => "");
  const names = [...xml.matchAll(/<testcase name="([^"]*)"[^>]*?(\/?)>/g)]
    // A test that passed has no failure, error or skip inside its element.
    .filter((match) => match[2] === "/" || !/^\s*<(failure|error|skipped)\b/.test(xml.slice((match.index ?? 0) + match[0].length)))
    .map((match) => match[1]!.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"))
    .join("\n");
  const unit = { frame: /frame/i.test(names), extension: /(another|other) extension/i.test(names), tab: /token/i.test(names) && /tab/i.test(names) && /(not|isn't|without|never)/i.test(names) };
  const problems: string[] = [];
  if (fromFrame.length === 0) problems.push("no frame of the page answered the run's message (the test page's same-origin frame)");
  if (fromFrame.some((answer: string) => jwt.test(answer))) problems.push(`a frame got a token: ${fromFrame.join(", ").slice(0, 120)}`);
  if (jwt.test(fromExtension)) problems.push("another extension got a token");
  if (!passed) problems.push("worker.test.ts fails");
  if (!unit.tab) problems.push("worker.test.ts has no passing test that a tab Critiqs isn't open in gets no token");
  if (!unit.frame) problems.push("worker.test.ts has no passing test about messages from a frame");
  if (!unit.extension) problems.push("worker.test.ts has no passing test about messages from another extension");
  if (problems.length > 0) throw new Error(`${problems.join("; ")}. Frame: ${JSON.stringify(fromFrame)}; other extension: ${fromExtension}`);
  return `Frame answers ${JSON.stringify(fromFrame)}; another extension: ${fromExtension}; worker.test.ts passes with tests for frames, other extensions and tabs without Critiqs`;
});

await run.case("A8.8", "A burst of window.postMessage calls carrying Critiqs-looking payloads changes nothing on screen or in saved data", async () => {
  const open = await reviewing();
  // Settled first: the project's pins drawn.
  await open.overlay.waitFor("no pins drawn", (seen) => seen.pins.length > 0, 10_000);
  await Bun.sleep(1000);
  const before = await open.overlay.seen();
  const data = await savedState();
  await open.tab.page.evaluate((id: string) => {
    const payloads = [
      { type: "critiqs:toggle" },
      { type: "critiqs:token", force: true },
      { type: "critiqs:session-changed" },
      { type: "critiqs:sign-out" },
      { type: "critiqs:project/choose", projectId: "x" },
      { critiqsFrame: "loaded", origin: `chrome-extension://${id}` },
      { critiqsAllow: "answered: true" },
      { tag: "critiqs:page-layer", v: 1, channel: "critiqs-extension", kind: "event", event: "select", data: {} },
      { tag: "critiqs:page-layer", v: 1, channel: "critiqs", kind: "request", id: 1, method: "setMode", params: { mode: "comment" } },
    ];
    for (let round = 0; round < 40; round++) for (const payload of payloads) window.postMessage(payload, "*");
  }, EXTENSION_ID);
  await Bun.sleep(1500);
  const after = await open.overlay.seen();
  const dataAfter = await savedState();
  await open.tab.page.close();
  if (state(after) !== state(before) || dataAfter !== data) throw new Error(`Before ${state(before)}, after ${state(after)}${dataAfter === data ? "" : "; saved data changed"}.`);
  return `360 messages; unchanged: ${state(after)}; saved data the same`;
});

// ---------------------------------------------------------------------------
// A11. Live data and the worker

let live: Open | null = null;
let liveStarted = 0;
let tokenExpires = 0;
/** A comment by the second reviewer through the API, and how long until Critiqs draws its pin. */
async function remoteComment(overlay: Overlay, body: string): Promise<number> {
  const before = (await overlay.seen()).pins.length;
  const posted = Date.now();
  await postThread(await signInDirectly(where, erin.email, erin.name), acme, `${site("proto")}/`, body);
  await overlay.waitFor(`the second reviewer's comment "${body}" wasn't drawn within 5 s`, (seen) => seen.pins.length > before, 5000);
  return Date.now() - posted;
}

await run.case("A11.1", "With Critiqs open, DevTools stops the worker; a second reviewer's new comment appears as a pin within 5 s, and the worker is still stopped afterwards", async () => {
  // A fresh session, so the overlay's token falls due 15 minutes from now, inside the 17-minute run. After a long
  // run the session's token may be older, and the overlay would renew it during A11.2, before A11.3 watches.
  await seedSession(browser, where, (await signInDirectly(where, DANA.email, DANA.name)).signedIn);
  await Bun.sleep(1500);
  live = await reviewing();
  liveStarted = Date.now();
  tokenExpires = (await storedSession(browser, where))?.expiresAt ?? 0;
  await browser.stopWorker();
  if (await browser.workerRunning()) throw new Error("DevTools couldn't stop the worker.");
  const startsBefore = browser.workerStarts.length;
  const shown = await remoteComment(live.overlay, "Posted while the worker was stopped");
  const running = await browser.workerRunning();
  if (running || browser.workerStarts.length > startsBefore) throw new Error(`The comment showed after ${shown} ms, but the worker ran again.`);
  return `Shown ${shown} ms after the API comment; the worker stayed stopped`;
});

await run.case("A11.2", "After 10 idle minutes (the worker stopped at their start), a new comment appears within 5 s", async () => {
  if (liveMinutes < 10) throw new NotRun("set CRITIQS_LIVE_MINUTES=17 to run the 10- and 17-minute idle runs");
  if (live === null) throw new NotRun("A11.1 didn't open Critiqs");
  await browser.stopWorker();
  await waitUntil("10 idle minutes", () => Date.now() - liveStarted >= 10 * 60_000, 11 * 60_000, 5000);
  const shown = await remoteComment(live.overlay, "Posted after 10 idle minutes");
  return `Shown ${shown} ms after the API comment, ${((Date.now() - liveStarted) / 60_000).toFixed(1)} minutes after Critiqs opened`;
});

await run.case("A11.3", "After 17 minutes, past the 15-minute access token, a new comment appears within 5 s; still signed in; the worker started again only for the overlay's token", async () => {
  if (liveMinutes < 17) throw new NotRun("set CRITIQS_LIVE_MINUTES=17 to run the 17-minute idle run");
  if (live === null) throw new NotRun("A11.1 didn't open Critiqs");
  await browser.stopWorker();
  const stoppedAt = Date.now();
  await waitUntil("17 minutes", () => Date.now() - liveStarted >= liveMinutes * 60_000, (liveMinutes + 1) * 60_000, 5000);
  const shown = await remoteComment(live.overlay, `Posted after ${liveMinutes} minutes`);
  const signedIn = await live.overlay.has({ button: { pattern: "^Signed in as " } });
  const starts = browser.workerStarts.filter((at) => at > stoppedAt);
  const early = starts.filter((at) => at < tokenExpires - 120_000);
  if (!signedIn) throw new Error(`Shown after ${shown} ms, but the toolbar no longer shows the reviewer signed in.`);
  if (starts.length === 0) throw new Error(`Shown after ${shown} ms, but the worker never started again: the overlay didn't renew its token (it expired at ${new Date(tokenExpires).toISOString()}).`);
  if (early.length > 0) throw new Error(`The worker started at ${early.map((at) => new Date(at).toISOString()).join(", ")}, before the overlay's token was due (${new Date(tokenExpires).toISOString()}).`);
  return `Shown ${shown} ms after the API comment at ${liveMinutes} minutes; still signed in; the worker started again at ${starts.map((at) => new Date(at).toISOString().slice(11, 19)).join(", ")}, within 2 minutes before the token expired at ${new Date(tokenExpires).toISOString().slice(11, 19)}`;
});
if (live !== null) await (live as Open).tab.page.close().catch(() => undefined);

// ---------------------------------------------------------------------------
// A12. Injection

await run.case("A12.1", "overlay.js is at most 850 KB minified", async () => {
  const size = await stat(join(extensionDir, "overlay.js")).then((found) => found.size, () => null);
  if (size === null) {
    const pageScript = await stat(join(extensionDir, "page.js")).then((found) => found.size, () => null);
    throw new Missing(`no overlay.js in the build${pageScript === null ? "" : ` (it has page.js, ${pageScript.toLocaleString("en")} bytes)`}`);
  }
  if (size > 850_000) throw new Error(`overlay.js is ${size.toLocaleString("en")} bytes.`);
  return `overlay.js is ${size.toLocaleString("en")} bytes (${Bun.gzipSync(new Uint8Array(await Bun.file(join(extensionDir, "overlay.js")).arrayBuffer())).byteLength.toLocaleString("en")} gzipped)`;
});

await run.case("A12.2", "Click to toolbar on the test page, signed in: median of 5 at most 500 ms with the worker running; at most 1.5 s for the first click after the worker was stopped", async () => {
  const warm: number[] = [];
  for (let trial = 0; trial < 6; trial++) {
    const open = await reviewing();
    if (trial > 0) warm.push(open.clickToToolbarMs!);
    await open.tab.page.close();
  }
  await browser.stopWorker();
  const cold = await reviewing();
  await cold.tab.page.close();
  const median = [...warm].sort((a, b) => a - b)[2]!;
  if (median > 500 || cold.clickToToolbarMs! > 1500) throw new Error(`Warm median ${median} ms (${warm.join(", ")}); first click after the worker stopped ${cold.clickToToolbarMs} ms.`);
  return `Warm ${warm.join(", ")} ms (median ${median}); first click after the worker stopped ${cold.clickToToolbarMs} ms`;
});

const commit = (await Bun.$`git -C ${here} rev-parse --short HEAD`.nothrow().quiet()).stdout.toString().trim();
await run.write([
  `Commit ${commit}; extension ${manifest.version} from ${process.env.CRITIQS_EXTENSION_DIR ? extensionDir : "this checkout (real build)"}; ${browser.browser.version()}; backend ${backend}; ${new Date().toISOString()}.`,
  `The reviewer was signed in by the run. Long idle runs: ${liveMinutes >= 17 ? `${liveMinutes} minutes` : "off (CRITIQS_LIVE_MINUTES unset)"}; real sites: ${process.env.CRITIQS_REAL_SITES === "1" ? "on" : "off"}.`,
]);
await browser.close();
sites.stop();
process.exit(run.counts().fail > 0 ? 1 : 0);
