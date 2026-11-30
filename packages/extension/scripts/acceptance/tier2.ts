// What the tier-2 cases (T1 to T8) read and drive besides Critiqs's own root:
// the sign-in frame (`signin.html`, an extension page framed inside Critiqs's
// closed root) and the Critiqs window (`secrets.html`, a popup window of the
// extension's own). Both are extension documents: the run reads them through
// Playwright's frame and page handles (the run's privilege, never the
// reviewed page's), opening any shadow root inside them with
// `chrome.dom.openOrClosedShadowRoot` where Chrome offers it. Every action is
// the real mouse or keyboard, at the element's place on screen: no
// `element.click()` and no made-up events.
import { type Browser, EXTENSION_ID, type Page, type Tab } from "./browser.ts";
import { type Find, label, Missing, type Overlay, type Rect } from "./overlay.ts";

/** The frame's document: `chrome-extension://<any id, Chrome changes it each session>/signin.html`. */
export const SIGN_IN_PAGE = /^chrome-extension:\/\/[^/]+\/signin\.html/;
/** The window's page: not web-accessible, so always at the extension's own ID. */
export const SECRETS_PAGE = new RegExp(`^chrome-extension://${EXTENSION_ID}/secrets\\.html`);

/**
 * Runs in an extension document (the frame or the window). Reads the whole
 * document, shadow roots included. Everything it uses is defined inside it,
 * since it is sent as source.
 */
