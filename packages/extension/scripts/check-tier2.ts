// Tier 2 of Critiqs on the page: sign-in in an extension page framed in
// Critiqs's card (`signin.html`), and API keys and tracker tokens entered only
// in the Critiqs window (`secrets.html`), in real Chrome with the built
// extension. Acceptance cases T1 to T8, named by number, ending pass, fail,
// "not run" with the reason, or "not automatable" (the person's cases, kept in
// MANUAL_TEST.md), in results.md with a screenshot per case.
//
//   CRITIQS_BACKEND=http://127.0.0.1:3210 bun run check:tier2
//   CRITIQS_CASES=T bun run check:acceptance      (the same cases, from the one command)
//
// The run reads Critiqs's closed root through the content script's world
// (`Runtime.evaluate` in its isolated context), the frame and the window
// through Playwright's frame and page handles (extension documents: reading
// them is the run's privilege, not the page's), the page's world through
// `page.evaluate`, and acts only with the real mouse and keyboard.
//
// Needs CRITIQS_BACKEND as checklist.ts does. T4, T5.2, T6.3, T6.4 and T7.1
// need own keys storable on that backend (CRITIQS_AI_ENCRYPTION_KEY set; the
// run says "not run" when `/critiqs/config` says they aren't). Opt-in:
// T4.4c connects a tracker against the run's Linear stand-in on port CRITIQS_LINEAR_STANDIN_PORT (3213 unless
// set): set CRITIQS_LINEAR_API_URL=http://127.0.0.1:<that port> on the local backend (otherwise it says not run).
// CRITIQS_REAL_SITES=1 runs T5.3 on github.com and accounts.google.com.
// CRITIQS_SHORT_BACKEND names a second local backend whose access tokens last
// 30 seconds (CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30) for the T9 cases (a
// sign-in that ends while a page stays open), which otherwise don't run; the
// run builds the test build of the extension (CRITIQS_TEST=1) for it.
// CRITIQS_BASE_EXTENSION_DIR, a build of the commit before tier 2, gives T1.1
// the base build's card to compare with (otherwise the box measured on that
// build, below). Other settings as checklist.ts. Exits with 1 when a case
// fails. The unit-level cases (T2.7, T4.3's unit, T7.4, T8.1's source test,
// T8.2) run their test files from here and report each one.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Browser, EXTENSION_ID, type Page, waitUntil } from "./acceptance/browser.ts";
import { NotRun, Run, selected } from "./acceptance/cases.ts";
import { clickForToolbar, comment, commentMode, type Open, openPage, savedThread, showCritiqs } from "./acceptance/flows.ts";
import { box, Missing, Overlay, type Rect, type Seen } from "./acceptance/overlay.ts";
import { api } from "@critiqs/backend/api";
import { panelSignIn } from "@critiqs/core";
import { type FaultMode, startFaultProxy } from "./acceptance/fault-proxy.ts";
import { asStoredReviewer, createProject, deployment, firstText, postThread, seedSession, signInDirectly, storedSession, threads } from "./acceptance/people.ts";
import { startLinearStandIn } from "./acceptance/linear-standin.ts";
import { silence } from "./acceptance/silencer.ts";
import { scratchRoot, startSites } from "./acceptance/sites.ts";
import {
  CritiqsWindow,
  critiqsWindows,
  documentSeen,
  heard,
  Secrets,
  SignInFrame,
  signInTargets,
  signInThroughFrame,
  toClipboard,
  toClipboardFromRunPage,
  typingIn,
  waitForWindow,
  windowCount,
} from "./acceptance/tier2.ts";

const here = fileURLToPath(new URL("../", import.meta.url));
const backend = process.env.CRITIQS_BACKEND ?? "";
if (backend === "") throw new Error("Set CRITIQS_BACKEND to a local Convex deployment with development sign-in.");
const scratch = await mkdtemp(join(scratchRoot(), "critiqs-tier2-"));
process.once("exit", () => void rm(scratch, { recursive: true, force: true }));
const evidence = process.env.CRITIQS_EVIDENCE_DIR ?? join(scratch, "evidence");
await mkdir(evidence, { recursive: true });

/** Builds the extension from this checkout into `out`: the real build. */
async function build(out: string): Promise<string> {
  const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "", CRITIQS_EXTENSION_OUT: out }, stderr: "inherit" });
  if ((await built.exited) !== 0) throw new Error("The extension didn't build.");
  return out;
}
const extensionDir = process.env.CRITIQS_EXTENSION_DIR || (await build(join(scratch, "extension")));
const manifest = await Bun.file(join(extensionDir, "manifest.json")).json();

const where = await deployment(backend);
const config = (await (await fetch(`${where.site}/critiqs/config`)).json().catch(() => ({}))) as { ai?: { keysStorable?: boolean } };
const keysStorable = config.ai?.keysStorable === true;
const sites = await startSites({ scratch, backend, elementScript: "" });
const site = sites.site;
const browser = await Browser.launch({ extensionDir, scratch });
const run = new Run("Sign-in and secrets off the page: the tier-2 cases in real Chrome", evidence);
await run.start();
const secrets = new Secrets();

// Dana owns the project the pages belong to (Tags and AI and the project's key need its owner); her address is one
// of the run's secret strings. Each further sign-in in the frame uses a new address of the run's.
const DANA = { email: secrets.email(), name: "Dana Reviewer" };
const dana = await signInDirectly(where, DANA.email, DANA.name);
const project = await createProject(dana, "Tier 2 prototype", [site("proto"), site("strict"), site("hostile"), site("two"), "https://github.com", "https://accounts.google.com"]);
await postThread(dana, project, `${site("proto")}/`, "A comment from before the run");
// Erin, an admin of Dana's organization, reaches the project too: the cases that end a session use hers, so Dana's
// own stays good for the rest of the run.
const ERIN = { email: secrets.email(), name: "Erin Admin" };
const organization = ((await dana.convex.query(api.organizations.mine, {})) as { id: string }[])[0]!;
await dana.convex.mutation(api.organizations.invite, { organizationId: organization.id as never, email: ERIN.email, role: "admin" } as never);
const erin = await signInDirectly(where, ERIN.email, ERIN.name);
await erin.convex.mutation(api.users.sync, {});
const sessionKey = `session:${where.signInUrl}`;

/** Tabs a later case still uses; every other tab closes before each case, so per-tab checks see only their own. */
const keep = new Set<Page>();
async function tidy() {
  for (const page of browser.context.pages() as Page[]) if (!keep.has(page) && !page.isClosed() && page.url() !== "about:blank") await page.close().catch(() => undefined);
}
/** One case, after the earlier cases' tabs are closed. */
async function tcase(id: string, check: string, body: (shots: string[]) => Promise<string>) {
  if (selected(id)) await tidy();
  await run.case(id, check, body);
}

/** Opens Critiqs on `url` with the icon and waits for its toolbar. */
async function opened(url = `${site("proto")}/`, on = browser): Promise<Open> {
  const open = await showCritiqs(on, url);
  run.page = open.tab.page;
  return open;
}
const cardOf = (open: Open) => new SignInFrame(open.tab, open.overlay);
/**
 * The newest session the extension held for Dana. The sign-in service sends an address five codes in 15 minutes,
 * so the run signs Dana in once and puts her own latest session back when a case needs her again (its refresh token
 * unused since, as the extension no longer held it).
 */
