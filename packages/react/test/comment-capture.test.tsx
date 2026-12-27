import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { NewThread, Rect } from "@critiqs/core";
import { App } from "../src/App.tsx";
import type { CaptureResult } from "../src/capture.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { commentField, typeInto } from "./comment-field.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";
import { mockModule, restoreAfterTest } from "./test-overrides.ts";

// Pick-time capture: screenshot capture starts when the reviewer picks an
// element (before Composer focuses and risks closing a host popover), reuses
// the in-flight or completed capture on submit, discards stale captures on
// cancel/re-pick, and keeps a capture only when it shows the view the comment names.

type CaptureCall = { marker: Rect | null; resolve: (result: CaptureResult) => void };
let captureImpl: (exclude: Element, marker: Rect | null) => Promise<CaptureResult> = async () => ({
  status: "captured",
  image: new Blob(["png"], { type: "image/png" }),
});
const captureLog: { marker: Rect | null }[] = [];

mockModule("../src/capture.ts", {
  captureView: async (exclude: Element, marker: Rect | null): Promise<CaptureResult> => {
    captureLog.push({ marker });
    return await captureImpl(exclude, marker);
  },
});

const originalUrl = window.location.href;
const SIGN_IN = "https://auth.example";
const backend: FakeBackend = {
  project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
  threads: [],
  thread: undefined,
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let page: HTMLElement | null = null;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  page?.remove();
  page = null;
  captureLog.length = 0;
  captureImpl = async () => ({ status: "captured", image: new Blob(["png"], { type: "image/png" }) });
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

async function frames() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

async function mountFixture(view: { tab: string; popover?: string | null }, options: { recordKey?: string } = {}) {
  page = document.createElement("main");
  const button = document.createElement("button");
  button.setAttribute("data-critiqs-id", "review");
  if (options.recordKey !== undefined) button.setAttribute("data-critiqs-record", options.recordKey);
  button.textContent = "Review";
  button.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  button.getClientRects = () => [new DOMRect(40, 80, 120, 30)] as unknown as DOMRectList;
  (button as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  const second = document.createElement("button");
  second.setAttribute("data-critiqs-id", "other");
  second.textContent = "Other";
  second.getBoundingClientRect = () => new DOMRect(200, 140, 90, 30);
  second.getClientRects = () => [new DOMRect(200, 140, 90, 30)] as unknown as DOMRectList;
  (second as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  page.append(button, second);
  document.body.append(page);
  let underPointer: Element = button;
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => underPointer;

  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://prototype.example/pilot");
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);
  const saved: NewThread[] = [];
  const uploaded: string[] = [];
  const transport = {
    ...fakeTransport(backend),
    uploadImage: async (_projectId: string, image: Blob) => {
      uploaded.push(await image.text());
      return `file-${uploaded.length}`;
    },
    createThread: async (thread: NewThread) => (saved.push(thread), `thread-${saved.length}`),
  };
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App props={{ projectId: "project", getContext: () => ({ screen: "pilot", viewState: { ...view } }) }} deployment={deployment} session={session} host={host!} shadow={host!.shadowRoot!} />
      </TransportContext.Provider>,
    ),
  );
  await frames();

  const enterCommentMode = async () => {
    await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
    await frames();
  };
  const pickElement = async (target: Element = button) => {
    underPointer = target;
    await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
    await frames();
  };
  return { shadow, button, second, saved, uploaded, enterCommentMode, pickElement };
}

/** Leaves a comment on the page's button while the host shows `view`, returning what was saved. */
async function comment(view: { tab: string }) {
  const f = await mountFixture(view);
  await f.enterCommentMode();
  await f.pickElement();
  const form = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Align the review button");
  await act(async () => form.requestSubmit());
  await frames();
  return f.saved;
}

test("keeps a capture of the view the comment names", async () => {
  const saved = await comment({ tab: "details" });

  expect(saved.map((thread) => [thread.anchor.viewState, thread.capture])).toEqual([
    [{ tab: "details" }, { status: "captured", fileId: "file-1" }],
  ]);
});

test("does not keep a capture taken while the host changed views; the comment keeps its view", async () => {
  const view = { tab: "details" };
  captureImpl = async () => {
    view.tab = "history";
    return { status: "captured", image: new Blob(["png"], { type: "image/png" }) };
  };

  const saved = await comment(view);

  expect(saved.map((thread) => [thread.anchor.viewState, thread.capture])).toEqual([
    [{ tab: "details" }, { status: "failed", failureReason: "The view changed while it was being captured." }],
  ]);
});