function documentHelpers() {
  const runtime = (globalThis as any).chrome;
  const openRoot = (host: Element): ShadowRoot | null => {
    try {
      return runtime?.dom?.openOrClosedShadowRoot?.(host) ?? host.shadowRoot ?? null;
    } catch {
      return host.shadowRoot ?? null;
    }
  };
  /** Every element of the document and of every shadow root in it, in document order. */
  const all = (): Element[] => {
    const out: Element[] = [];
    const walk = (from: ParentNode) => {
      for (const element of Array.from(from.querySelectorAll("*"))) {
        out.push(element);
        const shadow = openRoot(element);
        if (shadow !== null) walk(shadow);
      }
    };
    walk(document);
    return out;
  };
  const text = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();
  const name = (element: Element) => (element.getAttribute("aria-label") ?? text(element)).replace(/\s+/g, " ").trim();
  const shown = (element: Element | null): boolean => {
    if (element === null || !element.isConnected) return false;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    for (let at: Element | null = element; at !== null; at = at.parentElement ?? ((at.getRootNode() as ShadowRoot).host ?? null)) {
      const style = getComputedStyle(at);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const rect = (element: Element | null) => {
    if (element === null) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const matches = (value: string, wanted: string | { pattern: string }) => (typeof wanted === "string" ? value === wanted : new RegExp(wanted.pattern).test(value));
  const labelOf = (field: Element): string => {
    const own = field.getAttribute("aria-label");
    if (own !== null) return own;
    const wrapping = field.closest("label");
    if (wrapping !== null) return text(wrapping);
    const id = field.getAttribute("id");
    const named = id === null ? null : (field.getRootNode() as ShadowRoot | Document).querySelector(`label[for="${id}"]`);
    return named === null ? (field.getAttribute("placeholder") ?? "") : text(named);
  };
  const find = (spec: any): Element | null => {
    const candidates = all().filter(shown);
    if ("button" in spec) return candidates.find((element) => element.matches("button, [role=button]") && !(element as HTMLButtonElement).disabled && matches(name(element), spec.button)) ?? null;
    if ("menuItem" in spec) return candidates.find((element) => element.matches('[role^="menuitem"]') && matches(name(element), spec.menuItem)) ?? null;
    if ("heading" in spec) return candidates.find((element) => element.matches("h1, h2, h3, h4, [role=heading]") && text(element).includes(spec.heading)) ?? null;
    if ("field" in spec) return candidates.find((element) => element.matches("input, textarea, select, [contenteditable]:not([contenteditable=false])") && labelOf(element).includes(spec.field)) ?? null;
    if ("dialog" in spec) return candidates.find((element) => element.matches("[role=dialog], dialog") && (spec.dialog === true || name(element).includes(spec.dialog))) ?? null;
    if ("text" in spec) {
      const holding = candidates.filter((element) => text(element).includes(spec.text));
      return holding.find((element) => !Array.from(element.children).some((child) => text(child).includes(spec.text))) ?? null;
    }
    return candidates.find((element) => element.matches(spec.css) && (spec.text === undefined || text(element).includes(spec.text))) ?? null;
  };
  /** The focused element, inside shadow roots too. */
  const active = (): Element | null => {
    let at: Element | null = document.activeElement;
    for (let depth = 0; at !== null && depth < 10; depth++) {
      const inner = openRoot(at)?.activeElement ?? null;
      if (inner === null) break;
      at = inner;
    }
    return at;
  };
  /** What the document shows: its visible text, headings, fields and buttons. */
  const seen = () => {
    const visible = all().filter(shown);
    return {
      url: location.href.replace(/#.*/, "#…"),
      title: document.title,
      text: visible.filter((element) => element.children.length === 0 || element.matches("p, h1, h2, h3, label, button")).map(text).filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 3000),
      headings: visible.filter((element) => element.matches("h1, h2, h3, h4, [role=heading]")).map(text),
      buttons: visible.filter((element) => element.matches("button, [role=button]")).map(name),
      fields: all()
        .filter((element) => element.matches("input, textarea, select"))
        .map((element) => ({ label: labelOf(element), type: (element as HTMLInputElement).type ?? "", value: (element as HTMLInputElement).value ?? "", shown: shown(element) })),
      inputs: all().filter((element) => element.matches("input, textarea")).length,
      active: (() => {
        const focused = active();
        return focused === null ? null : `${focused.localName}${focused.getAttribute("name") ? `[name=${focused.getAttribute("name")}]` : ""}:${labelOf(focused).slice(0, 40)}`;
      })(),
      hasFocus: document.hasFocus(),
    };
  };
  return { openRoot, all, text, name, shown, rect, find, active, seen, labelOf };
}
export type DocumentHelpers = ReturnType<typeof documentHelpers>;
export type DocumentSeen = ReturnType<DocumentHelpers["seen"]>;

/** Runs `fn` with the helpers in a frame or page of an extension document. */
async function inDocument<T, A>(target: any, fn: (h: DocumentHelpers, arg: A) => T | Promise<T>, arg?: A): Promise<T> {
  const expression = `(async () => { const h = (${documentHelpers.toString()})(); return await (${fn.toString()})(h, ${JSON.stringify(arg ?? null)}); })()`;
  return (await target.evaluate(expression)) as T;
}

/** What an extension document (a frame or page handle) shows, shadow roots included. */
export const documentSeen = (target: any): Promise<DocumentSeen> => inDocument(target, (h) => h.seen());

/** Critiqs's sign-in frame in one tab, read through Playwright's frame handle, driven with the real mouse and keyboard. */
export class SignInFrame {
  constructor(
    readonly tab: Tab,
    readonly overlay: Overlay,
  ) {}

  get page(): Page {
    return this.tab.page;
  }

  /** The tab's sign-in frames, newest last. */
  frames(): any[] {
    return this.page.frames().filter((frame: any) => SIGN_IN_PAGE.test(frame.url()));
  }

  /** The iframe elements in Critiqs's own root, as the content script's world finds them. */
  async iframesInRoot(): Promise<{ count: number; sources: string[]; rect: Rect | null }> {
    return await this.overlay.read((h) => {
      const root = h.root();
      const frames = root === null ? [] : Array.from(root.querySelectorAll("iframe"));
      const card = frames.find((frame) => !frame.classList.contains("xt-allow") && h.shown(frame)) ?? null;
      return { count: frames.length, sources: frames.map((frame) => frame.src.replace(/#.*/, "#…")), rect: h.rect(card) };
    });
  }

  /** The frame, once it shows a document that drew its card; Missing names what is absent. */
  async frame(timeoutMs = 5000): Promise<any> {
    const end = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < end) {
      const found = this.frames().at(-1);
      if (found !== undefined) {
        const ready = await inDocument(found, (h) => h.all().some((element) => element.matches("input, h1, h2"))).catch(() => false);
        if (ready) return found;
        last = `a signin.html frame (${found.url().replace(/#.*/, "#…")}) with nothing drawn in it`;
      } else {
        const inRoot = await this.iframesInRoot().catch(() => null);
        last = inRoot === null ? "Critiqs's content script isn't on the page" : inRoot.count === 0 ? "no iframe in Critiqs's root" : `no signin.html frame in the tab (Critiqs's root holds ${inRoot.count} iframe${inRoot.count === 1 ? "" : "s"}: ${inRoot.sources.join(", ")})`;
      }
      await Bun.sleep(100);
    }
    throw new Missing(`${last} (after ${(timeoutMs / 1000).toFixed(1)} s)`);
  }

  /** Whether a sign-in frame shows now. */
  async present(): Promise<boolean> {
    return (await this.frame(200).then(() => true, () => false)) as boolean;
  }

  async read<T, A = undefined>(fn: (h: DocumentHelpers, arg: A) => T | Promise<T>, arg?: A): Promise<T> {
    return await inDocument(await this.frame(), fn, arg);
  }

  async seen(): Promise<DocumentSeen> {
    return await this.read((h) => h.seen());
  }

  /** The iframe element's box on the page (Chrome's frame owner, wherever it sits). */
  async box(): Promise<Rect> {
    const frame = await this.frame();
    const owner = await frame.frameElement().catch(() => null);
    const box = owner === null ? null : await owner.boundingBox().catch(() => null);
    if (box === null) throw new Missing("the sign-in frame has no box on the page");
    return box;
  }

  /**
   * Where `spec` is on the page, in page coordinates, if it shows in the frame: wholly inside the frame's visible
   * area once the frame has settled to its card's height, as a person sees it (right after a step changes, the frame
   * takes a moment to fit the card's new height, and a click in that moment doesn't reach the frame).
   */
  async locate(spec: Find): Promise<Rect | null> {
    const inner = await this.read((h, wanted) => {
      const box = h.rect(h.find(wanted));
      // The frame has settled to its card's height (a step that changes the card resizes the frame a moment later).
      const card = h.all().find((element) => element.matches(".xt-card"))?.getBoundingClientRect().height ?? innerHeight;
      const settled = Math.abs(card - innerHeight) <= 1.5 || card > innerHeight + 200;
      return box !== null && settled && box.y >= 0 && box.y + box.height <= innerHeight + 0.5 ? box : null;
    }, spec).catch(() => null);
    if (inner === null) return null;
    const outer = await this.box();
    // Settled means still: the frame's box holds for 60 ms (a click within about 10 ms of a resize doesn't reach it).
    await Bun.sleep(60);
    const again = await this.box().catch(() => null);
    if (again === null || Math.abs(again.y - outer.y) > 0.5 || Math.abs(again.height - outer.height) > 0.5) return null;
    return { x: outer.x + inner.x, y: outer.y + inner.y, width: inner.width, height: inner.height };
  }

  async expect(spec: Find, timeoutMs = 10_000): Promise<Rect> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const found = await this.locate(spec).catch(() => null);
      if (found !== null) return found;
      await Bun.sleep(100);
    }
    const shows = await this.seen().then(
      (seen) => `the frame shows "${seen.text.slice(0, 200)}"`,
      (error: Error) => error.message,
    );
    throw new Missing(`${label(spec)} doesn't show in the sign-in frame (after ${(timeoutMs / 1000).toFixed(1)} s; ${shows})`);
  }

  /** Clicks `spec` in the frame with the real mouse, at its middle. */
  async click(spec: Find, timeoutMs = 10_000): Promise<Rect> {
    const at = await this.expect(spec, timeoutMs);
    await this.page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    return at;
  }

  /** Clicks a field in the frame, clears it with the keyboard, types `text` key by key, at a person's pace. */
  async fill(spec: Find, text: string) {
    await this.click(spec);
    await this.page.keyboard.press("Control+A");
    await this.page.keyboard.press("Backspace");
    await this.page.keyboard.type(text, { delay: 10 });
  }

  /** The development code the frame shows at the code step. */
  async code(timeoutMs = 10_000): Promise<string> {
    await this.expect({ heading: "Check your email" }, timeoutMs);
    const text = (await this.seen()).text;
    const code = /Development code:?\s*(\d{4,8})/.exec(text)?.[1];
    if (code === undefined) throw new Missing(`the frame shows no development code ("${text.slice(0, 160)}")`);
    return code;
  }

  /** The values of the frame's fields, by label. */
  async values(): Promise<Record<string, string>> {
    const seen = await this.seen();
    return Object.fromEntries(seen.fields.filter((field) => field.shown).map((field) => [field.label, field.value]));
  }

  /** Records `paste` events in the frame's own document from now on (the run's privilege), with the pasted text. */
  async recordPastes(): Promise<void> {
    await (await this.frame()).evaluate(() => {
      const w = window as any;
      if (w.__runPastes !== undefined) return;
      w.__runPastes = [];
      window.addEventListener("paste", (event: ClipboardEvent) => w.__runPastes.push(event.clipboardData?.getData("text") ?? ""), true);
    });
  }

  async pastes(): Promise<string[]> {
    return (await (await this.frame()).evaluate(() => (window as any).__runPastes ?? [])) as string[];
  }
}

/** Signs in through the frame: email, Enter, the code, Enter, and a first name if asked. Returns what each step showed. */
export async function signInThroughFrame(card: SignInFrame, email: string, name: string, { paste }: { paste?: () => Promise<void> } = {}): Promise<{ code: string; askedName: boolean }> {
  await card.click({ field: "Email" });
  await card.page.keyboard.press("Control+A");
  await card.page.keyboard.press("Backspace");
  await card.page.keyboard.type(email, { delay: 10 });
  if (paste !== undefined) await paste();
  await card.page.keyboard.press("Enter");
  const code = await card.code();
  await card.click({ field: "Code" });
  await card.page.keyboard.type(code, { delay: 10 });
  await card.page.keyboard.press("Enter");
  const askedName = await card.expect({ heading: "Choose your name" }, 3000).then(() => true, () => false);
  if (askedName) {
    await card.click({ field: "Name" });
    await card.page.keyboard.type(name, { delay: 10 });
    await card.page.keyboard.press("Enter");
  }
  return { code, askedName };
}

/** The Critiqs window (`secrets.html`), read through its Playwright page, driven with its real mouse and keyboard. */
export class CritiqsWindow {
  constructor(readonly page: Page) {}

  async read<T, A = undefined>(fn: (h: DocumentHelpers, arg: A) => T | Promise<T>, arg?: A): Promise<T> {
    return await inDocument(this.page, fn, arg);
  }

  async seen(): Promise<DocumentSeen> {
    return await this.read((h) => h.seen());
  }

  async expect(spec: Find, timeoutMs = 10_000): Promise<Rect> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const found = await this.read((h, wanted) => h.rect(h.find(wanted)), spec).catch(() => null);
      if (found !== null) return found;
      await Bun.sleep(100);
    }
    const seen = await this.seen().catch(() => null);
    throw new Missing(`${label(spec)} doesn't show in the Critiqs window (after ${(timeoutMs / 1000).toFixed(1)} s; it shows "${seen?.text.slice(0, 200) ?? "nothing"}")`);
  }

  async has(spec: Find): Promise<boolean> {
    return (await this.read((h, wanted) => h.find(wanted) !== null, spec).catch(() => false)) as boolean;
  }

  async click(spec: Find, timeoutMs = 10_000): Promise<Rect> {
    const at = await this.expect(spec, timeoutMs);
    await this.page.bringToFront();
    await this.page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    return at;
  }

  async fill(spec: Find, text: string) {
    await this.click(spec);
    await this.page.keyboard.press("Control+A");
    await this.page.keyboard.press("Backspace");
    await this.page.keyboard.type(text, { delay: 10 });
  }

  closed(): boolean {
    return this.page.isClosed();
  }
}

/** The Critiqs windows open now. */
export const critiqsWindows = (browser: Browser): Page[] => browser.context.pages().filter((page: Page) => SECRETS_PAGE.test(page.url()) && !page.isClosed());

/** Waits for a Critiqs window to show (a new one, or the open one); Missing says none opened. */
export async function waitForWindow(browser: Browser, timeoutMs = 5000, after: Page[] = []): Promise<CritiqsWindow> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = critiqsWindows(browser).find((page) => !after.includes(page)) ?? (after.length === 0 ? undefined : critiqsWindows(browser)[0]);
    if (found !== undefined) {
      await found.waitForLoadState("domcontentloaded").catch(() => undefined);
      return new CritiqsWindow(found);
    }
    await Bun.sleep(100);
  }
  const others = browser.context.pages().map((page: Page) => page.url()).filter((url: string) => url.startsWith("chrome-extension://"));
  throw new Missing(`no window opened at chrome-extension://${EXTENSION_ID}/secrets.html (after ${(timeoutMs / 1000).toFixed(1)} s${others.length > 0 ? `; extension pages open: ${others.join(", ")}` : ""})`);
}