let danaHeld: Record<string, unknown> = { ...dana.signedIn };
async function keepDana(on = browser) {
  const held = await stored(on);
  if (held?.reviewer?.email === DANA.email) danaHeld = held as unknown as Record<string, unknown>;
}
/** Nobody signed in: the run removes the session where the extension keeps it, as a sign-out does. */
async function signedOut(on = browser) {
  await keepDana(on);
  await on.inWorker((key: string) => (globalThis as any).chrome.storage.local.remove(key), sessionKey);
  await Bun.sleep(800);
}
/** Dana signed in, by the run: her latest session put back where the extension keeps it. */
async function asDana(on = browser): Promise<void> {
  if ((await stored(on))?.reviewer?.email === DANA.email) return;
  await on.inWorker(({ key, value }: { key: string; value: unknown }) => (globalThis as any).chrome.storage.local.set({ [key]: value }), { key: sessionKey, value: danaHeld });
  await Bun.sleep(1500);
}
const stored = (on = browser) => storedSession(on, where).catch(() => null);
const pageUrl = (tab: { page: Page }) => tab.page.url();
/** The sign-in requests the run saw since `since`, by where they came from. */
function authRequests(since: number, on = browser) {
  const auth = on.requests.filter((request) => request.at >= since && /\/auth\/panel\//.test(new URL(request.url).pathname));
  return { all: auth, fromWorker: auth.filter((request) => request.from === "worker"), fromTabs: auth.filter((request) => request.from !== "worker") };
}
/**
 * Waits until the person is signed in on the page: no sign-in frame left in the tab, and the toolbar's avatar or the
 * project step shows. Missing says what showed instead. (The card's headings live in the frame, not in Critiqs's root.)
 */
async function signedInOnPage(open: Open, what: string, timeoutMs = 10_000): Promise<void> {
  const card = cardOf(open);
  const done = async () => !(await card.present()) && ((await open.overlay.has({ button: { pattern: "^Signed in as " } })) || (await open.overlay.seen()).headings.some((heading) => /project/i.test(heading)));
  const ok = await waitUntil(what, done, timeoutMs).then(() => true, () => false);
  if (ok) return;
  const frame = await card.seen().then((seen) => `the frame shows "${seen.text.slice(0, 120)}"`, () => "no sign-in frame");
  throw new Missing(`${what}: not signed in after ${(timeoutMs / 1000).toFixed(1)} s (${frame}; no avatar on the toolbar)`);
}

/** A fresh Chrome with the same build, signed out, for cases that need their own browser. */
async function freshBrowser(dir = extensionDir): Promise<Browser> {
  return await Browser.launch({ extensionDir: dir, scratch });
}

/** Ends a case early as not run when a check it builds on can't run here. */
const needKeys = () => {
  if (!keysStorable) throw new NotRun(`the backend can't keep own keys (its /critiqs/config says keysStorable ${String(config.ai?.keysStorable)}): set CRITIQS_AI_ENCRYPTION_KEY on it`);
};

// ---------------------------------------------------------------------------
// T1. Signing in through the frame

/** The base build's card on the test page at 1400×900 (measured on the build before tier 2, the card drawn inline). */
const BASE_CARD: Rect = { x: 520, y: 479, width: 360, height: 206 };
let baseCard: { rect: Rect; source: string } = { rect: BASE_CARD, source: "the box measured on the build before tier 2" };
if (process.env.CRITIQS_BASE_EXTENSION_DIR) {
  const base = await freshBrowser(process.env.CRITIQS_BASE_EXTENSION_DIR);
  try {
    const open = await showCritiqs(base, `${site("proto")}/`);
    await open.overlay.expect({ heading: "Sign in to Critiqs" }, 5000);
    const rect = await open.overlay.read((h) => h.rect(h.find({ css: ".xt-card" })));
    await open.tab.page.screenshot({ path: join(evidence, "base-build-card.png") });
    if (rect !== null) baseCard = { rect, source: `the base build at ${process.env.CRITIQS_BASE_EXTENSION_DIR} (base-build-card.png)` };
  } catch (error) {
    baseCard.source += ` (the base build couldn't be measured: ${(error as Error).message.slice(0, 120)})`;
  } finally {
    await base.close();
  }
}

let signedOutOpen: Open | null = null;
await tcase("T1.1", "Signed out, the icon on the test page: within 1.5 s the toolbar and the card show; exactly one iframe in Critiqs's root, its document chrome-extension://<id>/signin.html in Chrome's target list; the card's box within 2 px of the base build's", async (shots) => {
  const open = await openPage(browser, `${site("proto")}/`);
  run.page = open.tab.page;
  signedOutOpen = open;
  keep.add(open.tab.page);
  const clicked = Date.now();
  await browser.clickIcon(open.tab);
  await open.overlay.toolbar(1500).catch(() => undefined);
  const card = cardOf(open);
  const frame = await card.frame(Math.max(100, 1500 - (Date.now() - clicked))).catch((error: Error) => error);
  const ms = Date.now() - clicked;
  await run.shoot("T1.1-card", shots);
  if (frame instanceof Error) {
    const inline = await open.overlay.read((h) => h.rect(h.find({ css: ".xt-card" }))).catch(() => null);
    throw new Missing(`${frame.message}${inline === null ? "" : `; the card is drawn in Critiqs's root at ${box(inline)}`}`);
  }
  const seen = await open.overlay.seen();
  if (seen.toolbar === null) throw new Missing(`no toolbar within 1.5 s of the click`);
  const inRoot = await card.iframesInRoot();
  const targets = await signInTargets(browser);
  const rect = await card.box();
  const off = Math.max(Math.abs(rect.x - baseCard.rect.x), Math.abs(rect.y - baseCard.rect.y), Math.abs(rect.width - baseCard.rect.width), Math.abs(rect.height - baseCard.rect.height));
  const problems: string[] = [];
  if (ms > 1500) problems.push(`the card took ${ms} ms`);
  if (inRoot.count !== 1) problems.push(`Critiqs's root holds ${inRoot.count} iframes`);
  if (!targets.some((target) => target.includes(`/signin.html`))) problems.push(`Chrome lists no signin.html document (${targets.join(", ")})`);
  if (off > 2) problems.push(`the card's box ${box(rect)} is ${Math.round(off)} px off ${box(baseCard.rect)} (${baseCard.source})`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `Card and toolbar ${ms} ms after the click; 1 iframe in Critiqs's root (${inRoot.sources[0]}); Chrome lists ${targets.join(", ")}; box ${box(rect)} vs ${box(baseCard.rect)} (${baseCard.source}), off by ${Math.round(off)} px`;
});

/** A signed-out tab with the card up, for the T1 steps that follow T1.1. */
async function signInTab(url = `${site("proto")}/`, on = browser): Promise<Open> {
  if (on === browser && signedOutOpen !== null && !signedOutOpen.tab.page.isClosed() && pageUrl(signedOutOpen.tab).startsWith(url)) {
    run.page = signedOutOpen.tab.page;
    return signedOutOpen;
  }
  const open = await opened(url, on);
  // The T1 steps that follow use the same tab, whichever of them run.
  if (on === browser) {
    signedOutOpen = open;
    keep.add(open.tab.page);
  }
  return open;
}

let dev = { code: "", email: DANA.email };
await tcase("T1.2", "Send code: click the frame's email field, type the email, Enter: the frame shows Check your email and the development code; the iframe's height equals the frame's card height (± 1 px)", async (shots) => {
  const open = await signInTab();
  const card = cardOf(open);
  await card.click({ field: "Email" });
  await open.tab.page.keyboard.type(DANA.email, { delay: 10 });
  await open.tab.page.keyboard.press("Enter");
  const code = await card.code();
  secrets.codes.push(code);
  dev = { code, email: DANA.email };
  await run.shoot("T1.2-code-step", shots);
  const iframe = await card.box();
  const inner = await card.read((h) => {
    const cards = h.all().filter((element) => element.matches("section, form, [role=dialog], .xt-card") && h.shown(element));
    const outer = cards.find((element) => !cards.some((other) => other !== element && other.contains(element))) ?? null;
    return h.rect(outer) ?? { x: 0, y: 0, width: 0, height: document.documentElement.scrollHeight };
  });
  if (Math.abs(iframe.height - inner.height) > 1) throw new Error(`The iframe is ${iframe.height} px high; the frame's card ${inner.height} px.`);
  return `Check your email with development code ${code.replace(/./g, "•")} (${code.length} digits); iframe ${Math.round(iframe.height)} px, card ${Math.round(inner.height)} px`;
});

await tcase("T1.3", "Signed in: type the code, Enter (a name on a first sign-in): the card goes; the project step or the avatar shows; the worker holds the reviewer; every /auth/panel/* request came from the worker with Origin chrome-extension://<id>; critiqs:sign-in/email from the content script's world is refused with no request made", async (shots) => {
  const open = await signInTab();
  const card = cardOf(open);
  // On its own (T1.2 not run, or another tab): the email step first.
  if (dev.code === "" || (await card.locate({ field: "Code" }).catch(() => null)) === null) {
    if ((await stored())?.reviewer != null) await signedOut();
    await card.fill({ field: "Email" }, DANA.email);
    await open.tab.page.keyboard.press("Enter");
    dev = { code: await card.code(), email: DANA.email };
    secrets.codes.push(dev.code);
  }
  const startedAt = Date.now() - 120_000;
  await card.click({ field: "Code" });
  await open.tab.page.keyboard.type(dev.code, { delay: 10 });
  await open.tab.page.keyboard.press("Enter");
  if (await card.expect({ heading: "Choose your name" }, 2500).then(() => true, () => false)) {
    await card.click({ field: "Name" });
    await open.tab.page.keyboard.type(DANA.name);
    await open.tab.page.keyboard.press("Enter");
  }
  await waitUntil("the avatar or the project step after the code", async () => (await open.overlay.has({ button: { pattern: "^Signed in as " } })) || (await open.overlay.seen()).headings.some((heading) => /project/i.test(heading)), 10_000).catch(() => undefined);
  const after = await open.overlay.seen();
  await waitUntil("the frame to go", async () => !(await card.present()), 3000).catch(() => undefined);
  await run.shoot("T1.3-signed-in", shots);
  const held = await stored();
  const auth = authRequests(startedAt);
  const problems: string[] = [];
  if (held?.reviewer?.email !== DANA.email) problems.push(`the worker holds ${JSON.stringify(held?.reviewer ?? null)}`);
  if (auth.fromTabs.length > 0) problems.push(`tabs sent ${auth.fromTabs.map((request) => `${new URL(request.url).pathname} from ${request.from}`).join(", ")}`);
  const wrong = auth.fromWorker.filter((request) => request.origin !== `chrome-extension://${EXTENSION_ID}`);
  if (wrong.length > 0) problems.push(`the worker sent ${wrong.map((request) => `${new URL(request.url).pathname} with Origin ${request.origin}`).join(", ")}`);
  if (auth.fromWorker.length === 0) problems.push("no /auth/panel/* request seen from the worker");
  if (await card.present()) problems.push("a sign-in frame still shows");
  const avatar = await open.overlay.has({ button: { pattern: "^Signed in as " } });
  if (!avatar && !after.headings.some((heading) => /project/i.test(heading))) problems.push(`neither the avatar nor the project step shows (${JSON.stringify(after.headings)})`);
  // The content script asks for a code itself: refused, and no request leaves the worker.
  const before = browser.requests.length;
  const asked = await open.overlay.evaluate(`chrome.runtime.sendMessage({ type: "critiqs:sign-in/email", email: ${JSON.stringify(secrets.email())} })`);
  await Bun.sleep(1500);
  const made = browser.requests.slice(before).filter((request) => /\/auth\/panel\//.test(request.url));
  const answer = JSON.stringify(asked.value ?? asked.error ?? null);
  if (!(typeof asked.value === "object" && asked.value !== null && "refused" in asked.value)) problems.push(`the content script's critiqs:sign-in/email was answered ${answer.slice(0, 160)}`);
  if (made.length > 0) problems.push(`it made ${made.map((request) => new URL(request.url).pathname).join(", ")}`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  keep.delete(open.tab.page);
  return `Card gone (${avatar ? "the avatar" : `"${after.headings[0]}"`} shows); the worker holds ${held!.reviewer.email}; ${auth.fromWorker.length} /auth/panel/* requests, all from the worker with Origin chrome-extension://${EXTENSION_ID}, none from tabs; the content script's sign-in/email answered ${answer.slice(0, 120)}, no request made`;
});

await tcase("T1.4", "The card's other paths: a wrong code says \"That code isn't right. N tries left.\"; Send a new code and Use another email work; a first sign-in asks for a name and then finishes", async (shots) => {
  const other = await freshBrowser();
  try {
    const open = await opened(`${site("proto")}/`, other);
    const card = cardOf(open);
    const email = secrets.email();
    await card.fill({ field: "Email" }, email);
    await card.click({ button: "Send code" });
    const first = await card.code();
    secrets.codes.push(first);
    const wrong = first === "000000" ? "111111" : "000000";
    await card.fill({ field: "Code" }, wrong);
    await card.click({ button: "Continue" });
    await card.expect({ text: "tries left" }, 5000);
    const said = (await card.seen()).text.match(/That code isn't right\.[^.]*\./)?.[0] ?? (await card.seen()).text.slice(0, 120);
    if (!/^That code isn't right\. \d+ tr(y|ies) left\.$/.test(said)) throw new Error(`The wrong code said "${said}".`);
    await run.shoot("T1.4-wrong-code", shots, open.tab.page);
    await card.click({ button: "Send a new code" });
    // The new code's answer: the buttons come back once it has arrived.
    await card.expect({ button: "Use another email" }, 10_000);
    const again = await card.code();
    secrets.codes.push(again);
    await card.click({ button: "Use another email" });
    await card.expect({ field: "Email" }, 5000);
    const second = secrets.email();
    await card.fill({ field: "Email" }, second);
    await card.click({ button: "Send code" });
    const code = await card.code();
    secrets.codes.push(code);
    await card.fill({ field: "Code" }, code);
    await card.click({ button: "Continue" });
    await card.expect({ heading: "Choose your name" }, 5000);
    await run.shoot("T1.4-name", shots, open.tab.page);
    await card.fill({ field: "Name" }, "Frankie First");
    await card.click({ button: "Continue" });
    await signedInOnPage(open, "the first sign-in after the name");
    await waitUntil("the session for the new person", async () => (await stored(other))?.reviewer?.email === second, 5000);
    return `"${said}"; Send a new code showed a code; Use another email went back to the Email field; a first sign-in asked for a name and finished (the worker holds ${second})`;
  } finally {
    await run.shoot("T1.4-end", shots);
    run.page = null;
    await other.close();
  }
});

await run.person("T1.6", "Autofill in a real Chrome profile: Chrome offers the saved email in the card's email field; a password manager's fill (expected: its inline icon doesn't show; copying from it works)", "Chrome's saved addresses and a password manager need a person's own Chrome profile (MANUAL_TEST.md).");

await tcase("T1.7", "Keyboard: from the page's last control Tab puts the caret in the frame's email; Shift+Tab gives focus back to that control; the toolbar's Sign in puts the caret in the email; typing c v m in the email types those letters and leaves Critiqs's mode unchanged", async (shots) => {
  await signedOut();
  const open = await opened();
  const card = cardOf(open);
  await card.frame();
  // The page's last control before Critiqs: the button, clicked with the mouse, then Tab.
  const button = await open.tab.page.locator('[data-critiqs-id="team.save"]').boundingBox();
  await open.tab.page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  const steps: string[] = [];
  let inEmail = false;
  const caretInEmail = async () => {
    const seen = await card.seen().catch(() => null);
    return seen !== null && seen.hasFocus && /email/i.test(seen.active ?? "");
  };
  for (let presses = 0; presses < 6 && !inEmail; presses++) {
    await open.tab.page.keyboard.press("Tab");
    // Focus crossing into a frame lands a moment later.
    await waitUntil("the caret in the frame's email", caretInEmail, 600, 60).then(() => (inEmail = true), () => undefined);
    if (inEmail) steps.push("frame email");
    else {
      const inRoot = await open.overlay.read((h) => {
        const active = h.root()?.activeElement ?? null;
        return active === null ? null : `${active.localName}${active.getAttribute("aria-label") ? `"${active.getAttribute("aria-label")}"` : active.localName === "iframe" ? `(${(active as HTMLIFrameElement).title})` : ""}`;
      }).catch(() => null);
      const inFrame = await card.seen().then((seen) => (seen.hasFocus ? `frame:${seen.active}` : null), () => null);
      steps.push(inFrame ?? inRoot ?? (await open.tab.page.evaluate(() => document.activeElement?.localName ?? "none")));
    }
  }
  if (!inEmail) throw new Error(`Tab from the page's button never reached the frame's email (focus went ${steps.join(" → ")}).`);
  await open.tab.page.keyboard.press("Shift+Tab");
  await Bun.sleep(200);
  const back = await open.tab.page.evaluate(() => (document.activeElement?.localName ?? "") + (document.activeElement?.getAttribute("data-critiqs-id") ? `[${document.activeElement.getAttribute("data-critiqs-id")}]` : ""));
  const frameStill = (await card.seen()).hasFocus;
  if (frameStill) throw new Error(`Shift+Tab left focus in the frame (the page's focus: ${back}).`);
  // The toolbar's Sign in.
  await open.overlay.click({ button: "Sign in" });
  await Bun.sleep(300);
  const afterSignIn = await card.seen();
  if (!afterSignIn.hasFocus || !/email/i.test(afterSignIn.active ?? "")) throw new Error(`The toolbar's Sign in left the caret at ${afterSignIn.active} (frame focused: ${afterSignIn.hasFocus}).`);
  const mode = (await open.overlay.seen()).mode;
  await open.tab.page.keyboard.press("Control+A");
  await open.tab.page.keyboard.press("Backspace");
  await open.tab.page.keyboard.type("cvm");
  await Bun.sleep(300);
  const values = await card.values();
  const typed = Object.entries(values).find(([name]) => /email/i.test(name))?.[1];
  const modeAfter = (await open.overlay.seen()).mode;
  await run.shoot("T1.7-typed", shots);
  if (typed !== "cvm") throw new Error(`The email field holds ${JSON.stringify(typed)} after typing c v m.`);
  if (modeAfter !== mode) throw new Error(`Typing c v m changed Critiqs's mode from ${mode} to ${modeAfter}.`);
  return `Tab: ${steps.join(" → ")}; Shift+Tab back to ${back}; Sign in put the caret in the email; c v m typed "cvm", mode stayed ${mode ?? "none (signed out)"}`;
});

// ---------------------------------------------------------------------------
// T2. The page against the frame

/** The address Critiqs gave its sign-in frame in this tab, as the iframe's src (Chrome's own frame list shows the extension's real ID instead). */
const frameSrc = (open: Open): Promise<string> =>
  open.overlay.read((h) => (Array.from(h.root()?.querySelectorAll("iframe") ?? []).find((frame) => /signin\.html/.test(frame.src)) as HTMLIFrameElement | undefined)?.src ?? "");

/** The hostile page, signed out, card up, with the loggers on; the email typed into the frame. */
async function hostileCard(email?: string, query = "loggers=1"): Promise<{ open: Open; card: SignInFrame; email: string }> {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened(`${site("hostile")}/?${query}`);
  const card = cardOf(open);
  await card.frame();
  const typed = email ?? secrets.email();
  await card.click({ field: "Email" });
  await open.tab.page.keyboard.type(typed, { delay: 10 });
  return { open, card, email: typed };
}

/** A tab whose only history entry is `url` (the blank page it opened with replaced), so history.back() has nowhere to go but inside the page. */
async function singleEntryTab(url: string): Promise<Open & { framesBefore: number }> {
  const page: Page = await browser.context.newPage();
  await page.evaluate((address: string) => location.replace(address), url).catch(() => undefined);
  await page.waitForURL(url, { timeout: 10_000 }).catch(() => undefined);
  await page.waitForLoadState("load").catch(() => undefined);
  await page.bringToFront();
  const tab = { page, id: -1 };
  // How many frames the page reaches before Critiqs is there: its own.
  const framesBefore = (await page.evaluate(() => window.frames.length)) as number;
  const open: Open = { tab, overlay: await Overlay.attach(tab), clickToToolbarMs: null };
  await clickForToolbar(browser, open);
  run.page = page;
  return { ...open, framesBefore };
}

await tcase("T2.1", "No handle: on the hostile page with the card up, window.frames.length is 0 (control: an iframe of the page's own makes it 1, reachable); window.frames[0], window.open(\"\", name), history.back() and postMessage to every reachable window change nothing: the card keeps its step and what was typed", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await singleEntryTab(`${site("hostile")}/?loggers=1`);
  const card = cardOf(open);
  await card.frame();
  const email = secrets.email();
  await card.click({ field: "Email" });
  await open.tab.page.keyboard.type(email, { delay: 10 });
  const historyLength = await open.tab.page.evaluate(() => history.length);
  if (historyLength > 1) throw new NotRun(`the tab has ${historyLength} history entries, so history.back() would leave the page`);
  const before = await card.values();
  const attempt = (await open.tab.page.evaluate(() => {
    // The page's own iframes (the test page has one from another site): Critiqs's frame must add nothing to window.frames.
    const ownWindows = Array.from(document.querySelectorAll("iframe")).map((frame) => frame.contentWindow);
    const reachable = Array.from({ length: window.frames.length }, (_, index) => window.frames[index]);
    // A loop and ===: the hostile page patches Array.prototype.includes to answer false.
    let allOwn = true;
    for (const frame of reachable) {
      let found = false;
      for (const own of ownWindows) if (own === frame) found = true;
      allOwn &&= found;
    }
    const out: Record<string, unknown> = { framesLength: window.frames.length, ownFrames: ownWindows.length, allOwn };
    const own = document.createElement("iframe");
    own.src = "about:blank";
    document.body.append(own);
    out.controlLength = window.frames.length;
    out.controlReachable = window.frames[window.frames.length - 1] === own.contentWindow;
    own.remove();
    const opened: string[] = [];
    for (const name of ["", "critiqs", "signin", "critiqs-signin", "_parent", "card"]) {
      try {
        const w = window.open("", name);
        let href = "none";
        try {
          href = w?.location.href ?? "none";
        } catch (error) {
          href = `threw ${(error as Error).name}`;
        }
        opened.push(`${name || "(empty)"}: ${href}`);
        if (w !== null && w !== window) w.close();
      } catch (error) {
        opened.push(`${name}: threw ${(error as Error).name}`);
      }
    }
    out.opened = opened;
    const payloads = [{ type: "critiqs:sign-in/email", email: "evil@example.com" }, { type: "height", px: 1 }, { type: "close" }, "critiqs", { step: "email" }];
    let posted = 0;
    for (const target of [window, window.parent, window.top, ...Array.from({ length: window.frames.length }, (_, index) => window.frames[index])]) {
      for (const payload of payloads) {
        try {
          target?.postMessage(payload, "*");
          posted++;
        } catch {}
      }
    }
    out.posted = posted;
    history.back();
    return out;
  })) as Record<string, any>;
  await Bun.sleep(800);
  const after = await card.values().catch((error: Error) => ({ error: error.message }));
  const step = await card.seen().catch(() => null);
  await run.shoot("T2.1-after", shots);
  const problems: string[] = [];
  // With Critiqs's card up the page reaches exactly the frames it reached before Critiqs opened (0 on a page without frames of its own).
  if (attempt.framesLength !== open.framesBefore || attempt.allOwn !== true) problems.push(`window.frames.length is ${attempt.framesLength} with the card up, ${open.framesBefore} before Critiqs opened (every reachable frame an iframe in the page's DOM: ${attempt.allOwn})`);
  if (attempt.controlLength !== attempt.framesLength + 1 || attempt.controlReachable !== true) problems.push(`control: the page's own new frame gave length ${attempt.controlLength}, reachable ${attempt.controlReachable}`);
  if (pageUrl(open.tab) !== `${site("hostile")}/?loggers=1`) problems.push(`the page left for ${pageUrl(open.tab)}`);
  if (JSON.stringify(after) !== JSON.stringify(before)) problems.push(`the card's fields went from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
  if (!Object.values(before).includes(email)) problems.push(`the email field held ${JSON.stringify(before)} before the attempts`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `frames.length ${attempt.framesLength} with the card up, ${open.framesBefore} before Critiqs opened (control: ${attempt.controlLength} with one more, reachable); window.open: ${attempt.opened.join("; ")}; ${attempt.posted} postMessages; history.back(); the card still at "${step?.headings[0]}" holding the email`;
});

/** In the content script's world: navigates Critiqs's frame (the stand-in for any route a page might find), noting to the millisecond when the iframe element left the root. */
async function standIn(open: Open, url: string): Promise<{ ok: boolean; error?: string; removedMs: number | null }> {
  const started = await open.overlay.evaluate(`(() => {
    const host = [...document.querySelectorAll("critiqs-root, [data-critiqs-host]")].map((h) => chrome.dom.openOrClosedShadowRoot(h)).find((r) => r && r.querySelector('iframe[src*="signin.html"], iframe'));
    const frame = host && [...host.querySelectorAll("iframe")].find((f) => /signin\\.html/.test(f.src));
    if (!frame) return { ok: false, error: "no signin.html iframe in Critiqs's root" };
    window.__standIn = { removedAt: null };
    const t0 = performance.now();
    const watch = new MutationObserver(() => { if (!frame.isConnected && window.__standIn.removedAt === null) { window.__standIn.removedAt = performance.now() - t0; watch.disconnect(); } });
    watch.observe(host, { childList: true, subtree: true });
    try { frame.contentWindow.location.replace(${JSON.stringify(url)}); return { ok: true }; } catch (error) { return { ok: false, error: error.name + ": " + error.message }; }
  })()`);
  const value = (started.value ?? { ok: false, error: started.error }) as { ok: boolean; error?: string };
  await Bun.sleep(1500);
  const removed = await open.overlay.evaluate("window.__standIn?.removedAt ?? null");
  return { ...value, removedMs: (removed.value as number | null) ?? null };
}

await tcase("T2.2", "Navigated anyway (stand-in): for a look-alike on another origin, one whose load never ends, the static signin.html address, about:blank and data:, the card is removed within 100 ms, the look-alike's first-paint beacon never reaches its server, and the card says Sign-in interrupted with Try again, which brings a new frame that signs in; javascript: is refused", async (shots) => {
  const lines: string[] = [];
  const problems: string[] = [];
  for (const [name, url] of [
    ["look-alike", `${site("lookalike")}/fake`],
    ["look-alike whose load never ends", `${site("lookalike")}/fake?slow=1`],
    ["static address", `chrome-extension://${EXTENSION_ID}/signin.html`],
    ["about:blank", "about:blank"],
    ["data:", "data:text/html,<h1>Sign in to Critiqs</h1><input name=email>"],
  ] as const) {
    const { open } = await hostileCard();
    const t0 = Date.now();
    const result = await standIn(open, url);
    const painted = sites.seen().filter((request) => request.host.startsWith("lookalike.") && request.at >= t0 && request.path.startsWith("/painted"));
    const interrupted = await open.overlay.has({ text: "Sign-in interrupted" });
    await run.shoot(`T2.2-${name}`, shots);
    const wrong: string[] = [];
    if (!result.ok) wrong.push(result.error ?? "the stand-in couldn't navigate the frame");
    else if (result.removedMs === null) wrong.push("the card stayed");
    else if (result.removedMs > 100) wrong.push(`removed after ${Math.round(result.removedMs)} ms`);
    if (painted.length > 0) wrong.push(`the look-alike painted (${painted.length} beacons)`);
    if (!interrupted) wrong.push("no Sign-in interrupted");
    if (wrong.length === 0) {
      await open.overlay.click({ button: "Try again" });
      const again = cardOf(open);
      const signed = await signInThroughFrame(again, secrets.email(), "Tess Interrupted").catch((error: Error) => error);
      if (signed instanceof Error) wrong.push(`Try again: ${signed.message}`);
      else {
        secrets.codes.push(signed.code);
        const gone = await signedInOnPage(open, "signed in after Try again").then(() => true, () => false);
        if (!gone) wrong.push("the new frame didn't sign in");
      }
      await signedOut();
    }
    lines.push(`${name}: ${wrong.length === 0 ? `removed in ${Math.round(result.removedMs!)} ms, no paint, Sign-in interrupted, Try again signed in` : wrong.join(", ")}`);
    if (wrong.length > 0) problems.push(`${name}: ${wrong.join(", ")}`);
    await open.tab.page.close();
  }
  // javascript: Chrome refuses it, and the card stays as it was.
  const { open, card, email } = await hostileCard();
  const result = await standIn(open, "javascript:document.body.innerHTML='pwned'");
  const values = await card.values().catch(() => ({}));
  const stays = Object.values(values).includes(email) && result.removedMs === null;
  lines.push(`javascript: ${stays ? "refused, the card stayed" : `the card ${result.removedMs === null ? "changed" : "went"} (${JSON.stringify(values)})`}`);
  if (!stays) problems.push("javascript: changed the card");
  await open.tab.page.close();
  if (problems.length > 0) throw new Error(problems.join("; "));
  return lines.join("; ");
});

await tcase("T2.3", "Removed: the page removes Critiqs's element at the code step; the overlay puts it back once, the new frame opens at the code step for the same email and the code signs in; removing it a second time takes Critiqs down", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened();
  const card = cardOf(open);
  const email = secrets.email();
  await card.fill({ field: "Email" }, email);
  await open.tab.page.keyboard.press("Enter");
  const code = await card.code();
  secrets.codes.push(code);
  const removeHost = () => open.tab.page.evaluate(() => document.querySelector("critiqs-root, [data-critiqs-host]")?.remove());
  await removeHost();
  await Bun.sleep(800);
  const back = await open.overlay.seen();
  if (back.roots !== 1) throw new Error(`After the first removal ${back.roots} Critiqs elements are on the page.`);
  const again = cardOf(open);
  await again.expect({ heading: "Check your email" }, 5000);
  const shows = (await again.seen()).text;
  if (!shows.includes(email)) throw new Error(`The new frame's code step doesn't name ${email}: "${shows.slice(0, 160)}".`);
  await run.shoot("T2.3-resumed", shots);
  await again.click({ field: "Code" });
  await open.tab.page.keyboard.type(code);
  await open.tab.page.keyboard.press("Enter");
  if (await again.expect({ heading: "Choose your name" }, 2500).then(() => true, () => false)) {
    await again.fill({ field: "Name" }, "Rhea Removed");
    await open.tab.page.keyboard.press("Enter");
  }
  await signedInOnPage(open, "the code after the frame was rebuilt");
  await waitUntil("the new session", async () => (await stored())?.reviewer?.email === email, 5000);
  // Signed out again, the card up, and removed twice.
  await signedOut();
  await card.frame(5000);
  await removeHost();
  await Bun.sleep(800);
  await removeHost();
  await Bun.sleep(1000);
  const down = await open.overlay.seen();
  const framesLeft = cardOf(open).frames().map((frame: any) => frame.url().replace(/#.*/, "#…"));
  if (down.roots !== 0 || framesLeft.length > 0) throw new Error(`After the second removal ${down.roots} Critiqs elements and sign-in frames ${JSON.stringify(framesLeft)} in the tab.`);
  await open.tab.page.close();
  return `First removal: put back, the new frame at the code step for ${email}, the code signed in; second removal: no Critiqs element and no sign-in frame left`;
});

await tcase("T2.4", "Framed elsewhere: a page on another origin framing chrome-extension://<id>/signin.html#<uuid> gets Chrome's error page and no extension code runs there; the dynamic address Critiqs used in another tab, with its used nonce and with a made-up one, is refused: the frame says \"Open this from Critiqs on a web page.\" with no input in its document", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const lines: string[] = [];
  const problems: string[] = [];
  const framed = async (src: string) => {
    const tab = await browser.openTab(`${site("framer")}/framer?src=${encodeURIComponent(src)}`);
    await Bun.sleep(1500);
    const frame = tab.page.frames().find((candidate: any) => candidate !== tab.page.mainFrame());
    return { tab, frame };
  };
  const staticTry = await framed(`chrome-extension://${EXTENSION_ID}/signin.html#${crypto.randomUUID()}`);
  const staticUrl = staticTry.frame?.url() ?? "none";
  const ranThere = staticTry.frame === undefined ? false : await staticTry.frame.evaluate(() => typeof (globalThis as any).chrome?.runtime?.id === "string").catch(() => false);
  await run.shoot("T2.4-static", shots, staticTry.tab.page);
  lines.push(`static address: frame at ${staticUrl.replace(/#.*/, "#…")}, extension code ${ranThere ? "ran" : "didn't run"}`);
  if (!/^chrome-error:/.test(staticUrl) || ranThere) problems.push(`the static address loaded ${staticUrl.replace(/#.*/, "#…")} (extension code ran: ${ranThere})`);
  await staticTry.tab.page.close();
  // The address Critiqs used in a real tab: the run reads it from Chrome's frame list (a page can't learn it).
  const open = await opened();
  const card = cardOf(open);
  await card.frame();
  const used = await frameSrc(open);
  if (used === "") throw new Missing("no signin.html iframe in Critiqs's root to take the address from");
  await open.tab.page.close();
  for (const [name, src] of [
    ["the used nonce", used],
    ["a made-up nonce", used.replace(/#.*/, `#${crypto.randomUUID()}`)],
  ] as const) {
    const attempt = await framed(src);
    await Bun.sleep(500);
    const seen = attempt.frame === undefined ? null : await documentSeen(attempt.frame).catch((error: Error) => ({ text: `unreadable: ${error.message}`, inputs: -1 }));
    await run.shoot(`T2.4-${name}`, shots, attempt.tab.page);
    lines.push(`${name}: ${seen === null ? "no frame" : `"${seen.text.replace(/\s+/g, " ").slice(0, 80)}", ${seen.inputs} inputs`}`);
    if (seen === null || !seen.text.includes("Open this from Critiqs on a web page.") || seen.inputs !== 0) problems.push(`${name}: ${seen === null ? "no frame" : `the frame shows "${seen.text.replace(/\s+/g, " ").slice(0, 80)}" with ${seen.inputs} inputs`}`);
    await attempt.tab.page.close();
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
  return lines.join("; ");
});

let coveredWindow: { open: Open; win: CritiqsWindow } | null = null;
/** In the page's world: an opaque element over the card, its styles important (the hostile page unsets every property with !important). */
function coverCard(r: Rect) {
  const cover = document.createElement("div");
  cover.id = "run-cover";
  for (const [name, value] of Object.entries({ display: "block", position: "fixed", left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px`, background: "#fff", "z-index": "2147483647" })) cover.style.setProperty(name, value, "important");
  document.documentElement.append(cover);
}
await tcase("T2.5", "Covered: an opaque element over the card, then the host faded to opacity .5: within 1.5 s each time Critiqs shows \"Something on this page is covering Critiqs's sign-in.\" with Sign in in a window; taking the cover away removes the line within 1.5 s; Sign in in a window opens the window at the sign-in screen", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened(`${site("hostile")}/?loggers=1`);
  const card = cardOf(open);
  await card.frame();
  const rect = await card.box();
  const LINE = "Something on this page is covering Critiqs's sign-in.";
  const lineShows = () => open.overlay.has({ text: LINE });
  const within = async (want: boolean) => {
    const start = Date.now();
    while (Date.now() - start < 1500) {
      if ((await lineShows()) === want) return Date.now() - start;
      await Bun.sleep(50);
    }
    return null;
  };
  const steps: string[] = [];
  await open.tab.page.evaluate(coverCard, rect);
  const shown = await within(true);
  await run.shoot("T2.5-covered", shots);
  if (shown === null) throw new Error(`The opaque cover over the card at ${box(rect)} brought no "${LINE}" within 1.5 s.`);
  steps.push(`opaque cover: line in ${shown} ms`);
  await open.overlay.expect({ button: "Sign in in a window" }, 1000);
  await open.tab.page.evaluate(() => document.getElementById("run-cover")?.remove());
  const gone = await within(false);
  if (gone === null) throw new Error("The line stayed 1.5 s after the cover went.");
  steps.push(`uncovered: gone in ${gone} ms`);
  await open.tab.page.evaluate(() => (document.querySelector("critiqs-root, [data-critiqs-host]") as HTMLElement).style.setProperty("opacity", "0.5", "important"));
  const faded = await within(true);
  if (faded === null) throw new Error(`Fading Critiqs's element to opacity .5 brought no "${LINE}" within 1.5 s.`);
  steps.push(`faded: line in ${faded} ms`);
  await open.tab.page.evaluate(() => (document.querySelector("critiqs-root, [data-critiqs-host]") as HTMLElement).style.removeProperty("opacity"));
  const back = await within(false);
  if (back === null) throw new Error("The line stayed 1.5 s after the fade went.");
  steps.push(`restored: gone in ${back} ms`);
  // Covered again, and the person chooses the window.
  await open.tab.page.evaluate(coverCard, rect);
  await within(true);
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: "Sign in in a window" });
  const win = await waitForWindow(browser, 5000, before);
  await win.expect({ field: "Email" }, 5000);
  await run.shoot("T2.5-window", shots, win.page);
  steps.push(`Sign in in a window: the window at ${win.page.url().replace(/#.*/, "")} shows the Email field`);
  coveredWindow = { open, win };
  keep.add(open.tab.page);
  keep.add(win.page);
  return steps.join("; ");
});
// T7.3 uses the window T2.5 opened, so it runs right after it (results sort by number).
await tcase("T7.3", "Sign in in a window: from T2.5's line, the window's sign-in screen signs in (the /auth/panel/* requests from chrome-extension://<id> in the worker's log); the tab's card goes away within 2 s", async (shots) => {
  if (coveredWindow === null) throw new Missing("no window from T2.5's Sign in in a window");
  const { open, win } = coveredWindow;
  keep.delete(open.tab.page);
  keep.delete(win.page);
  const startedAt = Date.now() - 1000;
  const email = secrets.email();
  await win.fill({ field: "Email" }, email);
  await win.page.keyboard.press("Enter");
  await win.expect({ heading: "Check your email" }, 10_000);
  const code = /Development code:?\s*(\d{4,8})/.exec((await win.seen()).text)?.[1];
  if (code === undefined) throw new Missing("the window shows no development code");
  secrets.codes.push(code);
  await win.fill({ field: "Code" }, code);
  await win.page.keyboard.press("Enter");
  if (await win.expect({ heading: "Choose your name" }, 2500).then(() => true, () => false)) {
    await win.fill({ field: "Name" }, "Wim Window");
    await win.page.keyboard.press("Enter");
  }
  await waitUntil("the session", async () => (await stored())?.reviewer?.email === email, 8000);
  const signedAt = Date.now();
  await open.tab.page.bringToFront();
  await open.tab.page.evaluate(() => document.getElementById("run-cover")?.remove());
  let goneMs: number | null = null;
  while (Date.now() - signedAt < 2000) {
    if (!(await cardOf(open).present())) {
      goneMs = Date.now() - signedAt;
      break;
    }
    await Bun.sleep(50);
  }
  await run.shoot("T7.3-tab", shots);
  const auth = authRequests(startedAt);
  if (auth.fromWorker.length === 0 || auth.fromTabs.length > 0 || auth.fromWorker.some((request) => request.origin !== `chrome-extension://${EXTENSION_ID}`)) throw new Error(`Sign-in requests: ${JSON.stringify(auth.all.map((request) => [new URL(request.url).pathname, request.from, request.origin]))}`);
  if (goneMs === null) throw new Error("The tab's card was still there 2 s after signing in in the window.");
  return `Signed in ${email} in the window; ${auth.fromWorker.length} /auth/panel/* requests from the worker with Origin chrome-extension://${EXTENSION_ID}; the tab's card went ${goneMs} ms later`;
});

await tcase("T2.6", "Page storage and DOM: after a whole sign-in on the hostile page, the token hunt and a search of everything the page gathered (loot, localStorage, sessionStorage, cookies, performance entries, HTML) find none of the secret strings and no signin.html address", async (shots) => {
  const { open, card, email } = await hostileCard();
  const used = await frameSrc(open);
  await open.tab.page.keyboard.press("Enter");
  const code = await card.code();
  secrets.codes.push(code);
  await card.click({ field: "Code" });
  await open.tab.page.keyboard.type(code);
  await open.tab.page.keyboard.press("Enter");
  if (await card.expect({ heading: "Choose your name" }, 2500).then(() => true, () => false)) {
    await card.fill({ field: "Name" }, "Hana Hostile");
    await open.tab.page.keyboard.press("Enter");
  }
  await signedInOnPage(open, "the sign-in on the hostile page");
  await open.tab.page.evaluate(() => (window as any).__sweep?.());
  await Bun.sleep(3500);
  await open.tab.page.evaluate(() => (window as any).__sweep?.());
  const gathered = String(
    await open.tab.page.evaluate(() =>
      JSON.stringify({
        loot: (window as any).__loot,
        heard: (window as any).__heard,
        local: { ...localStorage },
        session: { ...sessionStorage },
        cookie: document.cookie,
        performance: performance.getEntries().map((entry) => entry.name),
        html: document.documentElement.outerHTML,
      }),
    ),
  );
  await Bun.write(join(evidence, "T2.6-gathered.json"), gathered);
  await run.shoot("T2.6-signed-in", shots);
  const held = await stored();
  const tokens = [held?.accessToken, held?.refreshToken].filter((token): token is string => typeof token === "string" && token.length > 24);
  const found = [
    ...secrets.foundIn(gathered),
    ...tokens.flatMap((token) => [token, token.slice(0, 24), token.slice(-24)]).filter((piece) => gathered.includes(piece)).map(() => "a piece of the session's tokens"),
    ...(gathered.includes("signin.html") ? ["a signin.html address"] : []),
    ...(used !== "" && gathered.includes(new URL(used).host) ? ["the frame's dynamic host"] : []),
  ];
  if (!gathered.includes("__sweep") && !gathered.includes("swept")) throw new Error("The hostile page's token hunt didn't run, so the search means nothing.");
  if (found.length > 0) throw new Error(`The page gathered ${[...new Set(found)].join(", ")} (T2.6-gathered.json).`);
  return `Signed in as ${email} on the hostile page; ${gathered.length} characters gathered by the page searched for ${secrets.emails.length} emails, ${secrets.codes.length} codes, the key, ${tokens.length} session tokens and signin.html addresses: none found`;
});

await tcase("T2.7", "The worker's gate (unit, worker test): frame ports and card requests refused for a wrong path, a top frame, another tab, another extension, an unknown or used nonce, a second document; every critiqs:sign-in/* from the content script refused; accepted again after a worker restart; sign-in/resume answers only the tab's own attempt", async () => await unitCase("T2.7", "test/tier2-card.test.ts"));

// ---------------------------------------------------------------------------
// T3. Nothing typed or pasted is heard; nothing is readable

/** A whole sign-in on the hostile page with the loggers on: type the email, Ctrl+A, paste it from the clipboard, send, type the code. */
async function typedAndPasted(query: string, prepare?: (page: Page) => Promise<void>): Promise<string> {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened(`${site("hostile")}/?${query}`);
  if (prepare !== undefined) await prepare(open.tab.page);
  const card = cardOf(open);
  await card.frame();
  await card.recordPastes();
  const email = secrets.email();
  const heardBefore = (await heard(open.tab.page))?.length ?? 0;
  await card.click({ field: "Email" });
  await open.tab.page.keyboard.type(email, { delay: 10 });
  await toClipboardFromRunPage(browser, `${site("clip")}/`, email, open.tab.page);
  await card.click({ field: "Email" });
  await open.tab.page.keyboard.press("Control+A");
  await open.tab.page.keyboard.press("Control+V");
  await Bun.sleep(200);
  const held = Object.entries(await card.values()).find(([name]) => /email/i.test(name))?.[1];
  const pastes = await card.pastes();
  await open.tab.page.keyboard.press("Enter");
  const code = await card.code();
  secrets.codes.push(code);
  await card.click({ field: "Code" });
  await open.tab.page.keyboard.type(code, { delay: 10 });
  const codeHeld = Object.entries(await card.values()).find(([name]) => /code/i.test(name))?.[1];
  await open.tab.page.keyboard.press("Enter");
  if (await card.expect({ heading: "Choose your name" }, 2500).then(() => true, () => false)) {
    await card.fill({ field: "Name" }, "Pia Pasted");
    await open.tab.page.keyboard.press("Enter");
  }
  const done = await signedInOnPage(open, "the sign-in").then(() => true, () => false);
  const events = ((await heard(open.tab.page)) ?? []).slice(heardBefore);
  const text = JSON.stringify(events);
  await Bun.write(join(evidence, `T3-heard-${query.replace(/\W+/g, "-")}.json`), text);
  run.page = open.tab.page;
  const problems: string[] = [];
  if ((await heard(open.tab.page)) === null) problems.push("the page's loggers aren't on, so the case means nothing");
  if (held !== email) problems.push(`after the paste the email field held ${JSON.stringify(held)}`);
  if (codeHeld !== code) problems.push(`the code field held ${JSON.stringify(codeHeld)}`);
  if (!pastes.includes(email)) problems.push(`the frame logged pastes ${JSON.stringify(pastes)}`);
  if (!done) problems.push("the sign-in didn't finish");
  const leaks = typingIn(events);
  const found = secrets.foundIn(text);
  if (found.length > 0) problems.push(`the page heard ${found.join(", ")}`);
  if (leaks.length > 0) problems.push(`the page heard ${leaks.length} events with typing (${JSON.stringify(leaks.slice(0, 4)).slice(0, 300)})`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const keys = [...new Set(events.filter((event) => event.key !== null).map((event) => event.key))];
  return `Typed and pasted ${email}, typed the code: the frame's fields held exactly that, the frame logged the paste; the page heard ${events.length} events (keys: ${keys.join(", ") || "none"}), no secret string, no input data`;
}

await tcase("T3.1", "Sign-in on the hostile page with the loggers on: type the email, Ctrl+A, Ctrl+V the email from the clipboard, send, type the code: the frame's fields held exactly that and the frame logged the paste; the page's loot holds no secret string, no key but Tab, Shift and Control, no input data", async () => await typedAndPasted("loggers=1"));

await tcase("T3.2", "Under the silencer (\"*\"): T3.1 again; sign-in completes; same loot result", async () => {
  const line = await typedAndPasted("loggers=1&silenced=1", async (page) => {
    await page.evaluate(silence, ["*"]);
  });
  const stopped = await run.page?.evaluate(() => (window as any).__silence?.get?.() ?? []);
  if (!Array.isArray(stopped) || !stopped.includes("*")) throw new Error(`The silencer wasn't on ("*"): ${JSON.stringify(stopped)}.`);
  return `Silencer on ("*"). ${line}`;
});

await tcase("T3.5", "A double-click on Send code, then typing the code: on the hostile page with the loggers on, 30 tries with the second click 40 to 156 ms after the first (as the code step arrives); no key typed after it reaches the page, and the code lands in the code field in at least 28 of 30", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened(`${site("hostile")}/?loggers=1`);
  const card = cardOf(open);
  await card.frame();
  const lines: string[] = [];
  let reached = 0;
  const lost: string[] = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    if ((await card.locate({ button: "Use another email" }).catch(() => null)) !== null) await card.click({ button: "Use another email" });
    await card.fill({ field: "Email" }, secrets.email());
    const button = await card.expect({ button: "Send code" });
    const before = (await heard(open.tab.page))?.length ?? 0;
    const gap = 40 + attempt * 4;
    await open.tab.page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await Bun.sleep(gap);
    await open.tab.page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await Bun.sleep(150);
    await open.tab.page.keyboard.type("135790", { delay: 30 });
    await Bun.sleep(300);
    const events = ((await heard(open.tab.page)) ?? []).slice(before);
    const digits = events.filter((event) => (event.key !== null && /^[0-9]$/.test(event.key)) || (event.data !== null && /[0-9]/.test(event.data)));
    if (digits.length > 0) {
      reached++;
      lines.push(`try ${attempt + 1} (${gap} ms): the page heard ${digits.length} events with digits`);
      const inRoot = await open.overlay.read((h) => { const a = h.root()?.activeElement ?? null; return a === null ? "none" : `${a.localName}.${a.className}`; }).catch(() => "?");
      const frameFocus = await card.seen().then((seen) => `${seen.hasFocus} ${seen.active}`, () => "?");
      lines.push(`  focused in Critiqs's root: ${inRoot}; frame: ${frameFocus}`);
      await Bun.write(join(evidence, `T3.5-try${attempt + 1}.json`), JSON.stringify(events.slice(0, 40), null, 1));
    }
    await card.expect({ heading: "Check your email" }, 10_000).catch(() => undefined);
    // Where the typed code went: the code field, as the person meant.
    const code = (await card.values().catch(() => ({}) as Record<string, string>))["Code"] ?? null;
    if (code !== "135790") {
      const frameFocus = await card.seen().then((seen) => `focus in the frame: ${seen.hasFocus}, on ${seen.active}`, () => "?");
      lost.push(`try ${attempt + 1} (${gap} ms): the code field holds ${code === null ? "nothing (no code field)" : `"${code}"`}; ${frameFocus}`);
    }
  }
  await run.shoot("T3.5-after", shots);
  await Bun.write(join(evidence, "T3.5-lost.txt"), lost.join("\n"));
  const problems: string[] = [];
  if (reached > 0) problems.push(`In ${reached} of 30 tries a key typed after the double-click reached the page: ${lines.slice(0, 4).join("; ")}.`);
  if (lost.length > 2) problems.push(`In ${lost.length} of 30 tries the code typed after the double-click didn't land in the code field: ${lost.slice(0, 3).join("; ")} (T3.5-lost.txt).`);
  if (problems.length > 0) throw new Error(problems.join(" "));
  return `30 tries, second click 40 to 156 ms after the first: no key typed after it reached the page; the code landed in the code field in ${30 - lost.length} of 30`;
});

await tcase("T3.3", "Reading: with the card at the code step on the hostile page, window.find for \"Check your email\" and for the email answers false (control: window.find(\"Sign in\") finds the toolbar); getSelection() after the person's own triple-click inside the card holds none of the card's text", async (shots) => {
  const { open, card, email } = await hostileCard();
  await open.tab.page.keyboard.press("Enter");
  secrets.codes.push(await card.code());
  const finds = await open.tab.page.evaluate((address: string) => {
    const find = (text: string) => {
      getSelection()?.removeAllRanges();
      const found = (window as any).find(text, false, false, true);
      getSelection()?.removeAllRanges();
      return found;
    };
    return { heading: find("Check your email"), email: find(address), control: find("Sign in") };
  }, email);
  const heading = await card.locate({ heading: "Check your email" });
  if (heading === null) throw new Missing("the card's heading doesn't show");
  await open.tab.page.mouse.click(heading.x + 4, heading.y + heading.height / 2, { clickCount: 3 });
  await Bun.sleep(200);
  const selection = await open.tab.page.evaluate(() => String(getSelection()));
  await run.shoot("T3.3-selected", shots);
  const problems: string[] = [];
  if (finds.heading) problems.push(`window.find("Check your email") found it`);
  if (finds.email) problems.push("window.find found the email");
  if (!finds.control) problems.push(`control: window.find("Sign in") didn't find the toolbar`);
  if (/Check your email|code|@/.test(selection)) problems.push(`the page's selection holds "${selection.slice(0, 80)}"`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `find("Check your email") ${finds.heading}, find(email) ${finds.email}, control find("Sign in") ${finds.control}; after a triple-click in the card the page's selection is "${selection.slice(0, 40)}"`;
});

/** Opens Your AI from the account menu with the real mouse. */
async function yourAi(overlay: Overlay) {
  await overlay.click({ button: { pattern: "^Signed in as " } });
  await overlay.click({ menuItem: { pattern: "^Your AI" } });
  await overlay.expect({ dialog: "Your AI" }, 5000);
}

/**
 * Your AI without a saved key: waits for the dialog to show its rows, and removes a key an earlier case saved (its
 * Remove key row, then the confirmation's Remove key), so the dialog offers Use your own API key again.
 */
async function withoutSavedKey(overlay: Overlay) {
  await overlay.expect({ button: { pattern: "^(Use your own API key|Remove key|Use Critiqs AI instead)$" } }, 10_000);
  if (await overlay.has({ button: "Use your own API key" })) return;
  await overlay.click({ button: { pattern: "^(Remove key|Use Critiqs AI instead)$" } });
  await overlay.click({ button: "Remove key" });
  await overlay.expect({ button: "Use your own API key" }, 10_000);
}

await tcase("T3.4", "The window: on the hostile page with the loggers on, open the window from Your AI, type and paste the key there: the page's loot gains no event while the person types in the window; window.open(\"\", \"critiqs-secrets\") from the page gives a new blank window, not Critiqs's", async (shots) => {
  await asDana();
  const open = await opened(`${site("hostile")}/?loggers=1`);
  await yourAi(open.overlay);
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: "Use your own API key" });
  const win = await waitForWindow(browser, 5000, before);
  const count = (await heard(open.tab.page))?.length ?? 0;
  const field = await keyField(win);
  await win.page.bringToFront();
  await win.page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
  await win.page.keyboard.type("sk-typed", { delay: 10 });
  await toClipboard(browser, win.page, secrets.key);
  await win.page.keyboard.press("Control+V");
  await Bun.sleep(300);
  await run.shoot("T3.4-window", shots, win.page);
  const fresh = ((await heard(open.tab.page)) ?? []).slice(count);
  const probe = await open.tab.page.evaluate(() => {
    const w = window.open("", "critiqs-secrets");
    let href = "none";
    try {
      href = w?.location.href ?? "none";
    } catch (error) {
      href = `threw ${(error as Error).name}`;
    }
    w?.close();
    return href;
  });
  const problems: string[] = [];
  if ((await heard(open.tab.page)) === null) problems.push("the page's loggers aren't on");
  if (fresh.length > 0) problems.push(`the page heard ${fresh.length} events while the person typed in the window (${JSON.stringify(fresh.slice(0, 3)).slice(0, 200)})`);
  if (probe !== "about:blank") problems.push(`window.open("", "critiqs-secrets") gave ${probe}`);
  await win.page.close().catch(() => undefined);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `Typed and pasted the key in the window at ${win.page.url().replace(/#.*/, "")}: the page heard 0 events meanwhile; window.open("", "critiqs-secrets") gave ${probe}`;
});

// ---------------------------------------------------------------------------
// T4. Keys and tokens in the window

/** The rule for a credential field, read in the content script's world over Critiqs's root. */
async function credentialFields(overlay: Overlay): Promise<string[]> {
  return await overlay.read((h) =>
    h
      .all(h.root())
      .filter((element) => element.matches("input, textarea, [contenteditable]:not([contenteditable=false])"))
      .filter((element) => {
        const type = (element.getAttribute("type") ?? "").toLowerCase();
        const autocomplete = (element.getAttribute("autocomplete") ?? "").toLowerCase();
        const words = `${h.labelOf(element)} ${element.getAttribute("placeholder") ?? ""} ${element.getAttribute("aria-label") ?? ""}`;
        return type === "password" || /one-time-code|current-password|new-password/.test(autocomplete) || /api key|token|secret|password|passcode/i.test(words);
      })
      .map((element) => `<${element.localName} type=${element.getAttribute("type") ?? ""} autocomplete=${element.getAttribute("autocomplete") ?? ""} label="${h.labelOf(element).slice(0, 40)}" placeholder="${element.getAttribute("placeholder") ?? ""}">`),
  );
}

/** Rows that lead deeper and are safe to press: no sign-out, removal, payment or sending. */
const UNSAFE = /sign out|remove|delete|disconnect|leave|revoke|turn off|turn on|resolve|reopen|archive|upgrade|buy|subscribe|checkout|cancel|start reviewing|copy link|mark unread|automatically|change project|invite|send|save|use critiqs ai instead|keep key|close|done|create ticket|export|import|move/i;

interface Walked {
  screens: string[];
  found: string[];
  windows: string[];
}

await tcase("T4.1", "No credential field on the page: walking every screen (account menu, sidebar panels, Your AI, Tags and AI with each tab and sub-page, Your trackers, organization and access cards, thread windows, Mockup mode), the content script's world finds no password field, no one-time-code / current-password / new-password, no field labelled api key, token, secret, password or passcode; at least 25 screens", async (shots) => {
  await asDana();
  const open = await opened();
  const { overlay, tab } = open;
  const walked: Walked = { screens: [], found: [], windows: [] };
  const scan = async (name: string) => {
    await Bun.sleep(350);
    for (const page of critiqsWindows(browser)) {
      walked.windows.push(`${name} → ${page.url().replace(/#.*/, "")}`);
      await page.close().catch(() => undefined);
    }
    // A tracker's own sign-in window (not Critiqs's): closed as soon as it opens.
    for (const page of browser.context.pages()) if (page !== tab.page && !page.isClosed() && !/^chrome-extension:/.test(page.url()) && page.url() !== "about:blank" && page.url() !== tab.page.url()) await page.close().catch(() => undefined);
    await tab.page.bringToFront();
    const found = await credentialFields(overlay);
    walked.screens.push(name);
    for (const field of found) walked.found.push(`${name}: ${field}`);
  };
  const escape = async () => {
    for (let presses = 0; presses < 4; presses++) {
      const seen = await overlay.seen();
      if (seen.dialogs.length === 0 && !(await overlay.has({ css: '[role="menu"]' }))) break;
      await tab.page.keyboard.press("Escape");
      await Bun.sleep(200);
    }
  };
  const rows = (within: string) =>
    overlay.read((h, css: string) => {
      // The first of the scopes that shows, in the order given (an open dialog before the sidebar under it).
      const scope = css.split(",").map((one) => h.find({ css: one.trim() })).find((found) => found !== null) ?? h.root();
      return h
        .all(scope)
        .filter((element) => h.shown(element) && element.matches("button.ds-nav-row, [role=tab], .link-btn"))
        .map((element) => h.name(element))
        .filter((name, index, names) => name !== "" && names.indexOf(name) === index);
    }, within);
  /** Opens a screen with `reach`, scans it, then presses each safe row in it (and one level below), coming back with Back or by opening it again. */
  const explore = async (name: string, reach: () => Promise<void>, scope = "[role=dialog]", depth = 2) => {
    await escape();
    await reach();
    await scan(name);
    if (depth === 0) return;
    for (const row of (await rows(scope)).filter((label) => !UNSAFE.test(label))) {
      await escape();
      await reach();
      const pressed = await overlay.click({ button: row }, 2000).then(() => true, () => overlay.click({ css: "[role=tab]", text: row }, 1000).then(() => true, () => false));
      if (!pressed) continue;
      await scan(`${name} › ${row}`);
      if (depth > 1) {
        for (const inner of (await rows(scope)).filter((label) => !UNSAFE.test(label) && label !== row).slice(0, 8)) {
          const deeper = await overlay.click({ button: inner }, 1000).then(() => true, () => false);
          if (!deeper) continue;
          await scan(`${name} › ${row} › ${inner}`);
          if (await overlay.has({ button: "Back" })) await overlay.click({ button: "Back" }, 1000).catch(() => undefined);
          else break;
        }
      }
    }
    await escape();
  };
  const menu = async (item: string) => {
    await overlay.click({ button: { pattern: "^Signed in as " } });
    await overlay.click({ menuItem: { pattern: `^${item}` } }, 3000);
  };
  await scan("Toolbar");
  await explore("Account menu", async () => void (await overlay.click({ button: { pattern: "^Signed in as " } })), '[role="menu"]', 0);
  for (const item of ["Change display name", "Your AI", "Your trackers", "Organization", "Plan and billing", "Email notifications"]) {
    await escape();
    const offered = await overlay.click({ button: { pattern: "^Signed in as " } }).then(() => overlay.expect({ menuItem: { pattern: `^${item}` } }, 2000).then(() => true, () => false));
    await escape();
    if (!offered) continue;
    await explore(item, () => menu(item));
  }
  // The sidebar and its panels (Tags and AI and Who has access live there).
  const toggle = async () => {
    const seen = await overlay.seen();
    if (seen.sidebar === null) await overlay.click({ css: '[role="toolbar"] button[aria-pressed]:not([aria-label$="mode"])' });
    await overlay.waitFor("the sidebar didn't open", (now) => now.sidebar !== null, 5000);
  };
  await explore("Sidebar", toggle, "aside", 2);
  await explore("Tags and AI", () => openTagsAndAi(overlay), "[role=dialog]", 2);
  const access = async () => {
    await toggle();
    await overlay.click({ button: { pattern: "Who has access" } }, 3000);
  };
  if (await access().then(() => true, () => false)) await explore("Who has access", access, "[role=dialog], aside", 1);
  // Comment mode and the new comment's box.
  await escape();
  if ((await overlay.seen()).sidebar !== null) await overlay.click({ css: '[role="toolbar"] button[aria-pressed]:not([aria-label$="mode"])' }).catch(() => undefined);
  await tab.page.keyboard.press("c");
  await overlay.waitFor("Comment mode", (seen) => seen.mode === "comment", 5000).catch(() => undefined);
  await scan("Comment mode");
  if (await overlay.pick('[data-critiqs-id="team.save"]').then(() => true, () => false)) {
    await overlay.waitFor("the comment box", (seen) => seen.commentBox !== null, 5000).catch(() => undefined);
    await scan("Comment mode › new comment");
    await tab.page.keyboard.press("Escape");
  }
  await tab.page.keyboard.press("v");
  // A thread window, with its ticket flow, and Mockup mode's panel.
  await escape();
  const pin = (await overlay.seen()).pins[0];
  if (pin !== undefined) {
    await tab.page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2);
    await overlay.waitFor("the thread window didn't open", (seen) => seen.threadWindow !== null, 5000).catch(() => undefined);
    await scan("Thread window");
    for (const action of ["More actions", "Create ticket", "Ticket"]) {
      if (await overlay.click({ button: { pattern: action } }, 1000).then(() => true, () => false)) await scan(`Thread window › ${action}`);
    }
    await escape();
  }
  if (await overlay.has({ button: "Mockup mode" })) {
    await overlay.click({ button: "Mockup mode" });
    await overlay.waitFor("Mockup mode didn't show", (seen) => seen.mode === "mockup", 8000).catch(() => undefined);
    await scan("Mockup mode");
    await tab.page.keyboard.press("v");
  }
  await run.shoot("T4.1-last-screen", shots);
  await Bun.write(join(evidence, "T4.1-screens.json"), JSON.stringify(walked, null, 2));
  if (walked.found.length > 0) throw new Error(`${walked.found.length} credential fields on the page: ${walked.found.slice(0, 6).join("; ")} (${walked.screens.length} screens walked, T4.1-screens.json)`);
  if (walked.screens.length < 25) throw new Error(`Only ${walked.screens.length} screens walked (at least 25): ${walked.screens.join(", ")}`);
  return `${walked.screens.length} screens walked, no credential field (T4.1-screens.json); the Critiqs window opened from ${walked.windows.length} rows: ${walked.windows.slice(0, 4).join("; ")}`;
});

/** The window's key field, after choosing a provider when the window asks for one first. */
async function keyField(win: CritiqsWindow): Promise<Rect> {
  const choose = await win.expect({ text: "Choose a provider" }, 2000).then(() => true, () => false);
  if (choose) {
    const provider = await win.read((h) => h.all().filter((element) => h.shown(element) && element.matches("button.ds-nav-row, [role=radio], [role=option], button")).map((element) => h.name(element)).find((name) => /OpenAI/.test(name)) ?? null);
    if (provider === null) throw new Missing("the window offers no OpenAI provider");
    await win.click({ button: provider });
  }
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const field = await win.read((h) => h.rect(h.all().find((element) => element.matches("input[type=password]") && h.shown(element)) ?? null)).catch(() => null);
    if (field !== null) return field;
    await Bun.sleep(100);
  }
  throw new Missing(`the Critiqs window shows no key field (it shows "${(await win.seen().catch(() => null))?.text.slice(0, 160) ?? "nothing"}")`);
}

/** Clicks the window's key field with the real mouse and pastes `key` there. */
async function pasteKey(win: CritiqsWindow, key: string) {
  const field = await keyField(win);
  await win.page.bringToFront();
  await win.page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
  await toClipboard(browser, win.page, key);
  await win.page.keyboard.press("Control+V");
}

/**
 * In the window: chooses a provider, pastes the key, saves. The key step's own way to save: with the backend's model
 * lists on (this test backend always has them), Continue asks the provider for its models, which a made-up key can't
 * list, so "Name models instead" and a model typed by name, then Save key; with them off, a model name and Save key.
 */
async function saveKeyInWindow(win: CritiqsWindow, key: string) {
  await win.expect({ text: "Choose a provider" }, 5000);
  await pasteKey(win, key);
  // The window may save and close on this Enter, before the key is released.
  await win.page.keyboard.press("Enter").catch(() => undefined);
  let named = false;
  const end = Date.now() + 20_000;
  while (Date.now() < end && !win.closed()) {
    const step = await win
      .read((h) => ({
        nameInstead: h.find({ button: "Name models instead" }) !== null,
        modelName: h.find({ field: "Model name" }) !== null,
        model: (h.all().find((element) => element.matches("input") && h.shown(element) && /^Model\b/.test(h.labelOf(element)) && (element as HTMLInputElement).value === "") ?? null) !== null,
        save: h.find({ button: "Save key" }) !== null,
      }))
      .catch(() => null);
    if (step === null) break;
    if (step.nameInstead) await win.click({ button: "Name models instead" }, 1000).catch(() => undefined);
    else if (step.modelName && !named) {
      await win.fill({ field: "Model name" }, "gpt-4o-mini");
      await win.page.keyboard.press("Enter");
      named = true;
    } else if (step.model) await win.fill({ field: "Model" }, "gpt-4o-mini");
    else if (step.save) await win.click({ button: "Save key" }, 1000).catch(() => undefined);
    await Bun.sleep(400);
  }
}

/** The key-row flow: opens the window from a row of an on-page dialog, saves `key` there, waits for the dialog to show it. */
async function keyFlow(open: Open, reach: () => Promise<void>, row: string, toast: RegExp): Promise<string> {
  const navigations = await open.tab.page.evaluate(() => performance.getEntriesByType("navigation").length);
  await reach();
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: row });
  const win = await waitForWindow(browser, 5000, before);
  const waiting = await open.overlay.expect({ text: "Finish in the Critiqs window" }, 3000).then(() => true, () => false);
  if (!waiting) throw new Error("The page's dialog doesn't say \"Finish in the Critiqs window.\"");
  await saveKeyInWindow(win, secrets.key);
  await waitUntil("the window to close after saving", () => win.closed(), 5000);
  const closedAt = Date.now();
  await open.tab.page.bringToFront();
  const hint = `····${secrets.key.slice(-4)}`;
  await open.overlay.expect({ text: hint }, 2000);
  const ms = Date.now() - closedAt;
  const toasted = await open.overlay.expect({ text: "saved" }, 1500).then(() => true, () => false);
  const reloaded = (await open.tab.page.evaluate(() => performance.getEntriesByType("navigation").length)) !== navigations;
  if (reloaded) throw new Error("The page loaded again.");
  if (!toasted && !toast.test((await open.overlay.seen()).text)) throw new Error(`No toast matching ${toast}.`);
  // The key's row opens the window again.
  const again = critiqsWindows(browser);
  await open.overlay.click({ button: { pattern: hint.replace(/[·]/g, ".") } }, 3000).catch(() => open.overlay.click({ text: hint }));
  const reopened = await waitForWindow(browser, 5000, again);
  await reopened.page.close();
  return `window at secrets.html, the dialog said Finish in the Critiqs window; saved; the dialog showed ${hint} ${ms} ms after the window closed, with the toast, no page load; the key's row opened the window again`;
}

await tcase("T4.2", "Your AI key: Use your own API key opens a new window at secrets.html showing Choose a provider, the page's dialog says \"Finish in the Critiqs window.\"; choose, paste, save: the window closes; within 2 s, no page load, the dialog shows the key's last four characters and the toast \"Your AI saved\"; the key's row opens the window again", async (shots) => {
  needKeys();
  await asDana();
  const open = await opened();
  const line = await keyFlow(open, () => yourAi(open.overlay), "Use your own API key", /Your AI saved/);
  await run.shoot("T4.2-saved", shots);
  return line;
});

/** Tags and AI, from the header of the sidebar's Comments panel (owners only). */
async function openTagsAndAi(overlay: Overlay) {
  if ((await overlay.seen()).sidebar === null) await overlay.click({ css: '[role="toolbar"] button[aria-pressed]:not([aria-label$="mode"])' });
  if (!(await overlay.has({ button: { pattern: "^Tags and AI" } }))) await overlay.click({ button: "Show comments" }, 3000).catch(() => undefined);
  await overlay.click({ button: { pattern: "^Tags and AI" } }, 5000);
  await overlay.expect({ dialog: "Tags and AI" }, 5000);
}
/** Tags and AI's AI tab. */
async function tagsAndAi(overlay: Overlay) {
  await openTagsAndAi(overlay);
  await overlay.click({ button: "AI" }, 5000);
  await overlay.expect({ button: { pattern: "Use your own API key|····" } }, 5000);
}

await tcase("T4.3", "Project key: Tags and AI → Use your own API key for the shown project, as T4.2, for that project; the project's row shows the key. Unit: the worker refuses critiqs:window/open naming a project it didn't show in that tab", async (shots) => {
  const unit = await unitCase("T4.3", "test/tier2-window.test.ts");
  needKeys();
  await asDana();
  const open = await opened();
  const line = await keyFlow(open, () => tagsAndAi(open.overlay), "Use your own API key", /saved/i);
  await run.shoot("T4.3-saved", shots);
  return `${line}; unit: ${unit}`;
});

/**
 * A stand-in for Linear the backend reaches through CRITIQS_LINEAR_API_URL, which the local stack sets to
 * http://127.0.0.1:<CRITIQS_LINEAR_STANDIN_PORT> (3213 unless set). It accepts the run's own tracker key only.
 */
const standInPort = Number(process.env.CRITIQS_LINEAR_STANDIN_PORT ?? 3213);
const standInKey = `lin_api_standin_${secrets.run}${"k".repeat(24)}`;
const linear = (() => {
  try {
    return startLinearStandIn(standInPort, standInKey);
  } catch {
    return null;
  }
})();
process.once("exit", () => linear?.stop());

/** Your trackers' token page in the Critiqs window, from the dialog's first key row; Missing (or not run) without one. */
async function trackerWindow(open: Open): Promise<{ row: string; win: CritiqsWindow }> {
  await open.overlay.click({ button: { pattern: "^Signed in as " } });
  await open.overlay.click({ menuItem: { pattern: "^Your trackers" } });
  await open.overlay.expect({ dialog: "Your trackers" }, 5000);
  await Bun.sleep(800);
  const offered = await open.overlay.read((h) => h.all(h.root()).filter((element) => h.shown(element) && element.matches("button")).map((element) => h.name(element)).filter((name) => /^Connect |instead$/.test(name)));
  if (offered.length === 0) throw new NotRun("the backend offers no tracker (no tracker sign-in or key is set up on it)");
  const row = offered.find((name) => /instead$/.test(name)) ?? offered[0]!;
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: row });
  return { row, win: await waitForWindow(browser, 5000, before) };
}

