import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { Reviewer, ReviewerSession } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { commentField, fieldText, typeInto } from "./comment-field.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// A sign-in that ends while the page stays open (T9 in the extension's tier-2
// cases), as the package itself shows it. C asks a signed-out person to sign
// in, as the toolbar's Comment mode button does; a signed-in install's C is
// exactly as before. Installed, a sign-out still clears a comment being
// written. Given a keeper of drafts (the browser extension's, whose interface
// is drawn again after its sign-in ends), the comment comes back for the same
// reviewer only.

const SIGN_IN = "https://auth.example";
const backend: FakeBackend = {
  project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
  threads: [],
};
const DANA: Reviewer = { id: "dana", name: "Dana", email: "dana@example.com", pictureUrl: null };
const ERIN: Reviewer = { id: "erin", name: "Erin", email: "erin@example.com", pictureUrl: null };

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let host: HTMLElement | null = null;
let page: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  page?.remove();
  page = null;
  localStorage.clear();
});

/** A sign-in the test changes: who is signed in, and each time the interface asked someone to sign in. */
class FakeSession implements ReviewerSession {
  #snapshot: { reviewer: Reviewer | null };
  readonly #listeners = new Set<() => void>();
  asked = 0;
  signedOut = 0;
  constructor(reviewer: Reviewer | null) {
    this.#snapshot = { reviewer };
  }
  getSnapshot = () => this.#snapshot;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  signIn = async () => {
    this.asked++;
  };
  signOut = async () => {
    this.signedOut++;
    this.set(null);
  };
  setDisplayName = async () => true;
  set(reviewer: Reviewer | null) {
    this.#snapshot = { reviewer };
    for (const listener of [...this.#listeners]) listener();
  }
}

function prototypePage() {
  page = document.createElement("main");
  const button = document.createElement("button");
  button.setAttribute("data-critiqs-id", "review");
  button.textContent = "Review";
  button.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  button.getClientRects = () => [new DOMRect(40, 80, 120, 30)] as unknown as DOMRectList;
  (button as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  page.append(button);
  document.body.append(page);
  document.elementFromPoint = () => button;
  return button;
}

type Keeper = NonNullable<Parameters<typeof App>[0]["keptDrafts"]>;

/** Draws the interface; `draw` again draws it anew, as the extension does after a sign-in ends. */
async function mount(session: FakeSession, { data = backend, keeper }: { data?: FakeBackend; keeper?: Keeper } = {}) {
  host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);
  const transport = fakeTransport(data);
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
  let drawn = 0;
  const draw = async () => {
    drawn++;
    await act(async () =>
      root!.render(
        <TransportContext.Provider value={transport}>
          <App key={drawn} props={{ projectId: "project", getContext: () => ({ screen: "pilot" }) }} deployment={deployment} session={session} host={host!} shadow={shadow} keptDrafts={keeper} />
        </TransportContext.Provider>,
      ),
    );
    await frames();
  };
  await draw();
  return { shadow, draw, unmount: async () => act(async () => root!.render(<></>)) };
}

async function frames() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}
async function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true });
  await act(async () => void document.body.dispatchEvent(event));
  await frames();
}
const pressed = (shadow: ShadowRoot, label: string) => shadow.querySelector(`button[aria-label="${label}"]`)?.getAttribute("aria-pressed") ?? null;
const composer = (shadow: ShadowRoot) => shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]');
async function draft(shadow: ShadowRoot, button: HTMLElement, text: string) {
  if (pressed(shadow, "Comment mode") !== "true") await press("c");
  await act(async () => void button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
  await frames();
  await typeInto(commentField(composer(shadow)!)!, text);
}
/** The comment box's text after C, or null when C opens none. */
async function afterC(shadow: ShadowRoot): Promise<string | null> {
  if (pressed(shadow, "Comment mode") !== "true") await press("c");
  const box = composer(shadow);
  return box === null ? null : fieldText(commentField(box)!);
}

test("T9.7 an install signed out: C turns on Comment mode and asks to sign in, as the toolbar's Comment mode button does", async () => {
  prototypePage();
  const session = new FakeSession(null);
  const { shadow } = await mount(session, { data: { ...backend, authenticated: false } });
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames();
  expect(session.asked).toBe(1);
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]')!.click());
  await frames();
  await press("c");
  expect(pressed(shadow, "Comment mode")).toBe("true");
  expect(session.asked).toBe(2);
  // Leaving Comment mode with C asks nothing.
  await press("c");
  expect(pressed(shadow, "Browse mode")).toBe("true");
  expect(session.asked).toBe(2);
});

