import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { MessageBody } from "../src/ui/MentionInput.tsx";
import {
  createAnchorFixture,
  createAppHarness,
  createThreadDetailFixture,
  createThreadSummaryFixture,
  DEFAULT_PROJECT,
  findButton,
  setFieldValue,
} from "./app-harness.tsx";
import type { FakeBackend } from "./fake-transport.tsx";

const harness = createAppHarness();
const anchor = createAnchorFixture({
  purposeId: "save",
  label: "Save",
  marker: { x: 0, y: 0, width: 10, height: 10 },
  userAgent: "Browser",
});

function makeSummary() {
  return createThreadSummaryFixture({
    anchor,
    tags: ["Bug"],
    preview: { body: "Hey @claude fix this", authorName: "Dana", authorImageUrl: null },
  });
}

function makeDetail() {
  return createThreadDetailFixture({
    anchor,
    tags: ["Bug"],
    capture: { status: "failed", failureReason: "test" },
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
  });
}

afterEach(async () => {
  await harness.cleanup();
});

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
  });
}

test("project owner creates @agent handle, creates webhook, sees secret once, sends test event, and rotates secret", async () => {
  const state: FakeBackend = {
    project: { ...DEFAULT_PROJECT, tags: ["Bug"] },
    threads: [makeSummary()],
    thread: makeDetail(),
    tags: { tags: [{ key: "bug", label: "Bug", groupIds: [], grouping: "none", preset: true, lastUsedAt: 1 }], groups: [], canOrganize: true },
    webhooks: { agents: [], hooks: [], deliveries: {} },
    calls: [],
  };
  const { shadow, rerender } = await harness.mount({
    backend: state,
    sidebarOpen: true,
    deployment: { webhooks: { allowLocalUrls: false } },
    frames: 0,
  });

  // Open Comment mode and click Tags and AI settings icon.
  await click(shadow.querySelector('button[aria-label="Comment mode"]'));
  await click(shadow.querySelector('button[aria-label="Tags and AI settings"]'));
  const dialog = shadow.querySelector('[role="dialog"][aria-label="Tags and AI"]')!;
  expect(dialog).not.toBeNull();

  // Switch to Webhooks tab.
  await click(findButton(dialog, "Webhooks"));
  expect(dialog.textContent).toContain("No @agent handles configured yet.");
  expect(dialog.textContent).toContain("No webhooks configured yet.");

  // Ensure no password/secret input fields exist (extension overlay safety check).
  expect(dialog.querySelector('input[type="password"]')).toBeNull();

  // Add an @claude agent handle.
  await click(findButton(dialog, "Add agent"));
  const inputs = [...dialog.querySelectorAll("input")];
  await setFieldValue(inputs[0]!, "claude", { change: true });
  await setFieldValue(inputs[1]!, "Claude Code", { change: true });
  await click(findButton(dialog, "Add agent"));
  await rerender({ backend: state });
  expect(dialog.textContent).toContain("@claude");
  expect(dialog.textContent).toContain("Claude Code");

  // Add a webhook.
  await click(findButton(dialog, "Add webhook"));
  const hookInputs = [...dialog.querySelectorAll("input")];
  await setFieldValue(hookInputs[0]!, "Claude Bot", { change: true });
  await setFieldValue(hookInputs[1]!, "https://hooks.example.com/claude", { change: true });
  await click(findButton(dialog, "Create webhook"));
  await rerender({ backend: state });

  // Secret is revealed once on creation with Copy + Dismiss.
  expect(dialog.textContent).toContain("Save your signing secret");
  expect(dialog.textContent).toContain("whsec_created_");
  expect(dialog.querySelector('input[type="password"]')).toBeNull();
  await click(findButton(dialog, "I saved it"));
  expect(dialog.textContent).not.toContain("whsec_created_");
  expect(dialog.textContent).toContain("whsec_••••");

  // Send test event and verify delivery log shows 200.
  await click(findButton(dialog, "Send test event"));
  await rerender({ backend: state });
  expect(dialog.textContent).toContain("Test event delivered");
  expect(dialog.textContent).toContain("webhook.test");
  expect(dialog.textContent).toContain("Delivered · 200");

  // Rotate signing secret with confirmation -> reveals new secret once.
  await click(findButton(dialog, "Rotate secret"));
  const confirm = dialog.querySelector('[role="alertdialog"]')!;
  expect(confirm).not.toBeNull();
  await click(findButton(confirm, "Rotate secret"));
  await rerender({ backend: state });
  expect(dialog.textContent).toContain("whsec_rotated_");
});

test("MessageBody highlights human mentions and badges @agent mentions separately without matching lookalikes", async () => {
  const { container } = await harness.mountNode(
    <MessageBody
      body="Looping @Dana and @claude on #bug, not foo@claude.com or @claudette"
      mentions={[{ _id: "u_dana", name: "Dana", label: "Dana" }]}
      agentMentions={[{ _id: "ag_1", handle: "claude", name: "Claude Code" }]}
    />,
  );
  const human = container.querySelectorAll(".mention:not(.mention-agent)");
  const agents = container.querySelectorAll(".mention.mention-agent");
  expect(human).toHaveLength(1);
  expect(human[0]?.textContent).toBe("@Dana");
  expect(agents).toHaveLength(1);
  expect(agents[0]?.textContent).toContain("@claude");
  expect(agents[0]?.querySelector(".mention-agent-badge")?.textContent).toBe("Agent");
  expect(container.textContent).toContain("foo@claude.com");
  expect(container.textContent).toContain("@claudette");
});