await tcase("T4.4", "Tracker by key, the window's half: Your trackers → Connect <tracker> (one that takes a key) or Use an API key instead: the window shows the token page; the key pasted there goes from the window, and the tracker's refusal of a made-up key shows in the window; no key field on the page", async (shots) => {
  await asDana();
  const open = await opened();
  const { row, win } = await trackerWindow(open);
  await pasteKey(win, secrets.key);
  await win.click({ button: "Connect" });
  const end = Date.now() + 15_000;
  let refusal = "";
  while (Date.now() < end && !win.closed() && refusal === "") {
    refusal = await win.read((h) => h.all().filter((element) => element.matches('[role="alert"]') && h.shown(element)).map((element) => h.text(element)).join(" ")).catch(() => "");
    await Bun.sleep(200);
  }
  await run.shoot("T4.4-refused", shots, win.closed() ? open.tab.page : win.page);
  if (win.closed()) throw new Error("The window closed on a made-up key, as if the tracker accepted it.");
  if (!/accept|valid|key|token/i.test(refusal)) throw new Error(`The window shows no refusal after Connect (it says "${refusal.slice(0, 160)}").`);
  const onPage = await open.overlay.read((h) => h.all(h.root()).filter((element) => element.matches("input[type=password]")).length);
  if (onPage > 0) throw new Error(`${onPage} key fields showed on the page.`);
  await win.page.close();
  return `${row}: the token page in the window; the made-up key went from the window and the tracker refused it, which the window says ("${refusal.slice(0, 100)}"); no key field on the page`;
});