test("T9.7 an install whose backend no longer accepts the sign-in: C asks to sign in; while the backend is still checking it, C asks nothing", async () => {
  prototypePage();
  const ended = new FakeSession(DANA);
  const first = await mount(ended, { data: { ...backend, authenticated: false } });
  await press("c");
  expect(pressed(first.shadow, "Comment mode")).toBe("true");
  expect(ended.asked).toBe(1);
  await first.unmount();
  host?.remove();

  const loading = new FakeSession(DANA);
  const second = await mount(loading, { data: { ...backend, authenticated: false, authLoading: true } });
  await press("c");
  expect(pressed(second.shadow, "Comment mode")).toBe("true");
  expect(loading.asked).toBe(0);
});

test("T9.7 an install signed in: C turns Comment mode on and off and asks nothing, as before", async () => {
  const button = prototypePage();
  const session = new FakeSession(DANA);
  const { shadow } = await mount(session);
  await press("c");
  expect(pressed(shadow, "Comment mode")).toBe("true");
  await draft(shadow, button, "Signed in, as before");
  await press("Escape");
  await press("c");
  expect(pressed(shadow, "Browse mode")).toBe("true");
  await press("c");
  expect(pressed(shadow, "Comment mode")).toBe("true");
  expect(session.asked).toBe(0);
});

test("T9.7 an install keeps no comment across a sign-out, as before: the same reviewer signing in again finds none", async () => {
  const button = prototypePage();
  const session = new FakeSession(DANA);
  const { shadow } = await mount(session);
  await draft(shadow, button, "Written before the sign-out");
  await act(async () => session.set(null));
  await frames();
  await act(async () => session.set(DANA));
  await frames();
  expect(await afterC(shadow)).toBeNull();
  expect(shadow.textContent).not.toContain("Written before the sign-out");
});

test("with a keeper (the extension's), a comment whose sign-in ended comes back after the interface is drawn again, for the same reviewer: C opens it beside its element", async () => {
  const { keptDrafts } = await import("../src/kept-drafts.ts");
  const keeper = keptDrafts();
  const button = prototypePage();
  const session = new FakeSession(DANA);
  const { shadow, unmount, draw } = await mount(session, { keeper });
  await draft(shadow, button, "Kept across the sign-in");
  // The extension draws its sign-in card instead of the interface once the sign-in ends, then the interface anew.
  await unmount();
  await draw();
  expect(shadow.querySelector(".toasts")?.textContent ?? "").toContain("Comment draft kept. Press C to go back to it.");
  expect(await afterC(shadow)).toBe("Kept across the sign-in");
  // Discarded with Escape, nothing is kept: drawn again, there is nothing to bring back.
  await press("Escape");
  await unmount();
  await draw();
  expect(await afterC(shadow)).toBeNull();
});

test("with a keeper, another reviewer signing in gets no one else's comment, and the first reviewer's is gone after that", async () => {
  const { keptDrafts } = await import("../src/kept-drafts.ts");
  const keeper = keptDrafts();
  const button = prototypePage();
  const session = new FakeSession(DANA);
  const { shadow, unmount, draw } = await mount(session, { keeper });
  await draft(shadow, button, "Dana's own words");
  await unmount();
  session.set(ERIN);
  await draw();
  expect(await afterC(shadow)).toBeNull();
  expect(shadow.textContent).not.toContain("Dana's own words");
  await unmount();
  session.set(DANA);
  await draw();
  expect(await afterC(shadow)).toBeNull();
});

test("with a keeper, signing out from Critiqs's own menu keeps nothing", async () => {
  const { keptDrafts } = await import("../src/kept-drafts.ts");
  const keeper = keptDrafts();
  const button = prototypePage();
  const session = new FakeSession(DANA);
  const { shadow, unmount, draw } = await mount(session, { keeper });
  await draft(shadow, button, "Signed out on purpose");
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]')!.click());
  await frames();
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label^="Signed in as"]')!.click());
  await frames();
  const signOut = [...shadow.querySelectorAll<HTMLElement>('[role="menuitem"], button')].find((item) => item.textContent?.trim() === "Sign out");
  await act(async () => signOut!.click());
  await frames();
  expect(session.signedOut).toBe(1);
  await unmount();
  session.set(DANA);
  await draw();
  expect(await afterC(shadow)).toBeNull();
});
