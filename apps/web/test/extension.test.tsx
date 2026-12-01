import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act } from "react";
import { askExtension } from "../src/extension.ts";
import { HOSTED_BACKEND_URL } from "../../../packages/react/src/deployment.ts";
import { render } from "./render.tsx";

// The website asking whether this browser has Critiqs's extension, against a
// stand-in for the `chrome.runtime` Chromium gives a page.

const STORE_ID = "abcdefghijklmnopabcdefghijklmnop";
const DEVELOPMENT_ID = "pfdpnmmiemejphfghkalofichdcoandg";

interface Asked {
  id: string;
  message: unknown;
}

/** A page's `chrome.runtime` whose extension answers with `reply`, or never answers when `reply` is "silent". */
function pageRuntime(reply: unknown | "silent", lastError?: { message: string }) {
  const asked: Asked[] = [];
  const runtime = {
    lastError: undefined as { message: string } | undefined,
    sendMessage(id: string, message: unknown, respond: (answer: unknown) => void) {
      asked.push({ id, message });
      if (reply === "silent") return;
      queueMicrotask(() => {
        runtime.lastError = lastError;
        respond(reply);
        runtime.lastError = undefined;
      });
    },
  };
  Object.assign(globalThis, { chrome: { runtime } });
  return asked;
}

const env = process.env;
beforeEach(() => {
  env.VITE_CRITIQS_EXTENSION_ID = STORE_ID;
  delete env.VITE_CRITIQS_BACKEND;
});
afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
  delete env.VITE_CRITIQS_EXTENSION_ID;
  delete env.VITE_CRITIQS_BACKEND;
  jest.useRealTimers();
});

test("the extension's answer makes it present; the website asks it exactly one question", async () => {
  const asked = pageRuntime({ present: true, version: "0.9.0" });
  expect(await askExtension()).toBe("present");
  expect(asked).toEqual([{ id: STORE_ID, message: { type: "critiqs:presence" } }]);
});

test("a browser that gives the page no chrome.runtime, as without any extension listing it or outside Chromium, has no extension", async () => {
  expect(await askExtension()).toBe("absent");
  Object.assign(globalThis, { chrome: {} });
  expect(await askExtension()).toBe("absent");
});

test("Chrome's error when no extension with that ID answers, or an error thrown, means absent", async () => {
  pageRuntime(undefined, { message: "Could not establish connection. Receiving end does not exist." });
  expect(await askExtension()).toBe("absent");
  // Even with what looks like an answer.
  pageRuntime({ present: true }, { message: "The message port closed before a response was received." });
  expect(await askExtension()).toBe("absent");
  Object.assign(globalThis, {
    chrome: {
      runtime: {
        sendMessage() {
          throw new TypeError("Invalid extension id");
        },
      },
    },
  });
  expect(await askExtension()).toBe("absent");
});

test("any answer but { present: true } means absent", async () => {
  for (const reply of [undefined, null, true, "present", { present: "true" }, { present: false }, {}]) {
    pageRuntime(reply);
    expect(await askExtension()).toBe("absent");
  }
});

test("an extension that doesn't answer in time is taken as absent", async () => {
  jest.useFakeTimers();
  pageRuntime("silent");
  const answer = askExtension();
  jest.advanceTimersByTime(1499);
  let settled = false;
  void answer.then(() => (settled = true));
  await Promise.resolve();
  expect(settled).toBe(false);
  jest.advanceTimersByTime(1);
  expect(await answer).toBe("absent");
});

test("which extension is asked: the configured ID; the development build's for another backend; none on Critiqs Cloud without one", async () => {
  delete env.VITE_CRITIQS_EXTENSION_ID;
  let asked = pageRuntime({ present: true, version: "0.9.0" });
  expect(await askExtension()).toBe("absent");
  expect(asked).toEqual([]);

  // Naming Critiqs Cloud's backend is still Critiqs Cloud.
  env.VITE_CRITIQS_BACKEND = `${HOSTED_BACKEND_URL}/`;
  asked = pageRuntime({ present: true, version: "0.9.0" });
  expect(await askExtension()).toBe("absent");
  expect(asked).toEqual([]);

  env.VITE_CRITIQS_BACKEND = "http://127.0.0.1:3210";
  asked = pageRuntime({ present: true, version: "0.9.0" });
  expect(await askExtension()).toBe("present");
  expect(asked.map((ask) => ask.id)).toEqual([DEVELOPMENT_ID]);

  env.VITE_CRITIQS_EXTENSION_ID = STORE_ID;
  asked = pageRuntime({ present: true, version: "0.9.0" });
  await askExtension();
  expect(asked.map((ask) => ask.id)).toEqual([STORE_ID]);
});

// The page keeps one answer in its module, and other test files' pages ask too:
// each hook test takes a fresh copy of the module, as a fresh page would load.
let loads = 0;
let useExtensionPresence: typeof import("../src/extension.ts").useExtensionPresence;
beforeEach(async () => {
  const path = `../src/extension.ts?page=${++loads}`;
  ({ useExtensionPresence } = (await import(path)) as typeof import("../src/extension.ts"));
});

function Presence() {
  return <output>{useExtensionPresence()}</output>;
}

test("the page has one answer, unknown while asking; it asks again when the page comes back into view", async () => {
  let asked = pageRuntime("silent");
  const page = await render(
    <>
      <Presence />
      <Presence />
    </>,
  );
  expect(page.textContent).toBe("unknownunknown");
  expect(asked.length).toBe(1);
  await act(() => new Promise((resolve) => setTimeout(resolve, 1600)));
  expect(page.textContent).toBe("absentabsent");

  // The person installs the extension in another tab and comes back.
  asked = pageRuntime({ present: true, version: "0.9.0" });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(asked.length).toBe(1);
  expect(page.textContent).toBe("presentpresent");
}, 10_000);

test("coming back into view while an earlier question is still out asks again once it settles", async () => {
  // The earlier question, asked before the install, ends without an answer.
  let respond: ((answer: unknown) => void) | null = null;
  const asked: string[] = [];
  Object.assign(globalThis, {
    chrome: {
      runtime: {
        sendMessage(id: string, _message: unknown, answer: (reply: unknown) => void) {
          asked.push(id);
          respond = answer;
        },
      },
    },
  });
  const page = await render(<Presence />);
  expect(asked.length).toBe(1);
  // The person installs the extension in another tab and comes back before the first answer.
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(asked.length).toBe(1);
  await act(async () => {
    respond!(undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(asked.length).toBe(2);
  await act(async () => {
    respond!({ present: true, version: "0.9.0" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(page.textContent).toBe("present");
}, 10_000);