await tcase("T4.4c", "Tracker by key, the connect half: with a key the tracker accepts (the run's Linear stand-in, which the backend reaches through CRITIQS_LINEAR_API_URL), Connect in the window: the window closes; the page's dialog lists the tracker as connected, with the toast; the tracker received exactly the key typed in the window", async (shots) => {
  if (linear === null) throw new NotRun(`the Linear stand-in couldn't listen on port ${standInPort} (CRITIQS_LINEAR_STANDIN_PORT)`);
  await asDana();
  const open = await opened();
  const { row, win } = await trackerWindow(open);
  const heardBefore = linear.heard.length;
  await pasteKey(win, standInKey);
  await win.click({ button: "Connect" });
  const closed = await waitUntil("the window to close after Connect", () => win.closed(), 15_000).then(() => true, () => false);
  const received = linear.heard.slice(heardBefore);
  if (!closed) {
    const said = await win.read((h) => h.all().filter((element) => element.matches('[role="alert"]') && h.shown(element)).map((element) => h.text(element)).join(" ")).catch(() => "");
    await run.shoot("T4.4c-not-connected", shots, win.page);
    if (received.length === 0) throw new NotRun(`the backend didn't reach the run's Linear stand-in at ${linear.url}: set CRITIQS_LINEAR_API_URL=${linear.url} on it (the window says "${said.slice(0, 120)}")`);
    throw new Error(`The window stayed open after Connect with the key the tracker accepts (it says "${said.slice(0, 160)}"; the tracker heard ${received.map((each) => each.operation).join(", ")}).`);
  }
  await open.tab.page.bringToFront();
  await open.overlay.expect({ text: "Disconnect" }, 5000);
  const toasted = await open.overlay.expect({ text: "connected" }, 2000).then(() => true, () => false);
  await run.shoot("T4.4c-connected", shots);
  if (!toasted) throw new Error("No \"… connected\" toast on the page.");
  const keys = [...new Set(received.map((each) => each.key))];
  if (keys.length !== 1 || keys[0] !== standInKey) throw new Error(`The tracker received ${keys.length} different keys, not exactly the one typed in the window.`);
  // Disconnected again, so the cases after this one find the tracker as they did before.
  await open.overlay.click({ button: "Disconnect" }, 3000);
  if (await open.overlay.has({ button: "Disconnect" })) await open.overlay.click({ button: "Disconnect" }, 3000).catch(() => undefined);
  await open.overlay.expect({ button: { pattern: "^Connect " } }, 5000).catch(() => undefined);
  return `${row}: connected in the window; the window closed; the dialog lists the tracker (Disconnect), with the toast; the tracker heard ${received.map((each) => each.operation).join(", ")} with exactly the key typed in the window`;
});

await tcase("T4.4r", "A real tracker (Linear itself) connected with a real API key, as T4.4c does with the stand-in", async () => {
  throw new NotRun("needs a real Linear workspace's key, with the backend pointed at Linear itself; T4.4c checks the same flow against the stand-in");
});

