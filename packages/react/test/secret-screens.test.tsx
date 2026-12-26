import { afterEach, expect, test } from "bun:test";
import type { PersonalAiSettingsView, TicketsConfig } from "@critiqs/core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type SecretOutcome, type SecretScreen, type SecretScreens, SecretScreensContext } from "../src/secrets.ts";
import type { TokenSession } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { TagsAiDialog } from "../src/ui/TagsAiDialog.tsx";
import { YourAiDialog } from "../src/ui/YourAiDialog.tsx";
import { YourTrackersDialog } from "../src/ui/YourTrackersDialog.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// Screens that take a key or token, where a surface draws them elsewhere (the
// browser extension's window, through `secretScreens`): the dialog opens the
// screen there instead of its own page, says where to finish, and draws no
// key field; the dialog's own page drawn alone (`only`) is that screen. Without
// `secretScreens`, as installed, the dialogs draw these pages themselves, as
// your-ai.test.tsx and your-trackers.test.tsx show.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const personal: PersonalAiSettingsView = {
  saved: false,
  enabled: true,
  mode: "managed",
  managedModel: null,
  provider: null,
  model: null,
  models: [],
  baseUrl: null,
  keyHint: null,
  deployment: { managed: true, managedModels: [{ id: "fast", label: "Fast", credits: 1 }], defaultProvider: null, keysStorable: true, allowedEndpoints: [] },
  status: { ready: true },
  lastTest: null,
};
const BY_TOKEN: TicketsConfig = { trackers: [{ id: "linear", signIn: "token" }] };

let root: Root | null = null;
let container: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

function backend(overrides: Partial<FakeBackend> = {}): FakeBackend {
  return {
    project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
    threads: [],
    personalAiSettings: personal,
    calls: [],
    trackers: { accounts: [] },
    ...overrides,
  };
}

/** A surface's secret screens: records each screen asked for; the test ends each opening. */
function screens() {
  const asked: SecretScreen[] = [];
  const endings: ((outcome: SecretOutcome) => void)[] = [];
  const surface: SecretScreens = {
    open: (screen) => {
      asked.push(screen);
      return new Promise((resolve) => endings.push(resolve));
    },
  };
  return { surface, asked, end: async (outcome: SecretOutcome) => act(async () => endings.splice(0).forEach((resolve) => resolve(outcome))) };
}

async function render(node: ReactNode, data: FakeBackend, surface: SecretScreens | null) {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={fakeTransport(data)}>
        <SecretScreensContext.Provider value={surface}>{node}</SecretScreensContext.Provider>
      </TransportContext.Provider>,
    ),
  );
  await settle();
  return container;
}

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}
const navRow = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>("button.ds-nav-row")].find((row) => row.querySelector(".label")?.textContent === label) ?? null;
const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === text || candidate.getAttribute("aria-label") === text) ?? null;
const heading = (scope: ParentNode) => scope.querySelector(".ds-dialog-header h3")?.textContent ?? null;
async function click(element: Element | null | undefined) {
  if (element == null) throw new Error("Nothing to click");
  await act(async () => (element as HTMLElement).click());
  await settle();
}
const WAITING = "Finish in the Critiqs window. Critiqs never asks for a key on the page itself.";

test("Your AI's own key opens on the surface's screen: the dialog waits there, draws no key field, and on saving says so", async () => {
  const { surface, asked, end } = screens();
  const notes: string[] = [];
  const dialog = await render(<YourAiDialog onClose={() => undefined} notify={(note) => notes.push(note)} />, backend(), surface);
  await click(navRow(dialog, "Use your own API key"));
  expect(asked).toEqual([{ kind: "your-ai-key" }]);
  expect(heading(dialog)).toBe("Your AI");
  expect(dialog.textContent).toContain(WAITING);
  expect(dialog.querySelectorAll('input[type="password"]')).toHaveLength(0);
  // Show the window asks for the same screen again.
  await click(button(dialog, "Show the window"));
  expect(asked).toEqual([{ kind: "your-ai-key" }, { kind: "your-ai-key" }]);
  await end("saved");
  expect(dialog.textContent).not.toContain(WAITING);
  expect(notes).toEqual(["Your AI saved"]);
});

test("closed without saving, the line goes and nothing is said; refused, the dialog says where to set it up instead", async () => {
  const { surface, end } = screens();
  const notes: string[] = [];
  const dialog = await render(<YourAiDialog onClose={() => undefined} notify={(note) => notes.push(note)} />, backend(), surface);
  await click(navRow(dialog, "Use your own API key"));
  await end("closed");
  expect(dialog.textContent).not.toContain(WAITING);
  expect(notes).toEqual([]);
  await click(navRow(dialog, "Use your own API key"));
  await end("unavailable");
  expect(dialog.textContent).toContain("Critiqs couldn't open its window. Set this up on critiqs.app instead.");
  expect(heading(dialog)).toBe("Your AI");
});

