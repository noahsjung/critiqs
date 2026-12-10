import { afterEach, expect, test } from "bun:test";
import type { Anchor, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { Deployment } from "../src/deployment.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { MessageBody } from "../src/ui/MentionInput.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const originalUrl = window.location.href;
const SIGN_IN = "https://auth.example";
const target = { purposeId: "save", recordKey: null, clues: { tagName: "button", role: null, label: "Save", path: "main:1/button:1" } };
const anchor: Anchor = {
  screen: "pilot",
  viewState: {},
  scope: "shared",
  target,
  evidence: {
    url: "https://prototype.example/pilot",
    capturedAt: 1,
    revision: "v1",
    persona: null,
    viewport: { width: 800, height: 600 },
    marker: { x: 0, y: 0, width: 10, height: 10 },
    userAgent: "Browser",
  },
};

function makeSummary(): ThreadSummary {
  return {
    _id: "thread",
    status: "open",
    anchor,
    location: null,
    tags: ["Bug"],
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    unread: false,
    preview: { body: "Hey @claude fix this", authorName: "Dana", authorImageUrl: null },
  };
}

function makeDetail(): ThreadDetail {
  return {
    _id: "thread",
    status: "open",
    anchor,
    tags: ["Bug"],
    capture: { status: "failed", failureReason: "test" },
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    projectId: "project",
    statusChangedByName: null,
    reattachedByName: null,
    readState: { lastReadAt: 1, manualUnread: false },
    messages: [
      {
        _id: "msg1",
        body: "Hey @claude and @Dana check this #bug",
        createdAt: 1,
        editedAt: null,
        revision: "v1",
        author: { name: "Dana", imageUrl: null },
        isMine: true,
        reactions: [],
        mentions: [{ _id: "u_dana", name: "Dana", label: "Dana" }],
        agentMentions: [{ _id: "agent_1", handle: "claude", name: "Claude Code" }],
      },
    ],
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
  });
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function button(rootEl: ParentNode, text: string): HTMLButtonElement | null {
  return [...rootEl.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;
}

test("project owner creates @agent handle, creates webhook, sees secret once, sends test event, and rotates secret", async () => {
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://prototype.example/pilot");
  const state: FakeBackend = {
    project: { _id: "project", name: "Pilot", tags: ["Bug"], createdAt: 1, reviewUrl: null, isOwner: true },
    threads: [makeSummary()],
    thread: makeDetail(),
    tags: { tags: [{ key: "bug", label: "Bug", groupIds: [], grouping: "none", preset: true, lastUsedAt: 1 }], groups: [], canOrganize: true },
    webhooks: { agents: [], hooks: [], deliveries: {} },
    calls: [],
  };
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(
    `critiqs:session:${SIGN_IN}`,
    JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }),
  );
  localStorage.setItem("critiqs:sidebar-open", JSON.stringify(true));

  const deployment: Deployment = {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: SIGN_IN,
    transport: "convex",
    signIn: null,
    webhooks: { allowLocalUrls: false },
  };
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));

  host = document.createElement("critiqs-root");
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  const inner = document.createElement("div");
  shadow.append(inner);
  root = createRoot(inner);

  const renderApp = async () => {
    await act(async () => {
      root!.render(
        <TransportContext.Provider value={fakeTransport(state)}>
          <App
            props={{ projectId: "project", getContext: () => ({ screen: "pilot" }) }}
            deployment={deployment}
            session={session}
            shadow={shadow}
            host={host!}
          />
        </TransportContext.Provider>,
      );
    });
  };
  await renderApp();

  // Open Comment mode and click Tags and AI settings icon.
  await click(shadow.querySelector('button[aria-label="Comment mode"]'));
  await click(shadow.querySelector('button[aria-label="Tags and AI settings"]'));
  const dialog = shadow.querySelector('[role="dialog"][aria-label="Tags and AI"]')!;
  expect(dialog).not.toBeNull();

  // Switch to Webhooks tab.
  await click(button(dialog, "Webhooks"));
  expect(dialog.textContent).toContain("No @agent handles configured yet.");
  expect(dialog.textContent).toContain("No webhooks configured yet.");

  // Ensure no password/secret input fields exist (extension overlay safety check).
  expect(dialog.querySelector('input[type="password"]')).toBeNull();

  // Add an @claude agent handle.
  await click(button(dialog, "Add agent"));
  const inputs = [...dialog.querySelectorAll("input")];
  await setInputValue(inputs[0]!, "claude");
  await setInputValue(inputs[1]!, "Claude Code");
  await click(button(dialog, "Add agent"));
  await renderApp();
  expect(dialog.textContent).toContain("@claude");
  expect(dialog.textContent).toContain("Claude Code");

  // Add a webhook.
  await click(button(dialog, "Add webhook"));
  const hookInputs = [...dialog.querySelectorAll("input")];
  await setInputValue(hookInputs[0]!, "Claude Bot");
  await setInputValue(hookInputs[1]!, "https://hooks.example.com/claude");
  await click(button(dialog, "Create webhook"));
  await renderApp();

  // Secret is revealed once on creation with Copy + Dismiss.
  expect(dialog.textContent).toContain("Save your signing secret");
  expect(dialog.textContent).toContain("whsec_created_");
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  await click(button(dialog, "I saved it"));
  expect(dialog.textContent).not.toContain("whsec_created_");
  expect(dialog.textContent).toContain("whsec_••••");

  // Send test event and verify delivery log shows 200.
  await click(button(dialog, "Send test event"));
  await renderApp();
  expect(dialog.textContent).toContain("Test event delivered");
  expect(dialog.textContent).toContain("webhook.test");
  expect(dialog.textContent).toContain("Delivered · 200");

  // Rotate signing secret with confirmation -> reveals new secret once.
  await click(button(dialog, "Rotate secret"));
  const confirm = dialog.querySelector('[role="alertdialog"]')!;
  expect(confirm).not.toBeNull();
  await click(button(confirm, "Rotate secret"));
  await renderApp();
  expect(dialog.textContent).toContain("whsec_rotated_");
});

test("MessageBody highlights human mentions and badges @agent mentions separately without matching lookalikes", async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MessageBody
        body="Looping @Dana and @claude on #bug, not foo@claude.com or @claudette"
        mentions={[{ _id: "u_dana", name: "Dana", label: "Dana" }]}
        agentMentions={[{ _id: "ag_1", handle: "claude", name: "Claude Code" }]}
      />,
    );
  });
  const human = host.querySelectorAll(".mention:not(.mention-agent)");
  const agents = host.querySelectorAll(".mention.mention-agent");
  expect(human).toHaveLength(1);
  expect(human[0]?.textContent).toBe("@Dana");
  expect(agents).toHaveLength(1);
  expect(agents[0]?.textContent).toContain("@claude");
  expect(agents[0]?.querySelector(".mention-agent-badge")?.textContent).toBe("Agent");
  expect(host.textContent).toContain("foo@claude.com");
  expect(host.textContent).toContain("@claudette");
});