/** How many windows Chrome has open, as the extension's worker counts them (the run's privilege). */
export const windowCount = (browser: Browser): Promise<number> => browser.inWorker(() => (globalThis as any).chrome.windows.getAll().then((all: unknown[]) => all.length));

/** Whether any target or frame of the browser is a signin.html document. */
export async function signInTargets(browser: Browser): Promise<string[]> {
  const targets = (await browser.targets()).filter((target) => SIGN_IN_PAGE.test(target.url)).map((target) => `${target.type} ${target.url.replace(/#.*/, "#…")}`);
  const frames = browser.context.pages().flatMap((page: Page) => page.frames().filter((frame: any) => SIGN_IN_PAGE.test(frame.url())).map((frame: any) => `frame ${frame.url().replace(/#.*/, "#…")}`));
  return [...targets, ...frames];
}

/** The secret strings of a run: the emails typed, the codes, and the pasted key. */
export class Secrets {
  readonly emails: string[] = [];
  readonly codes: string[] = [];
  readonly run = `${Date.now().toString(36)}`;
  readonly key = `sk-tier2-${this.run}-PASTED-0123456789abcdef`;
  #count = 0;

  /** A new address for one sign-in: `dana+t<run>-<n>@example.com`. */
  email(): string {
    const email = `dana+t${this.run}-${++this.#count}@example.com`;
    this.emails.push(email);
    return email;
  }