test("Tags and AI opens the project's own key for that project; Your trackers opens the tracker's token page", async () => {
  const first = screens();
  const tags = await render(<TagsAiDialog projectId="project" initialTab="ai" onClose={() => undefined} notify={() => undefined} />, backend({ aiSettings: { ...personal, rule: "either", allowedModels: [] } as never }), first.surface);
  await click(navRow(tags, "Use your own API key"));
  expect(first.asked).toEqual([{ kind: "project-ai-key", projectId: "project" }]);
  expect(tags.querySelectorAll('input[type="password"]')).toHaveLength(0);
  await act(async () => root?.unmount());
  container?.remove();

  const second = screens();
  const notes: string[] = [];
  const trackers = await render(<YourTrackersDialog offered={BY_TOKEN} onClose={() => undefined} notify={(note) => notes.push(note)} />, backend(), second.surface);
  await click(navRow(trackers, "Connect Linear"));
  expect(second.asked).toEqual([{ kind: "tracker-token", tracker: "linear" }]);
  expect(heading(trackers)).toBe("Your trackers");
  expect(trackers.querySelectorAll('input[type="password"]')).toHaveLength(0);
  await second.end("saved");
  expect(notes).toEqual(["Linear connected"]);
});

test("the project's key drawn alone names the project in its heading; Tags and AI in an install doesn't change", async () => {
  const data = backend({ aiSettings: { ...personal, rule: "either", allowedModels: [] } as never });
  const alone = await render(<TagsAiDialog projectId="project" initialTab="ai" only="key" onDone={() => undefined} onClose={() => undefined} notify={() => undefined} />, data, null);
  expect(heading(alone)).toBe("Choose a provider for Pilot");
  await act(async () => root?.unmount());
  container?.remove();
  const inline = await render(<TagsAiDialog projectId="project" initialTab="ai" onClose={() => undefined} notify={() => undefined} />, data, null);
  await click(navRow(inline, "Use your own API key"));
  expect(heading(inline)).toBe("Choose a provider");
});

test("a tracker that connects only through its own sign-in gets no token page in a page of its own", async () => {
  const { mountSecretScreen } = await import("../src/secret-screen.tsx");
  const { oauthOnly } = await import("../src/ui/YourTrackersDialog.tsx");
  expect([oauthOnly("jira"), oauthOnly("linear"), oauthOnly("github")]).toEqual([true, false, false]);

  const realFetch = globalThis.fetch;
  const realWebSocket = globalThis.WebSocket;
  class SilentSocket {
    readyState = 0;
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {
      this.readyState = 3;
    }
  }
  globalThis.fetch = (async () =>
    Response.json({
      protocol: 5,
      transport: "convex",
      signIn: "cloud",
      signInUrl: "https://auth.example",
      tickets: { trackers: [{ id: "jira", signIn: "oauth" }] },
    })) as unknown as typeof fetch;
  globalThis.WebSocket = SilentSocket as unknown as typeof WebSocket;

  container = document.body.appendChild(document.createElement("div"));
  let unmount: (() => void) | null = null;
  try {
    const snapshot = { reviewer: { id: "dana", name: "Dana", email: "dana@example.com", pictureUrl: null } };
    const session: TokenSession = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      signIn: async () => undefined,
      signOut: async () => undefined,
      setDisplayName: async () => true,
      fetchAccessToken: async () => null,
    };
    await act(async () => {
      unmount = mountSecretScreen(container!, {
        screen: { kind: "tracker-token", tracker: "jira" },
        backend: "https://demo.convex.cloud",
        session,
        onDone: () => undefined,
      });
    });
    for (let i = 0; i < 20 && !container.textContent?.includes("own sign-in"); i++) {
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
    }
    expect(container.textContent).toContain("This tracker connects only through its own sign-in");
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(0);
  } finally {
    await act(async () => unmount?.());
    await new Promise((resolve) => setTimeout(resolve, 10));
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realWebSocket;
  }
});

test("drawn alone (`only`), the dialog's key page is the screen: leaving it ends it closed, and saving ends it saved", async () => {
  const done: string[] = [];
  const saved: PersonalAiSettingsView = { ...personal, saved: true, mode: "own", provider: "openai", model: "gpt-test", models: ["gpt-test"], keyHint: "9876" };
  const alone = await render(<YourAiDialog only="key" onDone={(outcome) => done.push(outcome)} onClose={() => done.push("closed")} notify={() => undefined} />, backend({ savePersonalAiSettings: async () => saved }), null);
  expect(heading(alone)).toBe("Choose a provider");
  await click(button(alone, "Back"));
  expect(done).toEqual(["closed"]);
  await act(async () => root?.unmount());
  container?.remove();

  const token = await render(<YourTrackersDialog offered={BY_TOKEN} only={{ token: "linear" }} onDone={(outcome) => done.push(outcome)} onClose={() => undefined} notify={() => undefined} />, backend(), null);
  expect(heading(token)).toBe("Connect Linear");
  expect(token.querySelectorAll('input[type="password"]')).toHaveLength(1);
  await act(async () => {
    const field = token.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "lin_api_test");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button(token, "Connect"));
  expect(done).toEqual(["closed", "saved"]);
});