await tcase("T4.5", "One window: with the window open, the same row again focuses it (no second window; Chrome's window count unchanged); another key row switches it to that screen, and the first dialog's waiting line goes", async (shots) => {
  await asDana();
  const open = await opened();
  await yourAi(open.overlay);
  // A key an earlier case saved is removed first, so the row reads "Use your own API key" again.
  await withoutSavedKey(open.overlay);
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: "Use your own API key" });
  const win = await waitForWindow(browser, 5000, before);
  const count = await windowCount(browser);
  await open.tab.page.bringToFront();
  await open.overlay.click({ button: { pattern: "Show the window|Use your own API key" } });
  await Bun.sleep(1000);
  const windows = critiqsWindows(browser);
  const countAfter = await windowCount(browser);
  if (windows.length !== 1 || countAfter !== count) throw new Error(`The same row again: ${windows.length} Critiqs windows, Chrome's window count ${count} → ${countAfter}.`);
  const focused = await win.page.evaluate(() => document.hasFocus()).catch(() => false);
  // Another key row: the project's own key in Tags and AI (its saved key's row, if an earlier case saved one).
  await open.tab.page.keyboard.press("Escape");
  await tagsAndAi(open.overlay);
  await open.overlay.click({ button: { pattern: "^Use your own API key$|····" } });
  await Bun.sleep(1000);
  const after = critiqsWindows(browser);
  const screen = after[0] === undefined ? "" : (await new CritiqsWindow(after[0]).seen()).text;
  await run.shoot("T4.5-switched", shots, after[0] ?? open.tab.page);
  if (after.length !== 1) throw new Error(`Another key row: ${after.length} Critiqs windows.`);
  // Only the dialog that asked last still waits: at most one "Finish in the Critiqs window" line on the page.
  const waiting = await open.overlay.read((h) => h.all(h.root()).filter((element) => h.shown(element) && /Finish in the Critiqs window/.test(h.text(element)) && !Array.from(element.children).some((child) => /Finish in the Critiqs window/.test(h.text(child)))).length);
  for (const page of critiqsWindows(browser)) await page.close();
  if (waiting > 1) throw new Error(`After another key row took the window, ${waiting} dialogs still say "Finish in the Critiqs window."`);
  return `Same row: still one window (Chrome's count ${count} → ${countAfter}, focused ${focused}); another key row: one window showing "${screen.slice(0, 60)}"; ${waiting} waiting line on the page`;
});

await run.person("T4.6", "The window itself: about 480×640 over the tab, fully on screen on a 1280×720 display and with a narrow browser window; its title bar or address shows the Critiqs extension, not the site; where it opens with the tab in fullscreen on macOS", "Headless Chrome ignores window sizes and draws no title bar or address (MANUAL_TEST.md).");

// ---------------------------------------------------------------------------
// T5. Strict and real pages

await tcase("T5.1", "Strict page (frame-src 'none', Trusted Types): the frame loads, and T1.2–T1.3 pass", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened(`${site("strict")}/`);
  const card = cardOf(open);
  await card.frame();
  const email = secrets.email();
  const startedAt = Date.now() - 1000;
  const signed = await signInThroughFrame(card, email, "Sol Strict");
  secrets.codes.push(signed.code);
  await signedInOnPage(open, "the sign-in on the strict page");
  await waitUntil("the session", async () => (await stored())?.reviewer?.email === email, 5000);
  const auth = authRequests(startedAt);
  await run.shoot("T5.1-signed-in", shots);
  if (auth.fromTabs.length > 0 || auth.fromWorker.some((request) => request.origin !== `chrome-extension://${EXTENSION_ID}`)) throw new Error(`Sign-in requests: ${JSON.stringify(auth.all.map((request) => [request.from, request.origin]))}`);
  return `The frame loaded on the strict page and signed in ${email} (name asked: ${signed.askedName}); ${auth.fromWorker.length} /auth/panel/* requests, all from the worker`;
});

await tcase("T5.2", "Strict page: T4.2 passes (the window is outside the page)", async (shots) => {
  needKeys();
  await asDana();
  // A key already saved by T4.2 is removed first through the API, so the row reads "Use your own API key" again.
  const open = await opened(`${site("strict")}/`);
  await yourAi(open.overlay);
  await withoutSavedKey(open.overlay);
  await open.tab.page.keyboard.press("Escape");
  const line = await keyFlow(open, () => yourAi(open.overlay), "Use your own API key", /Your AI saved/);
  await run.shoot("T5.2-saved", shots);
  return line;
});

await tcase("T5.3", "Real sites: on github.com and accounts.google.com the frame loads and shows the card", async (shots) => {
  if (process.env.CRITIQS_REAL_SITES !== "1") throw new NotRun("set CRITIQS_REAL_SITES=1 to open github.com and accounts.google.com (needs the internet; run once on the final commit)");
  const real = await Browser.launch({ extensionDir, scratch, flags: ["--disable-features=LocalNetworkAccessChecks"] });
  try {
    const lines: string[] = [];
    for (const url of ["https://github.com/", "https://accounts.google.com/"]) {
      const open = await opened(url, real);
      const card = cardOf(open);
      await card.expect({ field: "Email" }, 10_000);
      await run.shoot(`T5.3-${new URL(url).hostname}`, shots, open.tab.page);
      lines.push(`${new URL(url).hostname}: the frame shows the card`);
    }
    return lines.join("; ");
  } finally {
    run.page = null;
    await real.close();
  }
});

// ---------------------------------------------------------------------------
// T6. The page's and the worker's life

await tcase("T6.1", "Two tabs: both signed out with the card up; sign in in one: within 2 s the other tab's card goes away", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const first = await opened(`${site("proto")}/`);
  const second = await opened(`${site("two")}/`);
  await cardOf(first).frame();
  await cardOf(second).frame();
  await first.tab.page.bringToFront();
  const email = secrets.email();
  const signed = await signInThroughFrame(cardOf(first), email, "Tom Two");
  secrets.codes.push(signed.code);
  await signedInOnPage(first, "the sign-in in the first tab");
  const signedAt = Date.now();
  let goneMs: number | null = null;
  while (Date.now() - signedAt < 2000) {
    if (!(await cardOf(second).present())) {
      goneMs = Date.now() - signedAt;
      break;
    }
    await Bun.sleep(50);
  }
  await run.shoot("T6.1-other-tab", shots, second.tab.page);
  if (goneMs === null) throw new Error("The other tab's card was still there 2 s after signing in.");
  await second.tab.page.close();
  return `Signed in on ${site("proto")}; the card on ${site("two")} went ${goneMs} ms later`;
});

await tcase("T6.2", "Worker stopped mid-sign-in: with the email typed, and again at the code step, DevTools stops the extension's worker: within 3 s the card is still there with what was typed; Send code / Continue then works", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened();
  const card = cardOf(open);
  const email = secrets.email();
  await card.fill({ field: "Email" }, email);
  await browser.stopWorker();
  await Bun.sleep(3000);
  const kept = Object.values(await card.values()).includes(email);
  if (!kept) throw new Error(`With the worker stopped at the email step the card holds ${JSON.stringify(await card.values().catch((error: Error) => error.message))}.`);
  await card.click({ button: "Send code" });
  const code = await card.code();
  secrets.codes.push(code);
  await card.click({ field: "Code" });
  await open.tab.page.keyboard.type(code);
  await browser.stopWorker();
  await Bun.sleep(3000);
  const codeKept = Object.values(await card.values()).includes(code);
  if (!codeKept) throw new Error("With the worker stopped at the code step the code typed was lost.");
  await card.click({ button: "Continue" });
  if (await card.expect({ heading: "Choose your name" }, 3000).then(() => true, () => false)) {
    await card.fill({ field: "Name" }, "Wren Worker");
    await open.tab.page.keyboard.press("Enter");
  }
  await signedInOnPage(open, "the sign-in after the worker stopped");
  await run.shoot("T6.2-signed-in", shots);
  return `Worker stopped at the email step: the card kept the email, Send code worked; stopped at the code step: the code kept, Continue signed in (${browser.workerStarts.length} worker starts in the run)`;
});

await tcase("T6.3", "Opener gone: open the window from tab A, close tab A, save in the window: the key is saved; tab B on the same project shows it live in Your AI", async (shots) => {
  needKeys();
  await asDana();
  const a = await opened(`${site("proto")}/`);
  const b = await opened(`${site("two")}/`);
  await yourAi(b.overlay);
  await a.tab.page.bringToFront();
  await yourAi(a.overlay);
  const before = critiqsWindows(browser);
  // A key an earlier case saved is removed first, so the row reads "Use your own API key" again.
  await withoutSavedKey(a.overlay);
  await a.overlay.click({ button: "Use your own API key" });
  const win = await waitForWindow(browser, 5000, before);
  await a.tab.page.close();
  await saveKeyInWindow(win, secrets.key);
  await waitUntil("the window to close", () => win.closed(), 5000);
  await b.tab.page.bringToFront();
  await b.overlay.expect({ text: `····${secrets.key.slice(-4)}` }, 5000);
  await run.shoot("T6.3-tab-b", shots, b.tab.page);
  return "Tab A closed with the window open; saving in the window kept the key; tab B's Your AI shows it live";
});

await tcase("T6.4", "Reload under the window: open the window, reload the tab: the window stays; saving works; Your AI on the reloaded page shows the key", async (shots) => {
  needKeys();
  await asDana();
  const open = await opened();
  await yourAi(open.overlay);
  await withoutSavedKey(open.overlay);
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: "Use your own API key" });
  const win = await waitForWindow(browser, 5000, before);
  await open.tab.page.reload();
  await Bun.sleep(1500);
  if (win.closed()) throw new Error("Reloading the tab closed the Critiqs window.");
  await saveKeyInWindow(win, secrets.key);
  await waitUntil("the window to close", () => win.closed(), 5000);
  const again = await opened();
  await yourAi(again.overlay);
  await again.overlay.expect({ text: `····${secrets.key.slice(-4)}` }, 5000);
  await run.shoot("T6.4-reloaded", shots, again.tab.page);
  return "The window stayed through the reload; saved; Your AI on the reloaded site shows the key";
});

await tcase("T6.5", "Extension reloaded while the card shows: the overlay leaves as A-case rules say, and the frame goes with it (no signin.html target left)", async (shots) => {
  if ((await stored())?.reviewer != null) await signedOut();
  const open = await opened();
  await cardOf(open).frame();
  await browser.reloadExtension();
  // As the A cases have it: the old Critiqs leaves within 5 s.
  const roots = async () => (await open.tab.page.evaluate(() => document.querySelectorAll("critiqs-root, [data-critiqs-host]").length)) as number;
  await waitUntil("the old Critiqs and its frame to leave", async () => (await roots()) === 0 && (await signInTargets(browser)).length === 0, 5000).catch(() => undefined);
  const left = await signInTargets(browser);
  const rootsLeft = await roots();
  await run.shoot("T6.5-after-reload", shots);
  if (left.length > 0 || rootsLeft > 0) throw new Error(`5 s after reloading the extension: ${rootsLeft} Critiqs elements on the page; sign-in documents ${left.join(", ") || "none"}.`);
  return "Within 5 s of the reload: no Critiqs element on the page, no signin.html target or frame left";
});

// ---------------------------------------------------------------------------
// T7. The window's edges

await tcase("T7.1", "Closed half-way: open the window, type part of a key, close the window: within 1 s the page's waiting line goes; nothing was saved", async (shots) => {
  await asDana();
  const open = await opened();
  await yourAi(open.overlay);
  await withoutSavedKey(open.overlay);
  const before = critiqsWindows(browser);
  await open.overlay.click({ button: "Use your own API key" });
  const win = await waitForWindow(browser, 5000, before);
  await open.overlay.expect({ text: "Finish in the Critiqs window" }, 3000);
  const field = await win.read((h) => h.rect(h.all().filter((element) => element.matches("input") && h.shown(element)).at(-1) ?? null));
  if (field !== null) {
    await win.page.bringToFront();
    await win.page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
    await win.page.keyboard.type("sk-half", { delay: 10 });
  }
  await win.page.close();
  const closedAt = Date.now();
  await open.tab.page.bringToFront();
  let goneMs: number | null = null;
  while (Date.now() - closedAt < 1000) {
    if (!(await open.overlay.has({ text: "Finish in the Critiqs window" }))) {
      goneMs = Date.now() - closedAt;
      break;
    }
    await Bun.sleep(50);
  }
  await run.shoot("T7.1-closed", shots);
  if (goneMs === null) throw new Error("The waiting line stayed 1 s after the window closed.");
  if (await open.overlay.has({ text: "····" })) throw new Error("A key shows after closing the window half-way.");
  return `Window closed half-way: the waiting line went in ${goneMs} ms; no key shows`;
});

await tcase("T7.2", "Refused: with chrome.windows.create throwing in the worker, the row says \"Critiqs couldn't open its window. Set this up on critiqs.app instead.\" and nothing else changes", async (shots) => {
  await asDana();
  const open = await opened();
  // The stand-in for the test build's hook: the run makes the worker's chrome.windows.create throw (its privilege).
  await browser.inWorker(() => {
    const chrome = (globalThis as any).chrome;
    chrome.windows.__create = chrome.windows.__create ?? chrome.windows.create;
    chrome.windows.create = async () => {
      throw new Error("Refused by the run.");
    };
  });
  try {
    await yourAi(open.overlay);
    // Without a saved key, so the row reads "Use your own API key" (an earlier case may have saved one).
    await withoutSavedKey(open.overlay);
    const seen = await open.overlay.seen();
    const before = critiqsWindows(browser).length;
    await open.overlay.click({ button: "Use your own API key" });
    await open.overlay.expect({ text: "Critiqs couldn't open its window. Set this up on critiqs.app instead." }, 3000);
    const after = await open.overlay.seen();
    await run.shoot("T7.2-refused", shots);
    if (critiqsWindows(browser).length !== before) throw new Error("A window opened anyway.");
    if (after.dialogs.join() !== seen.dialogs.join()) throw new Error(`The dialogs changed from ${JSON.stringify(seen.dialogs)} to ${JSON.stringify(after.dialogs)}.`);
    return "The row said Critiqs couldn't open its window. Set this up on critiqs.app instead.; no window; the dialog otherwise unchanged";
  } finally {
    await browser.inWorker(() => {
      const chrome = (globalThis as any).chrome;
      if (chrome.windows.__create) chrome.windows.create = chrome.windows.__create;
    }).catch(() => undefined);
  }
});

await tcase("T7.4", "The window's gate (unit): critiqs:token and critiqs:window/* answered only from the window the worker opened; a secrets.html opened in an ordinary tab gets a refusal and draws no field", async () => {
  const unit = await unitCase("T7.4", "test/tier2-window.test.ts");
  // In Chrome too: secrets.html in an ordinary tab of the run's.
  const tab = await browser.openTab(`chrome-extension://${EXTENSION_ID}/secrets.html`);
  await Bun.sleep(1500);
  const shows = await documentSeen(tab.page).catch(() => null);
  const inputs = shows?.inputs ?? -1;
  const status = shows?.text.slice(0, 120) ?? "";
  await tab.page.close();
  if (!/^chrome-extension:/.test(tab.page.url()) || inputs !== 0) throw new Error(`secrets.html in an ordinary tab: ${inputs} inputs, "${status}"; unit: ${unit}`);
  return `unit: ${unit}; in Chrome, secrets.html in an ordinary tab drew no field ("${status.replace(/\s+/g, " ")}")`;
});

// ---------------------------------------------------------------------------
// T8. Build and documents

await tcase("T8.1", "Manifest and bundles: permissions exactly activeTab, scripting, storage; optional host <all_urls>; web-accessible exactly allow.html and signin.html with use_dynamic_url; secrets.html not listed; signin.js ≤ 320 KB minified and without the panel; overlay.js without \"Check your email\"; secrets.js holds mountSecretScreen and overlay.js doesn't; secret-fields.test.ts passes and fails when TokenPage is off its list", async () => {
  const problems: string[] = [];
  const permissions = [...(manifest.permissions ?? [])].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(["activeTab", "scripting", "storage"])) problems.push(`permissions ${JSON.stringify(permissions)}`);
  if (JSON.stringify(manifest.optional_host_permissions) !== JSON.stringify(["<all_urls>"])) problems.push(`optional_host_permissions ${JSON.stringify(manifest.optional_host_permissions)}`);
  const resources = (manifest.web_accessible_resources ?? []) as { resources: string[]; use_dynamic_url?: boolean }[];
  const listed = resources.flatMap((entry) => entry.resources).sort();
  if (JSON.stringify(listed) !== JSON.stringify(["allow.html", "signin.html"])) problems.push(`web_accessible_resources list ${JSON.stringify(listed)}`);
  if (!resources.every((entry) => entry.use_dynamic_url === true)) problems.push("not every web-accessible entry uses a dynamic URL");
  const file = (name: string) => Bun.file(join(extensionDir, name));
  const signin = file("signin.js");
  if (!(await signin.exists())) problems.push("no signin.js in the build");
  // React's client alone is about 206 KB minified: the limit keeps the panel (about 800 KB) out of the sign-in page.
  else if (signin.size > 320 * 1024) problems.push(`signin.js is ${Math.round(signin.size / 1024)} KB`);

  const overlay = await file("overlay.js").text();
  if (overlay.includes("Check your email")) problems.push(`overlay.js contains "Check your email"`);
  const secretsJs = file("secrets.js");
  if (!(await secretsJs.exists())) problems.push("no secrets.js in the build");
  else if (!(await secretsJs.text()).includes("mountSecretScreen")) problems.push("secrets.js doesn't hold mountSecretScreen");
  if (overlay.includes("mountSecretScreen")) problems.push("overlay.js holds mountSecretScreen");
  // Which modules the sign-in page bundles, and the manifest and bundles of a fresh build (its unit file).
  const bundles = await unitCase("T8.1", "test/tier2-build.test.ts").catch((error: Error) => `fails: ${error.message}`);
  if (bundles.startsWith("fails")) problems.push(`tier2-build ${bundles}`);
  const source = await unitCase("T8.1", "./test/secret-fields.test.ts", join(here, "../react")).catch((error: Error) => `fails: ${error.message}`);
  if (source.startsWith("fails")) problems.push(`secret-fields.test.ts ${source}`);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `Manifest as listed; signin.js ${Math.round(signin.size / 1024)} KB; overlay.js has neither "Check your email" nor mountSecretScreen; secrets.js holds mountSecretScreen; ${source}`;
});

await tcase("T8.2", "Documents: store/listing.md names signin.html and says keys and tokens are entered in the extension's window; the README says the same under How it works; the privacy page carries the approved sentence; no document says sign-in or key entry happens in the page's own document", async () => await unitCase("T8.2", "test/tier2-documents.test.ts"));

// ---------------------------------------------------------------------------
// T9. A sign-in that ends while a page stays open (tier2-acceptance-addendum.md)
//
// On a second local backend whose access tokens last 30 seconds (CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30), named by
// CRITIQS_SHORT_BACKEND, with the test build pointed at it: its own people, project and Chrome. Without it, not run.

const shortBackend = process.env.CRITIQS_SHORT_BACKEND ?? "";
interface ShortStack {
  where: Awaited<ReturnType<typeof deployment>>;
  dir: string;
  person: Awaited<ReturnType<typeof signInDirectly>>;
  project: string;
  /** How long the backend's access tokens last, read from one it issued. */
  lifetime: number;
}
let shortStack: Promise<ShortStack> | null = null;
/** The short-token backend, its test build, a reviewer (the project's owner) and a project with one comment on the test page. */
function short(): Promise<ShortStack> {
  if (shortBackend === "") throw new NotRun("needs CRITIQS_SHORT_BACKEND, a local backend whose access tokens last 30 seconds (CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30)");
  shortStack ??= (async () => {
    const whereShort = await deployment(shortBackend);
    const dir = join(scratch, "extension-short");
    const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "1", CRITIQS_TEST_HOSTS: "https://*.critiqs.test/*", CRITIQS_BACKEND: shortBackend, CRITIQS_EXTENSION_OUT: dir }, stderr: "inherit" });
    if ((await built.exited) !== 0) throw new Error("The extension didn't build for the short-token backend.");
    const person = await signInDirectly(whereShort, secrets.email(), "Sasha Short");
    const claims = JSON.parse(atob(person.signedIn.accessToken.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { iat: number; exp: number };
    const project = await createProject(person, "Tier 2 short tokens", [site("proto"), site("two")]);
    await postThread(person, project, `${site("proto")}/`, "A comment from before the session ended");
    return { where: whereShort, dir, person, project, lifetime: claims.exp - claims.iat };
  })();
  return shortStack;
}
/** A Chrome with the short-token test build, the reviewer signed in, and Critiqs open on the test page with its pin. */
async function shortPage(stack: ShortStack, signedIn = stack.person.signedIn, on?: Browser): Promise<{ chrome: Browser; open: Open }> {
  const chrome = on ?? (await Browser.launch({ extensionDir: stack.dir, scratch }));
  await seedSession(chrome, stack.where, signedIn);
  await Bun.sleep(1500);
  const open = await opened(`${site("proto")}/`, chrome);
  await open.overlay.waitFor("the comment's pin on the test page", (seen) => seen.pins.length > 0, 20_000);
  return { chrome, open };
}
/** A new reviewer on the short-token backend, with a project of their own on the test page holding one comment. */
async function shortReviewer(stack: ShortStack, name: string): Promise<{ email: string; name: string; person: Awaited<ReturnType<typeof signInDirectly>>; project: string }> {
  const email = secrets.email();
  const person = await signInDirectly(stack.where, email, name);
  const projectId = await createProject(person, `T9 ${name}`, [site("proto")]);
  await postThread(person, projectId, `${site("proto")}/`, `${name}'s comment from before the session ended`);
  return { email, name, person, project: projectId };
}
/** The session ends as time ends it: the test build's worker clock moves just past the session's end. */
async function endSession(chrome: Browser, inMs = 0): Promise<Ended> {
  const ended: Ended = { at: Date.now() + inMs, starts: chrome.workerStarts.length };
  const hook = await chrome.inWorker(async (ms: number) => {
    const test = (globalThis as any).critiqsTest;
    if (typeof test?.session?.expire !== "function") return `the test build's worker exposes ${test === undefined ? "no critiqsTest" : `critiqsTest with ${Object.keys(test).join(", ")}, no session.expire`}`;
    await test.session.expire({ inMs: ms });
    return null;
  }, inMs);
  if (hook !== null) throw new Missing(hook);
  return ended;
}
/** When a session was ended, and how many times the worker had started by then. */
interface Ended {
  at: number;
  starts: number;
}
let whyCount = 0;
/**
 * When no card came after the session ended: what the worker and the tab knew, written to `<id>-why-<n>.json` in the
 * evidence folder, and a summary for the failure. From the worker (the run's privilege, test build): the stored
 * session and its end, the moved clock, the worker's own clock, its starts since the end, and every answer it gave a
 * tab about the sign-in and every sign-in change it told tabs of; from the run: every /auth/ request since the end and
 * its answer; from the content script's world: who the tab believes is signed in, what it heard, and whether its
 * timer still runs.
 */