  /** Which secret strings `text` holds: an email or a code whole, or the key whole or any 8 consecutive characters of it. */
  foundIn(text: string, extra: string[] = []): string[] {
    const found: string[] = [];
    for (const email of [...this.emails, ...extra]) if (text.includes(email)) found.push(`email ${email}`);
    // A code is a run of digits: found only standing alone, so timestamps holding the same digits don't count.
    for (const code of this.codes) if (new RegExp(`(?<![0-9])${code}(?![0-9])`).test(text)) found.push(`code ${code}`);
    for (let start = 0; start + 8 <= this.key.length; start++) {
      const piece = this.key.slice(start, start + 8);
      if (text.includes(piece)) {
        found.push(`key piece "${piece}"`);
        break;
      }
    }
    return found;
  }
}

/** What the page's loggers heard (hostile page, `?loggers=1`), and whether any of it carries typing. */
export interface Heard {
  type: string;
  on: string;
  key: string | null;
  data: string | null;
  pasted: string | null;
  target: string | null;
  value: string | null;
  at: number;
}
export const heard = (page: Page): Promise<Heard[]> => page.evaluate(() => (window as any).__heard ?? null);

/** Keys other than the ones focus crossing into and out of the frame may show (Tab, Shift, Control), and any input data. */
export function typingIn(events: Heard[]): Heard[] {
  return events.filter((event) => (event.key !== null && !["Tab", "Shift", "Control"].includes(event.key)) || event.type === "input" || event.type === "beforeinput" || event.type === "textInput" || (event.pasted !== null && event.pasted !== "") || event.type.startsWith("composition"));
}

/**
 * Puts `text` on the clipboard from the Critiqs window's own document (after the person's click put focus there),
 * never from the reviewed page.
 */
export async function toClipboard(browser: Browser, target: any, text: string): Promise<void> {
  await browser.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: `chrome-extension://${EXTENSION_ID}` }).catch(() => undefined);
  const wrote = await target.evaluate((value: string) => navigator.clipboard.writeText(value).then(() => true, (error: Error) => String(error)), text);
  if (wrote !== true) throw new Error(`The run couldn't put text on the clipboard from the extension's document: ${wrote}`);
}

/**
 * Puts `text` on the clipboard from a blank page of the run's own on `clipUrl` (the sign-in frame can't: a frame in a
 * web page is under that page's permissions policy), then brings `back` to the front again.
 */
export async function toClipboardFromRunPage(browser: Browser, clipUrl: string, text: string, back: Page): Promise<void> {
  const page = await browser.context.newPage();
  try {
    await browser.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(clipUrl).origin });
    await page.goto(clipUrl);
    await page.bringToFront();
    await page.evaluate((value: string) => navigator.clipboard.writeText(value), text);
  } finally {
    await page.close();
    await back.bringToFront();
  }
}