test("triggers full-screen capture at pick time before Composer focuses, and reuses it on submit even after the host popover closes", async () => {
  const view = { tab: "details", popover: "open" as string | null };
  const calls: CaptureCall[] = [];
  captureImpl = (_exclude, marker) =>
    new Promise<CaptureResult>((resolve) => {
      calls.push({ marker, resolve });
    });

  const f = await mountFixture(view);
  await act(async () => f.button.focus());
  // Simulate a focusout-dismissed host popover closing as soon as focus leaves the host element.
  f.button.addEventListener("blur", () => {
    view.popover = null;
    f.button.remove();
  });

  await f.enterCommentMode();
  await f.pickElement();

  // Capture started immediately on pick with full-screen target marker, while focus stayed on the host element.
  expect(calls).toHaveLength(1);
  expect(calls[0]!.marker).toEqual({ x: 40, y: 80, width: 120, height: 30 });
  expect(document.activeElement).toBe(f.button);
  expect(view.popover).toBe("open");
  expect(f.uploaded).toEqual([]);

  // Capture finishes -> Composer now takes focus (which closes the focusout-dismissed host popover).
  await act(async () => calls[0]!.resolve({ status: "captured", image: new Blob(["pick-time-png"], { type: "image/png" }) }));
  await frames();
  expect(view.popover).toBeNull();
  expect(f.button.isConnected).toBe(false);
  expect(f.shadow.activeElement).toBe(commentField(f.shadow.querySelector('form[aria-label="New comment"]')!));

  // Submitting uploads the pick-time screenshot without triggering another capture.
  const form = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Keep popover padding aligned");
  await act(async () => form.requestSubmit());
  await frames();

  expect(captureLog).toHaveLength(1);
  expect(f.uploaded).toEqual(["pick-time-png"]);
  expect(f.saved).toHaveLength(1);
  expect(f.saved[0]!.anchor.viewState).toEqual({ tab: "details", popover: "open" });
  expect(f.saved[0]!.anchor.evidence.marker).toEqual({ x: 40, y: 80, width: 120, height: 30 });
  expect(f.saved[0]!.capture).toEqual({ status: "captured", fileId: "file-1" });
});

test("submitting quickly before pick-time capture finishes awaits the in-flight capture and falls back cleanly on failure", async () => {
  const calls: CaptureCall[] = [];
  captureImpl = (_exclude, marker) =>
    new Promise<CaptureResult>((resolve) => {
      calls.push({ marker, resolve });
    });

  const f = await mountFixture({ tab: "details" });
  await f.enterCommentMode();
  await f.pickElement();
  expect(calls).toHaveLength(1);

  const form = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Quick submit");
  await act(async () => form.requestSubmit());
  await frames();
  // Still awaiting the in-flight pick-time capture — no duplicate capture, not saved yet.
  expect(calls).toHaveLength(1);
  expect(f.saved).toEqual([]);

  await act(async () => calls[0]!.resolve({ status: "captured", image: new Blob(["in-flight-png"], { type: "image/png" }) }));
  await frames();
  expect(f.uploaded).toEqual(["in-flight-png"]);
  expect(f.saved).toHaveLength(1);
  expect(f.saved[0]!.capture).toEqual({ status: "captured", fileId: "file-1" });

  // Second pick whose in-flight capture fails falls back cleanly and still saves the comment.
  await f.pickElement(f.second);
  expect(calls).toHaveLength(2);
  const form2 = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form2)!, "Fallback submit");
  await act(async () => form2.requestSubmit());
  await act(async () => calls[1]!.resolve({ status: "failed", reason: "Renderer unavailable." }));
  await frames();
  expect(f.saved).toHaveLength(2);
  expect(f.saved[1]!.capture).toEqual({ status: "failed", failureReason: "Renderer unavailable." });
});

test("canceling, pressing Escape, or picking a different element discards stale pick-time captures so they never attach to another comment", async () => {
  const calls: CaptureCall[] = [];
  captureImpl = (_exclude, marker) =>
    new Promise<CaptureResult>((resolve) => {
      calls.push({ marker, resolve });
    });

  const f = await mountFixture({ tab: "details" });
  await f.enterCommentMode();

  // 1. Pick element A, then press Escape before its capture resolves.
  await f.pickElement(f.button);
  expect(calls).toHaveLength(1);
  await act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true })));
  await frames();
  expect(f.shadow.querySelector('form[aria-label="New comment"]')).toBeNull();

  // 2. Pick element B before A's stale capture settles; then resolve A first, then B.
  await f.pickElement(f.second);
  await act(async () => calls[0]!.resolve({ status: "captured", image: new Blob(["stale-from-A"], { type: "image/png" }) }));
  await frames();
  expect(calls).toHaveLength(2);
  expect(calls[1]!.marker).toEqual({ x: 200, y: 140, width: 90, height: 30 });
  await act(async () => calls[1]!.resolve({ status: "captured", image: new Blob(["fresh-from-B"], { type: "image/png" }) }));
  await frames();

  // 3. Cancel via Cancel button, then pick B again and verify the cancelled capture is not reused.
  const cancelBtn = Array.from(f.shadow.querySelectorAll<HTMLButtonElement>('form[aria-label="New comment"] button')).find((b) => b.textContent === "Cancel")!;
  await act(async () => cancelBtn.click());
  await frames();
  await f.pickElement(f.second);
  expect(calls).toHaveLength(3);
  await act(async () => calls[2]!.resolve({ status: "captured", image: new Blob(["third-pick-png"], { type: "image/png" }) }));
  await frames();

  const form = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Only third pick should attach");
  await act(async () => form.requestSubmit());
  await frames();

  expect(f.uploaded).toEqual(["third-pick-png"]);
  expect(f.saved).toHaveLength(1);
  expect(f.saved[0]!.anchor.target.purposeId).toBe("other");
  expect(f.saved[0]!.capture).toEqual({ status: "captured", fileId: "file-1" });
});

test("changing comment scope in the composer after pick-time capture saves the updated scope with the pick-time screenshot", async () => {
  const f = await mountFixture({ tab: "details" }, { recordKey: "rec-1" });
  await f.enterCommentMode();
  await f.pickElement();

  const form = f.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  const sharedChoice = Array.from(form.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find((b) => b.textContent?.trim() === "Matching components")!;
  await act(async () => sharedChoice.click());
  await typeInto(commentField(form)!, "Shared across records");
  await act(async () => form.requestSubmit());
  await frames();

  expect(f.saved).toHaveLength(1);
  expect(f.saved[0]!.anchor.scope).toBe("shared");
  expect(f.saved[0]!.capture).toEqual({ status: "captured", fileId: "file-1" });
});