async function whyNoCard(id: string, chrome: Browser, open: Open, ended: Ended): Promise<string> {
  const since = (at: number) => `${((at - ended.at) / 1000).toFixed(1)} s`;
  const worker = await chrome
    .inWorker(async () => {
      const api = (globalThis as any).chrome;
      const test = (globalThis as any).critiqsTest;
      const entry = Object.entries(await api.storage.local.get(null)).find(([key]) => key.startsWith("session:"))?.[1] as any;
      return {
        stored: entry === undefined ? null : { expiresAt: entry.expiresAt, sessionEndsAt: entry.sessionEndsAt, reviewer: entry.reviewer?.id ?? null, renewalPending: entry.nextRefreshToken !== undefined },
        clock: test?.session?.clock?.() ?? null,
        trace: (await test?.trace?.()) ?? [],
      };
    })
    .catch((error: Error) => ({ error: error.message }) as any);
  const auth = chrome.requests.filter((request) => request.at >= ended.at && /\/auth\//.test(new URL(request.url).pathname)).map((request) => ({ after: since(request.at), path: new URL(request.url).pathname, status: request.status ?? null, failure: request.failure ?? null, from: request.from === "worker" ? "worker" : "tab" }));
  const tab = await open.overlay.evaluate("JSON.stringify(globalThis.critiqsOverlayTest?.state?.() ?? null)").then((answer) => (typeof answer.value === "string" ? JSON.parse(answer.value) : { error: answer.error ?? "no state" }), (error: Error) => ({ error: error.message }));
  const starts = chrome.workerStarts.filter((at) => at > ended.at).map(since);
  const record = { case: id, endedAt: ended.at, scene: await scene(open), worker, workerStartsSinceEnd: starts, auth, tab };
  const file = `${id}-why-${++whyCount}.json`;
  await Bun.write(join(evidence, file), JSON.stringify(record, null, 2));
  const trace = (worker.trace ?? []) as Record<string, any>[];
  const after = trace.filter((event) => event.at >= ended.at);
  const last = (type: string) => after.findLast((event) => event.type === type);
  const lastSession = last("critiqs:session");
  const lastToken = last("critiqs:token");
  const told = after.filter((event) => event.type === "session-changed");
  const heard = ((tab as any).heard ?? []).filter((event: { at: number }) => event.at >= ended.at).map((event: { at: number; type: string }) => `${event.type} at ${since(event.at)}`);
  const clock = worker.clock;
  const stored = worker.stored;
  const parts = [
    stored === null || stored === undefined ? "the worker holds no session" : `the worker holds a session (reviewer ${stored.reviewer}; its end ${clock === null ? "?" : `${((clock.workerNow - stored.sessionEndsAt) / 1000).toFixed(0)} s before the worker's clock`}; access token expires ${since(stored.expiresAt)} after the end${stored.renewalPending ? "; a renewal pending" : ""})`,
    clock === null ? "no clock from the test hook" : `clock moved ${(clock.ahead / 86_400_000).toFixed(1)} days, ${clock.restored ? "restored" : "NOT restored"}`,
    `${starts.length} worker starts since the end${starts.length > 0 ? ` (${starts.join(", ")})` : ""}`,
    lastSession === undefined ? "no critiqs:session answered since the end" : `last critiqs:session answer: ${JSON.stringify(lastSession.answer)} at ${since(lastSession.at)}${lastSession.clockRestored ? "" : " (clock not restored)"}`,
    lastToken === undefined ? "no critiqs:token answered since the end" : `last critiqs:token answer: ${JSON.stringify(lastToken.answer)} at ${since(lastToken.at)}${lastToken.clockRestored ? "" : " (clock not restored)"}`,
    told.length === 0 ? "the worker told tabs of no sign-in change" : `the worker told tabs of a sign-in change at ${told.map((event) => since(event.at)).join(", ")}`,
    heard.length === 0 ? "the tab heard nothing from the worker" : `the tab heard ${heard.join(", ")}`,
    (tab as any).error !== undefined ? `the tab's state: ${(tab as any).error}` : `the tab believes ${(tab as any).reviewer ?? "nobody"} is signed in (its sign-in state: ${(tab as any).signIn ?? "?"}); its timer ${(tab as any).timerRunning ? `runs (last tick ${(((tab as any).now - (tab as any).lastTickAt) / 1000).toFixed(1)} s before)` : "has stopped"}`,
    `${auth.length} /auth/ requests since the end${auth.length > 0 ? ` (${auth.map((request) => `${request.path} ${request.status ?? "no answer"} at ${request.after}`).join("; ")})` : ""}`,
  ];
  return `${parts.join("; ")} (${file})`;
}
const signedInShown = (open: Open) => open.overlay.has({ button: { pattern: "^Signed in as " } });
/** What the person sees on the page, in a few words, for a failure. */
async function scene(open: Open): Promise<string> {
  const seen = await open.overlay.seen().catch(() => null);
  if (seen === null) return "Critiqs can't be read on the page";
  const signingIn = await open.overlay.has({ button: "Signing in…" });
  return `${seen.pins.length} pins, ${seen.mode ?? "no"} mode, ${(await signedInShown(open)) ? "the toolbar shows the person signed in" : "no avatar on the toolbar"}${seen.sidebar === null ? "" : ", the side panel open"}${signingIn ? " showing a disabled Signing in…" : ""}${seen.commentBox === null ? "" : `, a comment box holding "${seen.commentText ?? ""}"`}`;
}
/**
 * After the session ended, watches the tab for up to `limitMs`: when the card shows, and the longest stretch the pins
 * were gone while the toolbar still showed the person signed in.
 */
async function untilCard(open: Open, limitMs: number): Promise<{ cardMs: number | null; droppedMs: number; droppedAt: number | null }> {
  const ended = Date.now();
  let goneSince: number | null = null;
  let droppedMs = 0;
  let droppedAt: number | null = null;
  while (Date.now() - ended < limitMs) {
    if (await cardOf(open).present()) return { cardMs: Date.now() - ended, droppedMs, droppedAt };
    const seen = await open.overlay.seen().catch(() => null);
    if (seen !== null && seen.pins.length === 0 && (await signedInShown(open))) {
      goneSince ??= Date.now();
      droppedAt ??= goneSince - ended;
      droppedMs = Math.max(droppedMs, Date.now() - goneSince);
    } else goneSince = null;
    await Bun.sleep(250);
  }
  return { cardMs: null, droppedMs, droppedAt };
}
/** The card's verdict on T9.1's two conditions, or null when both hold. */
function toldNotDropped(watch: Awaited<ReturnType<typeof untilCard>>, limitMs: number, now: string): string | null {
  const dropped = watch.droppedMs > 5000 ? `the pins vanished ${((watch.droppedAt ?? 0) / 1000).toFixed(0)} s after the session ended and stayed gone ${(watch.droppedMs / 1000).toFixed(1)} s while the toolbar still showed the person signed in` : null;
  if (watch.cardMs === null) return `${limitMs / 1000} s after the sign-in ended no sign-in card showed${dropped === null ? "" : `; ${dropped}`}; now: ${now}`;
  return dropped;
}
/** Signs in again through the card as `email`; the code comes from the short-token backend, shown in the frame. */
async function signInAgain(open: Open, email: string, name: string): Promise<boolean> {
  const card = cardOf(open);
  await card.frame(10_000);
  const signed = await signInThroughFrame(card, email, name);
  secrets.codes.push(signed.code);
  return signed.askedName;
}
/** From now, the first match of `pattern` in Critiqs's text on the page within `limitMs`: its first group, or null. */
function watchText(open: Open, pattern: RegExp, limitMs: number): Promise<string | null> {
  return (async () => {
    const end = Date.now() + limitMs;
    while (Date.now() < end) {
      const found = pattern.exec((await open.overlay.seen().catch(() => null))?.text ?? "");
      if (found !== null) return found[1] ?? found[0];
      await Bun.sleep(100);
    }
    return null;
  })();
}
/** Types a comment on the page's Save button and leaves it unsent, as a draft. */
async function draftOn(open: Open, text: string): Promise<void> {
  const typed = await comment(open.overlay, '[data-critiqs-id="team.save"]', text, { send: false });
  if (typed.textInBox !== text) throw new Error(`The comment box held "${typed.textInBox}" after typing "${text}".`);
}
/**
 * The backend as `email` sees it now: a new sign-in of the run's own, since the short-token backend's tokens last
 * 30 seconds and the ones the run held earlier have expired.
 */
async function asNow(stack: ShortStack, email: string, name: string) {
  return (await signInDirectly(stack.where, email, name)).convex;
}
/** Whether the backend lists a thread whose first message is `text`, in `projectId`, to `email` now. */
async function listed(stack: ShortStack, email: string, name: string, projectId: string, text: string): Promise<boolean> {
  const convex = await asNow(stack, email, name);
  return (await threads(convex, projectId)).some((summary) => firstText(summary) === text);
}

await tcase("T9.1", "Told, not dropped: page open, signed in, a pin showing, the person idle; the session reaches its end 5 s later (critiqsTest.session.expire with inMs, so the tab's own timer has to notice): within 45 s (and, by design, within 10 s of the end, never before it), with no action, the tab shows the card; the pins never vanish for more than 5 s while the interface still shows the person signed in", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const reviewer = await shortReviewer(stack, "Tess Told");
  const { chrome, open } = await shortPage(stack, reviewer.person.signedIn);
  try {
    const lead = 5000;
    const ended = await endSession(chrome, lead);
    const watch = await untilCard(open, 45_000 + lead);
    await run.shoot("T9.1-after-end", shots, open.tab.page);
    const problem = toldNotDropped({ ...watch, cardMs: watch.cardMs === null ? null : watch.cardMs - lead, droppedAt: watch.droppedAt === null ? null : watch.droppedAt - lead }, 45_000, await scene(open));
    if (problem !== null) throw new Error(`${problem}. Why: ${await whyNoCard("T9.1", chrome, open, ended)}`);
    const afterEnd = watch.cardMs! - lead;
    if (afterEnd < -500) throw new Error(`The card showed ${(-afterEnd / 1000).toFixed(1)} s before the session's end, while the sign-in still stood.`);
    if (afterEnd > 10_000) throw new Error(`The card showed ${(afterEnd / 1000).toFixed(1)} s after the session's end; the tab's own timer should bring it within a few seconds. Why: ${await whyNoCard("T9.1", chrome, open, ended)}`);
    return `The card showed ${(afterEnd / 1000).toFixed(1)} s after the session's end (which came 5 s after the clock moved), with no action; pins gone while shown signed in: ${(watch.droppedMs / 1000).toFixed(1)} s at most`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

/** T9.2's actions, each in a fresh page after the session ended and the page's own token fell due. */
const DEAD_CONTROLS: { id: string; what: string; act: (open: Open) => Promise<void> }[] = [
  { id: "a", what: "presses C", act: (open) => open.tab.page.keyboard.press("c") },
  { id: "b", what: "presses M", act: (open) => open.tab.page.keyboard.press("m") },
  { id: "c", what: "clicks the toolbar's Comment button", act: async (open) => void (await open.overlay.click({ button: "Comment mode" }, 3000)) },
  {
    id: "d",
    what: "opens the side panel",
    act: async (open) => {
      // The toolbar's panel button is named after the panel: Project, Comments or Mockup, with any unread count.
      if ((await open.overlay.seen()).sidebar === null) await open.overlay.click({ button: { pattern: "^(Project|Comments|Mockup)(, .*)?$" } }, 3000);
    },
  },
];

/** The moments after the session's end at which T9.2 acts, each in a fresh page, until the card was already up. */
const DEAD_MOMENTS_MS = [0, 2000, 4000, 6000, 8000, 10_000, 15_000, 20_000];

await tcase("T9.2", "Never a dead control: in a fresh page for each, at the session's end and every 2 s after until the card shows, (a) C, (b) M, (c) the toolbar's Comment button, (d) the side panel: each within 5 s works, or shows the card or a working Sign in; none leaves Comment mode on with clicks that do nothing, a signed-in look with no pins, or a disabled Signing in…, for more than 5 s", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const outcomes: string[] = [];
  const problems: string[] = [];
  for (const control of DEAD_CONTROLS) {
    const seenAt: string[] = [];
    for (const moment of DEAD_MOMENTS_MS) {
      const reviewer = await shortReviewer(stack, `Dee Dead ${control.id} ${moment / 1000}`);
      const { chrome, open } = await shortPage(stack, reviewer.person.signedIn);
      let cardAlready = false;
      try {
        // The end comes 3 s after the clock moves, so the first press lands exactly at the end, before the tab's own
        // timer can have brought the card.
        const ended = await endSession(chrome, 3000);
        await Bun.sleep(Math.max(0, ended.at + moment - Date.now()));
        cardAlready = await cardOf(open).present();
        // The keyboard goes to the page, as after the person clicks somewhere on it.
        await open.tab.page.mouse.click(8, 8);
        const label = `(${control.id}) ${control.what} ${(moment / 1000).toFixed(0)} s after the end`;
        const actError = await control.act(open).then(() => null, (error: Error) => error.message.slice(0, 160));
        const acted = Date.now();
        let verdict: string | null = null;
        let signingInSince: number | null = null;
        let droppedSince: number | null = null;
        let droppedMs = 0;
        while (Date.now() - acted < 5000) {
          if (await cardOf(open).present()) {
            verdict ??= `the card ${cardAlready ? "was up" : `showed ${((Date.now() - acted) / 1000).toFixed(1)} s after`}`;
            break;
          }
          if (verdict === null && (await open.overlay.has({ button: "Sign in" }))) verdict = "a Sign in control showed";
          if (await open.overlay.has({ button: "Signing in…" })) signingInSince ??= Date.now();
          else signingInSince = null;
          // A signed-in look with no pins (Mockup mode hides pins by itself).
          const seen = await open.overlay.seen().catch(() => null);
          if (seen !== null && seen.pins.length === 0 && seen.mode !== "mockup" && (await signedInShown(open))) {
            droppedSince ??= Date.now();
            droppedMs = Date.now() - droppedSince;
          } else droppedSince = null;
          await Bun.sleep(250);
        }
        if (moment === 0 || !cardAlready) await run.shoot(`T9.2${control.id}-${moment / 1000}s`, shots, open.tab.page);
        if (verdict === "a Sign in control showed") {
          // A Sign in control has to work: it shows the card.
          await open.overlay.click({ button: "Sign in" }, 2000).catch(() => undefined);
          const card = await waitUntil("the card after Sign in", () => cardOf(open).present(), 5000).then(() => true, () => false);
          if (!card) verdict = null;
        }
        const problem: string[] = [];
        if (actError !== null && verdict === null) problem.push(`the action failed: ${actError}`);
        if (verdict === null) {
          const seen = await open.overlay.seen();
          if (seen.mode === "comment") {
            // Works: Comment mode with a comment box for the element clicked, while signed in.
            await open.overlay.pick('[data-critiqs-id="team.save"]').catch(() => undefined);
            const box = await open.overlay.waitFor("a comment box", (now) => now.commentBox !== null, 3000).then(() => true, () => false);
            if (box && (await signedInShown(open)) && seen.pins.length > 0) verdict = "Comment mode works";
            else problem.push(`Comment mode is on, clicking the Save button opened ${box ? "a box" : "nothing"}, and no card showed`);
          } else if (seen.mode === "mockup" && seen.mockupPanel !== null && (await signedInShown(open)) && droppedMs < 5000) verdict = "Mockup mode works";
          else if (control.id === "d" && seen.sidebar !== null && seen.pins.length > 0 && signingInSince === null) verdict = "the side panel works";
          if (verdict === null && problem.length === 0) problem.push(signingInSince !== null && Date.now() - signingInSince >= 5000 ? "the side panel shows a disabled Signing in… for more than 5 s and no card" : "within 5 s nothing worked and no card or Sign in showed");
        }
        if (droppedMs >= 5000) problem.push(`the toolbar showed the person signed in with no pins for ${(droppedMs / 1000).toFixed(1)} s`);
        if (problem.length > 0) problems.push(`${label}: ${problem.join("; ")} (${await scene(open)}). Why: ${await whyNoCard(`T9.2${control.id}-${moment / 1000}s`, chrome, open, ended)}`);
        else seenAt.push(`${(moment / 1000).toFixed(0)} s: ${verdict}`);
      } finally {
        run.page = null;
        await chrome.close();
      }
      // The card was already up when the person acted: later moments are the same.
      if (cardAlready) break;
    }
    outcomes.push(`(${control.id}) ${control.what}: ${seenAt.join(", ")}`);
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
  return outcomes.join("; ");
});

await tcase("T9.3", "Back without a reload: the session ends, the card shows; the same reviewer signs in again there: within 5 s the pins are back, the side panel lists the comments, and a new comment saves (the backend lists it); the mode Critiqs comes back in is recorded", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const reviewer = await shortReviewer(stack, "Bea Back");
  const { chrome, open } = await shortPage(stack, reviewer.person.signedIn);
  try {
    await open.tab.page.keyboard.press("c");
    const modeBefore = (await open.overlay.waitFor("Comment mode", (seen) => seen.mode === "comment", 5000).catch(() => open.overlay.seen())).mode;
    const ended = await endSession(chrome);
    const watch = await untilCard(open, 45_000);
    if (watch.cardMs === null) throw new Error(`45 s after the sign-in ended no sign-in card showed to sign in again in; now: ${await scene(open)}. Why: ${await whyNoCard("T9.3", chrome, open, ended)}`);
    await signInAgain(open, reviewer.email, reviewer.name);
    const signedAt = Date.now();
    const back = await open.overlay.waitFor("the pins back", (seen) => seen.pins.length > 0, 5000).then(() => true, () => false);
    await run.shoot("T9.3-back", shots, open.tab.page);
    if (!back) throw new Error(`5 s after signing in again the pins aren't back: ${await scene(open)}`);
    const pinsMs = Date.now() - signedAt;
    const modeAfter = (await open.overlay.seen()).mode;
    if ((await open.overlay.seen()).mode !== "comment") await open.tab.page.keyboard.press("c");
    // The side panel, opened with its toolbar button if it isn't open.
    if ((await open.overlay.seen()).sidebar === null) await open.overlay.click({ button: { pattern: "^(Project|Comments|Mockup)(, .*)?$" } }, 3000);
    const listedNow = await open.overlay.waitFor("the side panel listing the comments", (seen) => seen.sidebar !== null && seen.text.includes(`${reviewer.name}'s comment from before the session ended`), 5000).then(() => true, () => false);
    if (!listedNow) throw new Error(`After signing in again the side panel doesn't list the comments: ${await scene(open)}`);
    const text = `Saved after signing in again ${secrets.run}`;
    await comment(open.overlay, '[data-critiqs-id="team.save"]', text);
    await savedThread(await asNow(stack, reviewer.email, reviewer.name), reviewer.project, text);
    return `Card ${(watch.cardMs / 1000).toFixed(1)} s after the end; signed in again in it; pins back ${(pinsMs / 1000).toFixed(1)} s after; the side panel lists the comments; a new comment saved (the backend lists it). Mode before the end: ${modeBefore}; Critiqs came back in ${modeAfter} mode${modeAfter === modeBefore ? "" : " (note: not the mode the person was in)"}`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

await tcase("T9.4", "The draft survives: a comment typed on an element and not sent; the session ends; the same reviewer signs in again in the card: the element's comment box holds exactly that text again (at once, or after the key the interface names), and sending it saves it; between the end and the send the backend received no comment", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const reviewer = await shortReviewer(stack, "Dora Draft");
  const { chrome, open } = await shortPage(stack, reviewer.person.signedIn);
  try {
    const text = `Half-written before the end ${secrets.run}`;
    await draftOn(open, text);
    const ended = await endSession(chrome);
    const watch = await untilCard(open, 45_000);
    if (watch.cardMs === null) throw new Error(`45 s after the sign-in ended no sign-in card showed to sign in again in; now: ${await scene(open)}. Why: ${await whyNoCard("T9.4", chrome, open, ended)}`);
    if (await listed(stack, reviewer.email, reviewer.name, reviewer.project, text)) throw new Error("The backend received the unsent comment after the session ended.");
    // The interface names the key that brings the draft back, in a message that lasts a few seconds: watched from the
    // start of the sign-in, so nothing the sign-in waits for uses it up.
    const naming = watchText(open, /Press (\S+) to go back to it/, 20_000);
    await signInAgain(open, reviewer.email, reviewer.name);
    await open.overlay.waitFor("the pins back", (seen) => seen.pins.length > 0, 5000).catch(() => undefined);
    const shown = await open.overlay.seen();
    const named = shown.commentBox === null ? await naming : null;
    if (shown.commentBox === null && named === null) throw new Error(`After signing in again as the same reviewer, no comment box shows and the interface named no key to bring the draft back (${await scene(open)})`);
    if (named !== null) await open.tab.page.keyboard.press(named.toLowerCase());
    const back = await open.overlay.waitFor("the comment box", (seen) => seen.commentBox !== null, 3000).catch(() => open.overlay.seen());
    await run.shoot("T9.4-draft", shots, open.tab.page);
    if (back.commentText !== text) throw new Error(`After signing in again as the same reviewer${named === null ? "" : ` and pressing ${named}, the key the interface named`}, ${back.commentBox === null ? "no comment box opened" : `the comment box holds "${back.commentText ?? ""}"`}, not the text typed before the session ended (${await scene(open)})`);
    if (await listed(stack, reviewer.email, reviewer.name, reviewer.project, text)) throw new Error("The backend received the comment before the person sent it.");
    await open.tab.page.keyboard.press("Control+Enter");
    await savedThread(await asNow(stack, reviewer.email, reviewer.name), reviewer.project, text);
    return `The draft came back for the same reviewer${named === null ? " at once" : ` after ${named}, the key the interface named ("Press ${named} to go back to it")`}, exactly as typed; sent, it saved; the backend had received nothing before the send`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

await tcase("T9.5", "Not someone else's draft: as T9.4, but a different reviewer signs in again in the card: the first reviewer's draft isn't shown to them and isn't sent", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const first = await shortReviewer(stack, "Fay First");
  // The second reviewer reaches the first one's project, as an admin of their organization: the page shows them the
  // same project, so a draft carried across would show.
  const secondEmail = secrets.email();
  const organization = ((await first.person.convex.query(api.organizations.mine, {})) as { id: string }[])[0]!;
  await first.person.convex.mutation(api.organizations.invite, { organizationId: organization.id as never, email: secondEmail, role: "admin" } as never);
  await (await signInDirectly(stack.where, secondEmail, "Sol Second")).convex.mutation(api.users.sync, {});
  const { chrome, open } = await shortPage(stack, first.person.signedIn);
  try {
    const text = `Fay's unsent words ${secrets.run}`;
    await draftOn(open, text);
    const ended = await endSession(chrome);
    const watch = await untilCard(open, 45_000);
    if (watch.cardMs === null) throw new Error(`45 s after the sign-in ended no sign-in card showed to sign in again in; now: ${await scene(open)}. Why: ${await whyNoCard("T9.5", chrome, open, ended)}`);
    await signInAgain(open, secondEmail, "Sol Second");
    await signedInOnPage(open, "the second reviewer signed in", 10_000);
    // The case can tell only if the second reviewer is shown the same project, where a carried draft would show.
    const sameProject = await open.overlay.waitFor("the first reviewer's project's pins", (seen) => seen.pins.length > 0, 10_000).then(() => true, () => false);
    if (!sameProject) throw new Error(`The second reviewer isn't shown the first reviewer's project, so the case can't tell (${await scene(open)})`);
    const shown = await open.overlay.seen();
    if (shown.commentBox === null) await open.tab.page.keyboard.press("c");
    await Bun.sleep(1500);
    const after = await open.overlay.seen();
    await run.shoot("T9.5-other", shots, open.tab.page);
    const problems: string[] = [];
    if (shown.text.includes(text) || after.text.includes(text) || after.commentText === text) problems.push(`the second reviewer is shown the first reviewer's unsent comment ("${after.commentText ?? text}")`);
    await open.tab.page.keyboard.press("Control+Enter").catch(() => undefined);
    await Bun.sleep(2000);
    if (await listed(stack, first.email, first.name, first.project, text)) problems.push("the first reviewer's unsent comment was sent");
    if (problems.length > 0) throw new Error(`${problems.join("; ")} (${await scene(open)})`);
    return `A different reviewer signed in in the card: the first reviewer's draft wasn't shown (${after.commentBox === null ? "C opened no comment box" : `the comment box holds "${after.commentText ?? ""}"`}) and the backend lists no such comment`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

/** Ends the session on the backend, as signing out on another device does: this browser isn't told. */
async function revoke(stack: ShortStack, chrome: Browser): Promise<void> {
  const tokens = await chrome.inWorker(async () => {
    const entry = Object.entries(await (globalThis as any).chrome.storage.local.get(null)).find(([key]) => key.startsWith("session:"))?.[1] as any;
    return [entry?.refreshToken, entry?.nextRefreshToken].filter((token): token is string => typeof token === "string");
  });
  if (tokens.length === 0) throw new Missing("the extension holds no session to end on the backend");
  // The stored refresh token, or the replacement a renewal under way may already have switched the service to.
  // As the extension itself, whose origin the session belongs to.
  const asExtension = (input: URL, init: RequestInit) => fetch(input, { ...init, headers: { ...(init.headers as Record<string, string>), Origin: `chrome-extension://${EXTENSION_ID}` } });
  for (const token of tokens) if (await panelSignIn(stack.where.signInUrl, { fetch: asExtension }).signOut(token)) return;
  throw new Missing(`the backend didn't end the session (tried ${tokens.length} refresh tokens the extension held)`);
}

await tcase("T9.9", "Refused, never silent: signed in with a comment box open, the session is revoked on the backend (not on this browser); the person sends the comment, and the service refuses the tab's token: within 5 s the card shows, nothing was saved, and after the same reviewer signs in the comment's text is back (T9.4's rule)", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const reviewer = await shortReviewer(stack, "Remy Refused");
  const { chrome, open } = await shortPage(stack, reviewer.person.signedIn);
  try {
    const text = `Sent after the session was ended elsewhere ${secrets.run}`;
    await draftOn(open, text);
    const ended: Ended = { at: Date.now(), starts: chrome.workerStarts.length };
    await revoke(stack, chrome);
    // The person sends it. The tab's token is refused when it next asks the service for one (for the send itself, or
    // when its token falls due): from then, the card within 5 s.
    const sent = Date.now();
    await open.tab.page.keyboard.press("Control+Enter");
    const refusal = () => chrome.requests.find((request) => request.at >= ended.at && request.from === "worker" && new URL(request.url).pathname === "/auth/refresh" && request.status === 401);
    const refusedAt = await waitUntil("the service refusing the tab's token", async () => refusal() !== undefined, 40_000).then(() => refusal()!.at, () => null);
    if (refusedAt === null) throw new Missing(`in 40 s after the send the service never refused the tab's token (${await scene(open)})`);
    const card = await waitUntil("the card after the refusal", () => cardOf(open).present(), Math.max(0, refusedAt + 5000 - Date.now())).then(() => Date.now() - refusedAt, () => null);
    await run.shoot("T9.9-after-send", shots, open.tab.page);
    if (card === null) throw new Error(`5 s after the service refused the tab's token (${((refusedAt - sent) / 1000).toFixed(1)} s after the person sent the comment), no sign-in card showed: ${await scene(open)}. Why: ${await whyNoCard("T9.9", chrome, open, ended)}`);
    await Bun.sleep(1500);
    if (await listed(stack, reviewer.email, reviewer.name, reviewer.project, text)) throw new Error("The comment was saved for a session that had ended.");
    const naming = watchText(open, /Press (\S+) to go back to it/, 20_000);
    await signInAgain(open, reviewer.email, reviewer.name);
    await open.overlay.waitFor("the pins back", (seen) => seen.pins.length > 0, 5000).catch(() => undefined);
    const shown = await open.overlay.seen();
    const named = shown.commentBox === null ? await naming : null;
    if (shown.commentBox === null && named === null) throw new Error(`After signing in again, no comment box shows and the interface named no key to bring the comment back (${await scene(open)})`);
    if (named !== null) await open.tab.page.keyboard.press(named.toLowerCase());
    const back = await open.overlay.waitFor("the comment box", (seen) => seen.commentBox !== null, 3000).catch(() => open.overlay.seen());
    if (back.commentText !== text) throw new Error(`After signing in again${named === null ? "" : ` and pressing ${named}`}, ${back.commentBox === null ? "no comment box opened" : `the comment box holds "${back.commentText ?? ""}"`}, not the comment that was refused`);
    // On a backend whose tokens outlive the worker's 60 s renewal margin (the main one, 15 minutes), a plain request
    // for a token never renews a fresh one: on the 30-second backend above, every request renews, so this tells
    // "renews when the token is refused or due" apart from "always renews".
    const plain = await freshBrowser();
    let plainRenewals = -1;
    try {
      const person = await signInDirectly(where, secrets.email(), "Pat Plain");
      await createProject(person, "T9.9 plain renewals", [site("proto")]);
      await seedSession(plain, where, person.signedIn);
      await Bun.sleep(1500);
      const since = Date.now();
      const page = await opened(`${site("proto")}/`, plain);
      await page.tab.page.keyboard.press("c");
      await Bun.sleep(20_000);
      plainRenewals = plain.requests.filter((request) => request.at >= since && request.from === "worker" && new URL(request.url).pathname === "/auth/refresh").length;
    } finally {
      run.page = open.tab.page;
      await plain.close();
    }
    if (plainRenewals !== 0) throw new Error(`On the 15-minute backend the worker renewed a fresh token ${plainRenewals} times for plain requests (page load, C, 20 s): it renews always, not only when refused or due.`);
    return `The service refused the tab's token ${((refusedAt - sent) / 1000).toFixed(1)} s after the person sent the comment, and the card showed ${(card / 1000).toFixed(1)} s after that; nothing was saved; on the 15-minute backend a fresh token wasn't renewed for plain requests (0 renewals in 20 s); after signing in again${named === null ? "" : ` and pressing ${named}`}, the comment's text was back`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

/**
 * T9.10's fault: a proxy in front of the short-token backend, which the run makes refuse connections or answer 500,
 * and a test build pointed at it.
 */
let faulty: Promise<{ proxy: Awaited<ReturnType<typeof startFaultProxy>>; dir: string; where: Awaited<ReturnType<typeof deployment>> }> | null = null;
function faultStack(stack: ShortStack) {
  faulty ??= (async () => {
    const proxy = await startFaultProxy(shortBackend, stack.where.site);
    process.once("exit", () => proxy.stop());
    const dir = join(scratch, "extension-fault");
    const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "1", CRITIQS_TEST_HOSTS: "https://*.critiqs.test/*", CRITIQS_BACKEND: proxy.url, CRITIQS_EXTENSION_OUT: dir }, stderr: "inherit" });
    if ((await built.exited) !== 0) throw new Error("The extension didn't build for the fault proxy.");
    return { proxy, dir, where: await deployment(proxy.url) };
  })();
  return faulty;
}
const WAKE_CONTROLS: { id: string; what: string; act: (open: Open) => Promise<unknown> }[] = [
  { id: "C", what: "presses C", act: (open) => open.tab.page.keyboard.press("c") },
  { id: "M", what: "presses M", act: (open) => open.tab.page.keyboard.press("m") },
  { id: "Comment", what: "clicks the toolbar's Comment button", act: (open) => open.overlay.click({ button: "Comment mode" }, 3000) },
];
const UNREACHABLE_WORDS = /Critiqs can't reach its service/;

await tcase("T9.10", "A temporary fault is never a sign-out, with the worker stopped first: signed in with a pin, the worker stopped, the service unreachable (and in a second run answering 500); C, M, then the toolbar's Comment button (a fresh page each) wake the worker: each time the page says Critiqs can't reach its service and is trying again, no sign-in card, the stored sign-in kept; the service back, touching nothing: within 15 s the words go, the pins are back, a new comment saves. The same with the worker running when the fault starts", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const { proxy, dir, where: through } = await faultStack(stack);
  const runs: { fault: Exclude<FaultMode, "up">; control: (typeof WAKE_CONTROLS)[number]; stopped: boolean }[] = [];
  for (const fault of ["down", "500"] as const) {
    for (const control of WAKE_CONTROLS) runs.push({ fault, control, stopped: true });
    runs.push({ fault, control: WAKE_CONTROLS[0]!, stopped: false });
  }
  const outcomes: string[] = [];
  const problems: string[] = [];
  for (const each of runs) {
    const label = `${each.fault === "down" ? "unreachable" : "500"}, worker ${each.stopped ? "stopped" : "running"}, ${each.control.what}`;
    const reviewer = await shortReviewer(stack, `Fae Fault ${each.fault} ${each.control.id} ${each.stopped ? "s" : "r"}`);
    const chrome = await Browser.launch({ extensionDir: dir, scratch });
    try {
      await seedSession(chrome, through, reviewer.person.signedIn);
      await Bun.sleep(1500);
      const open = await opened(`${site("proto")}/`, chrome);
      await open.overlay.waitFor("the comment's pin on the test page", (seen) => seen.pins.length > 0, 20_000);
      const ended: Ended = { at: Date.now(), starts: chrome.workerStarts.length };
      if (each.stopped) {
        await chrome.stopWorker();
        if (await chrome.workerRunning()) throw new Error("DevTools couldn't stop the worker.");
      }
      await proxy.set(each.fault);
      await open.tab.page.mouse.click(8, 8);
      await each.control.act(open).catch(() => undefined);
      // The page says it can't reach the service once it next needs the worker (at the latest, when its token falls due).
      let said: number | null = null;
      let card = false;
      const faultAt = Date.now();
      while (Date.now() - faultAt < 45_000 && said === null && !card) {
        if (await cardOf(open).present()) card = true;
        else if (UNREACHABLE_WORDS.test((await open.overlay.seen().catch(() => null))?.text ?? "")) said = Date.now() - faultAt;
        else await Bun.sleep(250);
      }
      // A little longer, to see no card follows the words.
      if (!card) for (let i = 0; i < 8 && !card; i++) (await cardOf(open).present()) ? (card = true) : await Bun.sleep(250);
      await run.shoot(`T9.10-${each.fault}-${each.control.id}-${each.stopped ? "stopped" : "running"}`, shots, open.tab.page);
      const keptSession = (await storedSession(chrome, through).catch(() => null)) !== null;
      const problem: string[] = [];
      if (card) problem.push(`the sign-in card showed for a person whose sign-in is good (${await scene(open)})`);
      if (said === null && !card) problem.push(`in 45 s the page never said Critiqs can't reach its service (${await scene(open)})`);
      if (!keptSession) problem.push("the stored sign-in was cleared");
      // The service back; the person touches nothing.
      await proxy.set("up");
      const backAt = Date.now();
      const recovered = await waitUntil("the words gone and the pins back", async () => {
        const seen = await open.overlay.seen().catch(() => null);
        return seen !== null && !UNREACHABLE_WORDS.test(seen.text) && (seen.pins.length > 0 || seen.mode === "mockup") && !(await cardOf(open).present());
      }, 15_000).then(() => Date.now() - backAt, () => null);
      if (recovered === null) problem.push(`15 s after the service came back: ${await scene(open)}`);
      else {
        // Mockup mode hides pins by itself: back to Browse to see them, then a new comment.
        if ((await open.overlay.seen()).mode === "mockup") await open.tab.page.keyboard.press("v");
        await open.tab.page.keyboard.press("Escape").catch(() => undefined);
        const text = `Saved after the fault ${each.fault} ${each.control.id} ${secrets.run}`;
        const saved = await comment(open.overlay, '[data-critiqs-id="team.save"]', text)
          .then(async () => await savedThread(await asNow(stack, reviewer.email, reviewer.name), reviewer.project, text))
          .then(() => null, (error: Error) => error.message.slice(0, 160));
        if (saved !== null) problem.push(`a new comment didn't save after the service came back (${saved})`);
      }
      if (problem.length > 0) problems.push(`${label}: ${problem.join("; ")}. Why: ${await whyNoCard(`T9.10-${each.fault}-${each.control.id}`, chrome, open, ended)}`);
      else outcomes.push(`${label}: the words ${((said ?? 0) / 1000).toFixed(1)} s into the fault, no card, sign-in kept; ${((recovered ?? 0) / 1000).toFixed(1)} s after it ended the words went and the pins were back; a new comment saved`);
    } finally {
      await proxy.set("up");
      run.page = null;
      await chrome.close();
    }
  }
  if (problems.length > 0) throw new Error(problems.join(" | "));
  return outcomes.join("; ");
});

/** A React error the page's console logged: a render loop is error #185 ("Maximum update depth exceeded"). */
const REACT_ERROR = /Minified React error|Maximum update depth|React error|Warning: Cannot update|Too many re-renders|#185/;

await tcase("T9.15", "No render loop, and a comment saves after a fault: the worker stopped then the Comment button, and the worker running then C, each with 500 and 503, three times each (12 runs): no React error in the page's console; after recovery a new comment saves within 15 s with its pin and thread; nothing stays on Saving…", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const { proxy, dir, where: through } = await faultStack(stack);
  const runs: { status: 500 | 503; stopped: boolean; n: number }[] = [];
  for (const status of [500, 503] as const) for (const stopped of [true, false]) for (let n = 1; n <= 3; n++) runs.push({ status, stopped, n });
  const outcomes: string[] = [];
  const problems: string[] = [];
  for (const each of runs) {
    const label = `${each.status}, worker ${each.stopped ? "stopped, then the Comment button" : "running, then C"}, run ${each.n}`;
    const reviewer = await shortReviewer(stack, `Lou Loop ${each.status} ${each.stopped ? "s" : "r"} ${each.n}`);
    const chrome = await Browser.launch({ extensionDir: dir, scratch });
    try {
      await seedSession(chrome, through, reviewer.person.signedIn);
      await Bun.sleep(1500);
      const open = await opened(`${site("proto")}/`, chrome);
      await open.overlay.waitFor("the comment's pin on the test page", (seen) => seen.pins.length > 0, 20_000);
      const ended: Ended = { at: Date.now(), starts: chrome.workerStarts.length };
      if (each.stopped) await chrome.stopWorker();
      await proxy.set({ status: each.status, body: each.status === 500 ? "Internal error" : "Unavailable" });
      await open.tab.page.mouse.click(8, 8);
      if (each.stopped) await open.overlay.click({ button: "Comment mode" }, 3000).catch(() => undefined);
      else await open.tab.page.keyboard.press("c");
      // The fault for 50 s: the words come when the page next needs the worker. The page is read every quarter
      // second throughout, as the re-check did, so its timing matches.
      const watch = async (ms: number) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          await open.overlay.seen().catch(() => null);
          await cardOf(open).present().catch(() => false);
          await signedInShown(open).catch(() => false);
          await open.overlay.has({ button: "Signing in…" }).catch(() => false);
          await Bun.sleep(250);
        }
      };
      await watch(50_000);
      await proxy.set("up");
      const back = await waitUntil("the words gone and the pins back", async () => {
        const seen = await open.overlay.seen().catch(() => null);
        return seen !== null && !UNREACHABLE_WORDS.test(seen.text) && (seen.pins.length > 0 || seen.mode !== "browse");
      }, 30_000).then(() => true, () => false);
      // As in the re-check: a while later, a new comment (Escape first, then Comment mode, an element, the text, send).
      await watch(40_000);
      await open.tab.page.keyboard.press("Escape");
      await Bun.sleep(300);
      const text = `Saved after a ${each.status} ${each.stopped ? "s" : "r"}${each.n} ${secrets.run}`;
      const before = (await open.overlay.seen()).pins.length;
      let saved: string | null = null;
      const sentAt = Date.now();
      try {
        await commentMode(open.overlay);
        await open.overlay.pick('[data-critiqs-id="team.save"]');
        await open.overlay.waitFor("the comment box", (seen) => seen.commentBox !== null, 5000);
        await open.tab.page.keyboard.type(text);
        await open.tab.page.keyboard.press("Control+Enter");
        await open.overlay.waitFor("the new pin and its thread", (seen) => seen.pins.length > before && seen.threadWindow !== null, 15_000);
        await savedThread(await asNow(stack, reviewer.email, reviewer.name), reviewer.project, text, 5000);
      } catch (error) {
        saved = (error as Error).message.slice(0, 200);
      }
      const saving = /Saving…/.test((await open.overlay.seen().catch(() => null))?.text ?? "");
      const reactErrors = chrome.consoleErrors.filter((entry) => entry.at >= ended.at && REACT_ERROR.test(entry.text));
      await run.shoot(`T9.15-${each.status}-${each.stopped ? "stopped" : "running"}-${each.n}`, shots, open.tab.page);
      if (reactErrors.length > 0) await Bun.write(join(evidence, `T9.15-${each.status}-${each.stopped ? "stopped" : "running"}-${each.n}-console.txt`), chrome.consoleErrors.map((entry) => `${new Date(entry.at).toISOString()} ${entry.text}`).join("\n\n"));
      const problem: string[] = [];
      if (!back) problem.push(`30 s after the service came back the page wasn't back (${await scene(open)})`);
      if (reactErrors.length > 0) problem.push(`${reactErrors.length} React errors in the console ("${reactErrors[0]!.text.slice(0, 140)}")`);
      if (saved !== null) problem.push(`the new comment didn't save with its pin and thread within 15 s: ${saved}`);
      if (saving) problem.push("the comment box still says Saving…");
      if (problem.length > 0) problems.push(`${label}: ${problem.join("; ")}`);
      else outcomes.push(`${label}: no React error; saved ${((Date.now() - sentAt) / 1000).toFixed(1)} s after sending`);
    } finally {
      await proxy.set("up");
      run.page = null;
      await chrome.close();
    }
  }
  // The loop's cause, in the package's own test: the toolbar re-measured (and set state) on every render while a
  // comment was being written, since the rect it avoids is a new object each time.
  const unit = await unitCase("T9.15", "./test/beside-sidebar.test.tsx", join(here, "../react")).catch((error: Error) => `fails: ${error.message}`);
  if (unit.startsWith("fails")) problems.push(`the toolbar's unit test ${unit}`);
  if (problems.length > 0) throw new Error(`${problems.length} problems in ${runs.length} runs and the unit test: ${problems.join(" | ")}`);
  return `${runs.length} of ${runs.length} runs: ${outcomes.join("; ")}; ${unit}`;
});

/** A page signed in through the fault proxy, with its pin, in a Chrome of its own; the person who owns it. */
async function faultPage(stack: ShortStack, name: string) {
  const { dir, where: through } = await faultStack(stack);
  const reviewer = await shortReviewer(stack, name);
  const chrome = await Browser.launch({ extensionDir: dir, scratch });
  await seedSession(chrome, through, reviewer.person.signedIn);
  await Bun.sleep(1500);
  const open = await opened(`${site("proto")}/`, chrome);
  await open.overlay.waitFor("the comment's pin on the test page", (seen) => seen.pins.length > 0, 20_000);
  return { chrome, open, reviewer, through };
}
/** Watches up to `limitMs`: the card (a failure here), or the words. */
async function wordsOrCard(open: Open, limitMs: number): Promise<{ words: number | null; card: boolean }> {
  const start = Date.now();
  while (Date.now() - start < limitMs) {
    if (await cardOf(open).present()) return { words: null, card: true };
    if (UNREACHABLE_WORDS.test((await open.overlay.seen().catch(() => null))?.text ?? "")) return { words: Date.now() - start, card: false };
    await Bun.sleep(250);
  }
  return { words: null, card: false };
}
const PROXY_PAGE = "<!doctype html><html><head><title>Authorization Required</title></head><body><h1>Authorization Required</h1><p>Company proxy: sign in to continue.</p></body></html>";

await tcase("T9.14", "The same in Chrome: a proxy answers the renewal with 401 and an HTML page, then with an empty 401: no card, the sign-in kept, the words, and after the proxy goes the page is back within 30 s and a comment saves; the settings answered 403 and 404 with the worker stopped first: the words, a retry, back within 30 s of the service answering; then the real refusal (the session ended on the backend): the card", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const { proxy } = await faultStack(stack);
  const faults: { label: string; answer: FaultMode; stopped: boolean }[] = [
    { label: "the renewal answered 401 with an HTML page", answer: { status: 401, body: PROXY_PAGE, headers: { "Content-Type": "text/html" }, paths: /^\/auth\// }, stopped: false },
    { label: "the renewal answered an empty 401", answer: { status: 401, body: "", paths: /^\/auth\// }, stopped: false },
    { label: "the settings answered 403, worker stopped", answer: { status: 403, body: "<html><body>Forbidden</body></html>", headers: { "Content-Type": "text/html" }, paths: /^\/critiqs\/config$/ }, stopped: true },
    { label: "the settings answered 404, worker stopped", answer: { status: 404, body: "<html><body>Not Found</body></html>", headers: { "Content-Type": "text/html" }, paths: /^\/critiqs\/config$/ }, stopped: true },
  ];
  const outcomes: string[] = [];
  const problems: string[] = [];
  for (const fault of faults) {
    const { chrome, open, reviewer, through } = await faultPage(stack, `Pia Proxy ${faults.indexOf(fault) + 1}`);
    try {
      const ended: Ended = { at: Date.now(), starts: chrome.workerStarts.length };
      if (fault.stopped) await chrome.stopWorker();
      await proxy.set(fault.answer);
      // The page's token falls due, the worker renews (or, stopped, starts and reads its settings).
      const seen = await wordsOrCard(open, 45_000);
      await run.shoot(`T9.14-${faults.indexOf(fault) + 1}`, shots, open.tab.page);
      const keptSession = (await storedSession(chrome, through).catch(() => null)) !== null;
      // The retry the page makes by itself while the fault lasts: it asks the worker again (the worker's trace), and
      // the worker reads its settings again (Chrome may answer that from its cache, so the proxy needn't hear it).
      const askedNow = async () => ((await chrome.inWorker(async () => (await (globalThis as any).critiqsTest?.trace?.()) ?? []).catch(() => [])) as { at: number; type: string }[]).filter((event) => event.at >= ended.at && event.type === "critiqs:token").length;
      // The page's own retry comes 5 s after the words, so it is counted a little into the fault.
      if (fault.stopped && seen.words !== null) await waitUntil("the page asking again", async () => (await askedNow()) >= 2, 12_000).catch(() => undefined);
      const asked = await askedNow();
      await proxy.set("up");
      const backAt = Date.now();
      const back = await waitUntil("the page back", async () => {
        const now = await open.overlay.seen().catch(() => null);
        return now !== null && !UNREACHABLE_WORDS.test(now.text) && now.pins.length > 0 && !(await cardOf(open).present());
      }, 30_000).then(() => Date.now() - backAt, () => null);
      const problem: string[] = [];
      if (seen.card) problem.push(`the sign-in card showed for a person whose sign-in is good (${await scene(open)})`);
      if (!seen.card && seen.words === null) problem.push(`in 45 s the page never said Critiqs can't reach its service (${await scene(open)})`);
      if (!keptSession) problem.push("the stored sign-in was cleared");
      if (fault.stopped && asked < 2) problem.push(`the page asked the worker for a token ${asked} times during the fault: no retry`);
      if (back === null) problem.push(`30 s after the proxy went, the page wasn't back (${await scene(open)})`);
      else {
        const text = `Saved after ${fault.label} ${secrets.run}`;
        const saved = await comment(open.overlay, '[data-critiqs-id="team.save"]', text)
          .then(async () => await savedThread(await asNow(stack, reviewer.email, reviewer.name), reviewer.project, text))
          .then(() => null, (error: Error) => error.message.slice(0, 160));
        if (saved !== null) problem.push(`a comment didn't save after: ${saved}`);
      }
      if (problem.length > 0) problems.push(`${fault.label}: ${problem.join("; ")}. Why: ${await whyNoCard(`T9.14-${faults.indexOf(fault) + 1}`, chrome, open, ended)}`);
      else outcomes.push(`${fault.label}: the words ${(seen.words! / 1000).toFixed(1)} s in, no card, sign-in kept${fault.stopped ? `, the page asked again ${asked - 1} times` : ""}; back ${(back! / 1000).toFixed(1)} s after the proxy went; a comment saved`);
    } finally {
      await proxy.set("up");
      run.page = null;
      await chrome.close();
    }
  }
  // The service's own refusal: the session ended on the backend. The card, and the sign-in cleared.
  const { chrome, open, through } = await faultPage(stack, "Pia Proxy refused");
  try {
    await revoke(stack, chrome);
    const seen = await wordsOrCard(open, 45_000);
    await run.shoot("T9.14-refused", shots, open.tab.page);
    if (!seen.card) problems.push(`the real refusal: no sign-in card in 45 s (${await scene(open)})`);
    else if ((await storedSession(chrome, through).catch(() => null)) !== null) problems.push("the real refusal: the card showed, but the stored sign-in stayed");
    else outcomes.push("the real refusal (the session ended on the backend): the card, the sign-in cleared");
  } finally {
    run.page = null;
    await chrome.close();
  }
  if (problems.length > 0) throw new Error(problems.join(" | "));
  return outcomes.join("; ");
});

await tcase("T9.16", "A rate limit's wait is kept: the service answers 429 with Retry-After: 20; the worker's next request to it comes no sooner than 20 s later and no later than 30 s; then at once, as the page comes back from that, with Retry-After: 100000, no later than the cap the README names (2 minutes); once the service answers, the page is back (pins, no words); the settings rate-limited as the page reloads: the words, then back; and it never says it can't find the project or reach its backend", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const { proxy } = await faultStack(stack);
  const toService = (since: number) => proxy.heard.filter((request) => request.at > since && /^\/(auth\/|critiqs\/config$)/.test(request.path));
  const results: string[] = [];
  const { chrome, open } = await faultPage(stack, "Rae Rate");
  // What the page must never say for a rate limit: a failure of its project or its backend, which doesn't try again.
  const WRONG = /can't find this site's project|can't reach its backend/i;
  let wrong: string | null = null;
  const watch = setInterval(() => {
    void open.overlay.seen().then((seen) => {
      const said = WRONG.exec(seen?.text ?? "");
      if (said !== null && wrong === null) wrong = `${said[0]} (${(seen?.text ?? "").slice(0, 160)})`;
    }, () => undefined);
  }, 500);
  try {
    // The second rate limit starts as the page comes back from the first, with no pause.
    for (const wait of [20, 100_000]) {
      const start = Date.now();
      await proxy.set({ status: 429, body: "Slow down", headers: { "Retry-After": String(wait) }, paths: /^\/(auth\/|critiqs\/config$)/ });
      const first = await waitUntil("the first rate-limited request", async () => toService(start).some((request) => request.status === 429), 45_000).then(() => toService(start).find((request) => request.status === 429)!, () => null);
      if (first === null) throw new Missing(`no request reached the service in 45 s after the rate limit began (${await scene(open)})`);
      const limit = wait === 20 ? 30_000 : 120_000;
      const next = await waitUntil("the next request to the service", async () => toService(first.at).length > 0, limit + 10_000).then(() => toService(first.at)[0]!, () => null);
      await run.shoot(`T9.16-${wait}`, shots, open.tab.page);
      if (next === null) {
        const trace = ((await chrome.inWorker(async () => (await (globalThis as any).critiqsTest?.trace?.()) ?? []).catch(() => [])) as Record<string, any>[]).filter((event) => event.at >= first.at - 1000);
        const tab = await open.overlay.evaluate("JSON.stringify(globalThis.critiqsOverlayTest?.state?.() ?? null)").then((answer) => answer.value, () => null);
        const heard = proxy.heard.filter((request) => request.at >= first.at - 1000).map((request) => `${((request.at - first.at) / 1000).toFixed(1)} ${request.method} ${request.path} ${request.status}`);
        await Bun.write(join(evidence, `T9.16-${wait}-record.json`), JSON.stringify({ first, heard, trace, tab, scene: await scene(open) }, null, 1));
        throw new Error(`After a 429 with Retry-After: ${wait}, no request reached the service again within ${(limit + 10_000) / 1000} s (the proxy heard: ${heard.slice(0, 8).join("; ")}; the worker answered: ${trace.filter((event) => event.type === "critiqs:token").map((event) => `${((event.at - first.at) / 1000).toFixed(1)} ${JSON.stringify(event.answer?.signIn)}`).slice(-4).join("; ")}; the page: ${await scene(open)}) (T9.16-${wait}-record.json)`);
      }
      const gap = next.at - first.at;
      if (wait === 20 && (gap < 20_000 || gap > 30_000)) throw new Error(`After a 429 with Retry-After: 20, the worker asked the service again ${(gap / 1000).toFixed(1)} s later (${first.path} then ${next.path}).`);
      if (wait !== 20 && gap > 120_000 + 5000) throw new Error(`After a 429 with Retry-After: ${wait}, the worker waited ${(gap / 1000).toFixed(1)} s, past the 2-minute cap.`);
      results.push(`Retry-After: ${wait}: asked again ${(gap / 1000).toFixed(1)} s later (${first.path} then ${next.path})`);
      await proxy.set("up");
    }
    // Back once the service answers: within the longest wait the worker keeps, and a retry.
    const answered = Date.now();
    const back = await waitUntil("the page back", async () => {
      const seen = await open.overlay.seen().catch(() => null);
      return seen !== null && seen.pins.length > 0 && !UNREACHABLE_WORDS.test(seen.text);
    }, 135_000).then(() => Date.now() - answered, () => null);
    await run.shoot("T9.16-back", shots, open.tab.page);
    if (wrong !== null) throw new Error(`During the rate limits the page said: ${wrong}.`);
    if (back === null) throw new Error(`Once the service answered again, the page wasn't back (pins, no words) within 135 s (${await scene(open)}).`);
    results.push(`back ${(back / 1000).toFixed(1)} s after the service answered`);
    // The page reads the settings itself when it draws Critiqs again: a rate limit there, as the page reloads.
    await proxy.set({ status: 429, body: "Slow down", headers: { "Retry-After": "20" }, paths: /^\/critiqs\/config$/ });
    const reloaded = Date.now();
    await open.tab.page.reload();
    const words = await waitUntil("the words after the reload", async () => UNREACHABLE_WORDS.test((await open.overlay.seen().catch(() => null))?.text ?? "") || WRONG.test((await open.overlay.seen().catch(() => null))?.text ?? ""), 30_000).then(() => Date.now() - reloaded, () => null);
    await run.shoot("T9.16-reloaded", shots, open.tab.page);
    if (wrong !== null) throw new Error(`With the settings rate-limited as the page reloaded, the page said: ${wrong}.`);
    if (words === null) throw new Error(`With the settings rate-limited as the page reloaded, the page didn't say it can't reach its service within 30 s (${await scene(open)}).`);
    await Bun.sleep(5000);
    await proxy.set("up");
    const answeredAgain = Date.now();
    const backAgain = await waitUntil("the page back after the reload", async () => {
      const seen = await open.overlay.seen().catch(() => null);
      return seen !== null && seen.pins.length > 0 && !UNREACHABLE_WORDS.test(seen.text);
    }, 45_000).then(() => Date.now() - answeredAgain, () => null);
    await run.shoot("T9.16-reloaded-back", shots, open.tab.page);
    if (wrong !== null) throw new Error(`With the settings rate-limited as the page reloaded, the page said: ${wrong}.`);
    if (backAgain === null) throw new Error(`After the reload's rate limit ended, the page wasn't back (pins, no words) within 45 s (${await scene(open)}).`);
    results.push(`the settings rate-limited as the page reloaded: the words ${(words / 1000).toFixed(1)} s after, back ${(backAgain / 1000).toFixed(1)} s after the service answered; never a project or backend failure`);
    return results.join("; ");
  } finally {
    clearInterval(watch);
    await proxy.set("up");
    run.page = null;
    await chrome.close();
  }
});

await tcase("T9.11", "The table (unit, the worker): each temporary fault at each request a tab, its frame or the window can make, with the worker just started and already running: can't tell, the session kept, no tab told; each definite end: ended, and the session cleared", async () => await unitCase("T9.11", "test/sign-in-state.test.ts"));

await tcase("T9.12", "Documents say only what holds (unit, the documents test): the README names its own end, ended on this browser and ended from elsewhere separately, with when each shows, and what the page says when it can't reach the service", async () => await unitCase("T9.12", "test/tier2-documents.test.ts"));

await tcase("T9.13", "Only the service can end a sign-in (unit, at the edge, a generated table): on the renewal, the rename and the settings, worker just started and already running, every answer that isn't the route's own (400, 401 with a page, empty or other JSON, 403, 404, 407, 408, 409, 418, 429 with and without Retry-After, 500, 502, 503, 504, a redirect elsewhere, a 200 of another shape) gives can't tell, keeps the sign-in and tells no tab; only the service's own refusal ends it; the refusal the client accepts is pinned to the backend's source", async () => {
  const worker = await unitCase("T9.13", "test/edge-answers.test.ts");
  const client = await unitCase("only the service's own 401", "./test/panel-sign-in.test.ts", join(here, "../core"));
  const pinned = await unitCase("the refusal the client accepts", "./test/panel-sign-in.test.ts", join(here, "../core"));
  return `${worker}; the sign-in client: ${client}; the refusal pinned: ${pinned}`;
});

await tcase("T9.17", "Documents (unit, the documents test): what the README says about a page that can't reach its service holds for a fault at the renewal, at the settings, and while the tab still holds a good token", async () => await unitCase("T9.17", "test/tier2-documents.test.ts"));

await tcase("T9.6", "Still renews while the session is good: signed in, session not ended, wait past two token lifetimes (70 s), then send a comment: it saves, and no card showed", async (shots) => {
  const stack = await short();
  if (stack.lifetime > 60) throw new NotRun(`the short-token backend's tokens last ${stack.lifetime} s; set CRITIQS_TEST_ACCESS_TOKEN_SECONDS=30 on it`);
  const { chrome, open } = await shortPage(stack);
  try {
    const started = Date.now();
    let cards = 0;
    while (Date.now() - started < 70_000) {
      if (await cardOf(open).present()) cards++;
      await Bun.sleep(5000);
    }
    const text = `Sent after two token lifetimes ${secrets.run}`;
    await comment(open.overlay, '[data-critiqs-id="team.save"]', text);
    await run.shoot("T9.6-sent", shots, open.tab.page);
    const convex = await asStoredReviewer(chrome, stack.where);
    if (convex === null) throw new Error("The extension holds no session after the wait.");
    await savedThread(convex, stack.project, text);
    if (cards > 0) throw new Error(`A sign-in card showed ${cards} times during the wait.`);
    return `Tokens last ${stack.lifetime} s; after ${Math.round((Date.now() - started) / 1000)} s idle the comment saved (the backend lists it); no card showed`;
  } finally {
    run.page = null;
    await chrome.close();
  }
});

await tcase("T9.7", "An install is as before, or better on purpose (unit, the package's tests): what C does for a signed-out person in an install (it asks to sign in, as the toolbar's Comment button does); a signed-in install's C exactly as before; a sign-out in an install still clears a comment being written", async () => await unitCase("T9.7", "./test/ended-sign-in.test.tsx", join(here, "../react")));

await tcase("T9.8", "The lifetime setting can only shorten (unit, the backend's tests): unset, 15 minutes; from 30 s up to 15 minutes, what it says; below 30 s, above 15 minutes or not a whole number, the 15 minutes", async () => await unitCase("T9.8", "./test/token-lifetime.test.ts", join(here, "../backend")));

/**
 * Runs the unit tests named `<id> …` in `file` with Bun, from the extension's folder, and answers what they
 * measured; throws when any fails, with each failing test's name.
 */
async function unitCase(id: string, file: string, cwd = here): Promise<string> {
  const report = join(scratch, `unit-${id}-${Date.now()}.xml`);
  const child = Bun.spawn(["bun", "test", file.startsWith(".") ? file : `./${file}`, "--test-name-pattern", `^${id.replace(".", "\\.")}\\b`, "--reporter=junit", `--reporter-outfile=${report}`], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, CRITIQS_BACKEND: "" } });
  const output = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  await child.exited;
  const xml = await Bun.file(report).text().catch(() => "");
  const cases = [...xml.matchAll(/<testcase name="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)].map((match) => ({ name: match[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"), failed: /<(failure|error)\b/.test(match[3] ?? ""), skipped: /<skipped\b/.test(match[3] ?? "") }));
  await Bun.write(join(evidence, `unit-${id}.txt`), output);
  if (cases.length === 0) throw new Error(`no test named ${id} ran from ${file} (unit-${id}.txt: ${output.trim().split("\n").filter((line) => /error|fail/i.test(line)).slice(0, 2).join(" ").slice(0, 300)})`);
  const failed = cases.filter((test) => test.failed);
  const ran = cases.filter((test) => !test.skipped);
  if (failed.length > 0) throw new Error(`${failed.length} of ${ran.length} unit tests fail in ${file}: ${failed.map((test) => test.name).join("; ").slice(0, 500)} (unit-${id}.txt)`);
  if (ran.length === 0) throw new Error(`the ${cases.length} unit tests named ${id} in ${file} are all skipped`);
  return `${ran.length} unit tests pass in ${file}`;
}

const commit = (await Bun.$`git -C ${here} rev-parse --short HEAD`.nothrow().quiet()).stdout.toString().trim();
await run.write([
  `Commit ${commit}; extension ${manifest.version} from ${process.env.CRITIQS_EXTENSION_DIR ? extensionDir : "this checkout (real build)"}; ${browser.browser.version()}; backend ${backend} (own keys storable: ${keysStorable}); ${new Date().toISOString()}.`,
  `T1.1 compares with ${baseCard.source}. Real sites: ${process.env.CRITIQS_REAL_SITES === "1" ? "on" : "off"}. The secret strings searched: ${secrets.emails.length} addresses (dana+t${secrets.run}-<n>@example.com), ${secrets.codes.length} codes, and the pasted key.`,
]);
await browser.close();
sites.stop();
process.exit(run.counts().fail > 0 ? 1 : 0);
