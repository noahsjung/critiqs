import { afterEach, expect, test } from "bun:test";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Connect, mountShadowRoot } from "../src/connect.tsx";
import { Critiqs } from "../src/Critiqs.tsx";
import { HOST_TAG } from "../src/constants.ts";
import type { CritiqsProps } from "../src/host.ts";
import { projectVisibilityDefaultKey } from "../src/startup-visibility.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const BACKEND = "http://localhost:9999/critiqs";
const PROJECT = "js71q5kzssedhq0rp6myv7zdf58gbb1t";
const OTHER = "p_0123456789abcdef0123456789abcdef";
const realFetch = globalThis.fetch;
const realWarn = console.warn;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  localStorage.clear();
  document.body.innerHTML = "";
});

/** A server in the host app that knows `PROJECT` only; `down` makes it unreachable. */
function fakeBackend({ down = false, projectFailure = false } = {}) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (down) throw new TypeError("Failed to fetch");
    if (url.endsWith("/critiqs/config")) return Response.json({ protocol: 5, transport: "http", signIn: "host", signInUrl: BACKEND });
    if (url.includes("/critiqs/health")) {
      const asked = new URL(url).searchParams.get("projectId");
      return Response.json({ protocol: 5, signIn: "host", ...(asked === null ? {} : { project: asked === PROJECT ? "found" : "missing" }) });
    }
    if (url.endsWith("/me")) return Response.json({ reviewer: projectFailure ? { id: "reviewer", name: "Reviewer", email: "reviewer@example.com" } : null });
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/api/project") && projectFailure) return Response.json({ error: { code: "not-found", message: "Project not found." } }, { status: 404 });
    return Response.json({ error: { code: "not-found", message: "Unknown request." } }, { status: 404 });
  }) as typeof fetch;
  return calls;
}

function warnings() {
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  return lines;
}

async function settle(ms = 30) {
  await act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
}

async function mount(props: CritiqsProps) {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Critiqs {...props} />));
  await settle();
  return {
    rerender: async (next: CritiqsProps) => {
      await act(async () => root.render(<Critiqs {...next} />));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      await settle();
    },
  };
}

const hosts = () => document.querySelectorAll(HOST_TAG);
/** What Critiqs shows: its shadow root's content, without its styles. */
const shownText = () => [...hosts()].map((host) => host.shadowRoot?.querySelector("div")?.textContent ?? "").join("");

test("a missing, empty, or malformed required project ID adds nothing and contacts no backend", async () => {
  // Another app on this site remembered a project; it must not turn Critiqs on.
  localStorage.setItem(`critiqs:project:${BACKEND}`, JSON.stringify(PROJECT));
  for (const projectId of [undefined, "", "   ", "not-a-project", "VITE_CRITIQS_PROJECT_ID", `${PROJECT}!`]) {
    const calls = fakeBackend();
    const warned = warnings();
    const view = await mount({ projectId, requireProjectId: true, backend: BACKEND });
    expect(hosts()).toHaveLength(0);
    expect(calls).toEqual([]);
    // Unset is how Critiqs is turned off; a value that isn't an ID is the developer's mistake.
    expect(warned).toHaveLength(projectId === undefined || projectId.trim() === "" ? 0 : 1);
    if (warned.length > 0) expect(warned[0]).toContain("is not a Critiqs project ID, so Critiqs stays hidden");
    await view.unmount();
  }
});

test("a valid required project shows Critiqs, and turning it off and on again cleans up", async () => {
  const calls = fakeBackend();
  const view = await mount({ projectId: ` ${PROJECT}\n`, requireProjectId: true, backend: BACKEND });
  expect(hosts()).toHaveLength(1);
  expect(calls).toContain(`${BACKEND}/critiqs/health?projectId=${PROJECT}`);
  expect(shownText()).not.toContain("Set up");

  await view.rerender({ projectId: undefined, requireProjectId: true, backend: BACKEND });
  expect(hosts()).toHaveLength(0);
  calls.length = 0;
  await settle(50);
  expect(calls).toEqual([]);

  await view.rerender({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
  expect(hosts()).toHaveLength(1);
  await view.rerender({ projectId: "malformed", requireProjectId: true, backend: BACKEND });
  expect(hosts()).toHaveLength(0);
  await view.rerender({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
  expect(hosts()).toHaveLength(1);
  await view.unmount();
  expect(hosts()).toHaveLength(0);
});

test("a required project the backend doesn't know, or an unreachable backend, stays hidden and tells the developer", async () => {
  fakeBackend();
  let warned = warnings();
  let view = await mount({ projectId: OTHER, requireProjectId: true, backend: BACKEND });
  expect(shownText()).toBe("");
  expect(warned.join("\n")).toContain(`The project ${OTHER} doesn't exist on the Critiqs backend at ${BACKEND}`);
  await view.unmount();

  fakeBackend({ down: true });
  warned = warnings();
  view = await mount({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
  expect(shownText()).not.toContain("can't reach");
  expect(shownText()).toBe("");
  expect(warned.join("\n")).toContain("Critiqs can't reach its backend");
  await view.unmount();
});

test("without requireProjectId, Critiqs keeps showing setup and backend problems as before", async () => {
  fakeBackend({ down: true });
  const warned = warnings();
  const view = await mount({ backend: BACKEND });
  expect(hosts()).toHaveLength(1);
  expect(shownText()).toContain("Critiqs can't reach its backend");
  expect(warned).toEqual([]);
  await view.unmount();
});

test("a project query failure after successful health stays private in required mode, with legacy recovery retained", async () => {
  localStorage.setItem("critiqs:sidebar-open", "true");
  for (const required of [true, false]) {
    const calls = fakeBackend({ projectFailure: true });
    const warned = warnings();
    const view = await mount({ projectId: PROJECT, requireProjectId: required, backend: BACKEND });
    await settle(100);
    expect(calls.some((url) => url.endsWith("/api/project"))).toBe(true);
    if (required) {
      expect(shownText()).toBe("");
      expect(hosts()[0]?.shadowRoot?.querySelector(".toolbar")).toBeNull();
      expect(warned.join("\n")).toContain("isn't available on the Critiqs backend");
      for (const key of [
        new KeyboardEvent("keydown", { key: "c", cancelable: true }),
        new KeyboardEvent("keydown", { key: "\\", ctrlKey: true, cancelable: true }),
        new KeyboardEvent("keydown", { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, cancelable: true }),
      ]) {
        window.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(false);
      }
    } else {
      expect(shownText()).toContain("Project not found");
      expect(shownText()).toContain("Open project setup");
    }
    await view.unmount();
  }
});

/** A backend that answers only when told to, so a test picks the order; like `fetch`, an aborted request rejects unless `deaf`. */
function heldBackend({ deaf = false } = {}) {
  const requests: { url: string; signal: AbortSignal | undefined; answer: (response: Response) => Promise<void> }[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal ?? undefined;
      if (!deaf) signal?.addEventListener("abort", () => reject(signal.reason));
      requests.push({
        url: String(input),
        signal,
        answer: async (response) => {
          resolve(response);
          await settle();
        },
      });
    })) as typeof fetch;
  const to = (part: string, backend = BACKEND) => requests.filter(({ url }) => url.startsWith(`${backend}/critiqs/${part}`));
  return { requests, config: (backend?: string) => to("config", backend), health: (backend?: string) => to("health", backend) };
}

const settings = (backend = BACKEND, protocol = 5) => Response.json({ protocol, transport: "http", signIn: "host", signInUrl: backend });
const project = (status: "found" | "missing", startupVisibility?: string) => Response.json({ project: status, startupVisibility });
const cachedDefault = () => localStorage.getItem(projectVisibilityDefaultKey(PROJECT));

test("a required project's settings and status are asked for together, once each, and nothing shows until both answer", async () => {
  for (const first of ["config", "health"] as const) {
    const backend = heldBackend();
    const view = await mount({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
    // Neither has answered: one waiting for the other would leave a single request here.
    expect(backend.requests.map(({ url }) => url).sort()).toEqual([`${BACKEND}/critiqs/config`, `${BACKEND}/critiqs/health?projectId=${PROJECT}`]);
    const answers = { config: () => backend.config()[0]!.answer(settings()), health: () => backend.health()[0]!.answer(project("found", "visible")) };
    await answers[first]();
    expect(shownText()).toBe("");
    expect(backend.requests).toHaveLength(2);
    await answers[first === "config" ? "health" : "config"]();
    expect(shownText()).not.toBe("");
    expect(cachedDefault()).toBe('"visible"');
    expect(backend.health()).toHaveLength(1);
    await view.unmount();
  }
});

test("the settings' error wins over any project status, whichever answers first, with no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const health of [() => project("missing"), () => project("found", "hidden"), () => new Response("", { status: 500 }), () => new Response("not JSON")]) {
      for (const healthFirst of [true, false]) {
        const backend = heldBackend();
        const warned = warnings();
        const view = await mount({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
        if (healthFirst) await backend.health()[0]!.answer(health());
        expect(warned).toEqual([]);
        await backend.config()[0]!.answer(settings(BACKEND, 4));
        // Told without waiting for the project's status, which is no longer needed.
        expect(warned).toHaveLength(1);
        expect(warned[0]).toContain("runs an older version");
        expect(backend.health()[0]!.signal?.aborted).toBe(true);
        if (!healthFirst) await backend.health()[0]!.answer(health());
        expect(warned).toHaveLength(1);
        expect(shownText()).toBe("");
        expect(cachedDefault()).toBeNull();
        await view.unmount();
      }
    }

    // An address that can't be read is the settings' error too, and nothing is sent.
    const backend = heldBackend();
    const warned = warnings();
    const view = await mount({ projectId: PROJECT, requireProjectId: true, backend: "http://" });
    expect(backend.requests).toEqual([]);
    expect(warned).toHaveLength(1);
    await view.unmount();
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a missing project stays hidden whichever answers first", async () => {
  for (const healthFirst of [true, false]) {
    const backend = heldBackend();
    const warned = warnings();
    const view = await mount({ projectId: PROJECT, requireProjectId: true, backend: BACKEND });
    if (healthFirst) await backend.health()[0]!.answer(project("missing"));
    await backend.config()[0]!.answer(settings());
    expect(shownText()).toBe("");
    if (!healthFirst) await backend.health()[0]!.answer(project("missing"));
    expect(shownText()).toBe("");
    expect(warned.join("\n")).toContain(`The project ${PROJECT} doesn't exist`);
    await view.unmount();
  }
});

test("unmounting, or changing the project or address, stops both requests, and a late answer changes nothing", async () => {
  const elsewhere = "http://localhost:9998/critiqs";
  const start: CritiqsProps = { projectId: PROJECT, requireProjectId: true, backend: BACKEND };
  // `deaf`: answers that arrive although the requests were stopped.
  for (const deaf of [false, true]) {
    for (const next of [null, { ...start, projectId: OTHER }, { ...start, backend: elsewhere }]) {
      localStorage.clear();
      const backend = heldBackend({ deaf });
      const warned = warnings();
      const view = await mount(start);
      const old = [...backend.requests];
      expect(old).toHaveLength(2);
      if (next === null) await view.unmount();
      else await view.rerender(next);
      expect(old.map(({ signal }) => signal?.aborted)).toEqual([true, true]);
      expect(backend.requests).toHaveLength(next === null ? 2 : 4);

      for (const request of old) await request.answer(request.url.includes("/config") ? settings() : project("found", "hidden"));
      expect(shownText()).toBe("");
      expect(cachedDefault()).toBeNull();
      expect(warned).toEqual([]);

      if (next === null) continue;
      const [config, health] = [backend.config(next.backend).at(-1)!, backend.health(next.backend).at(-1)!];
      expect(health.url).toContain(`projectId=${next.projectId}`);
      await config.answer(settings(next.backend));
      await health.answer(project("found", "visible"));
      expect(shownText()).not.toBe("");
      await view.unmount();
    }
  }
});

test("React StrictMode leaves one request of each kind running", async () => {
  const backend = heldBackend();
  const { root, host, shadow } = mountShadowRoot();
  await act(async () =>
    root.render(
      <StrictMode>
        <Connect props={{ projectId: PROJECT, requireProjectId: true, backend: BACKEND }} host={host} shadow={shadow} />
      </StrictMode>,
    ),
  );
  const running = backend.requests.filter(({ signal }) => signal?.aborted !== true).map(({ url }) => url);
  expect(running.sort()).toEqual([`${BACKEND}/critiqs/config`, `${BACKEND}/critiqs/health?projectId=${PROJECT}`]);
  await act(async () => root.unmount());
  expect(backend.requests.every(({ signal }) => signal?.aborted)).toBe(true);
});

test("without a required project ID, only the settings are asked for before Critiqs shows", async () => {
  for (const projectId of [undefined, PROJECT]) {
    const backend = heldBackend();
    const view = await mount({ projectId, backend: BACKEND });
    expect(backend.requests.map(({ url }) => url)).toEqual([`${BACKEND}/critiqs/config`]);
    await view.unmount();
    expect(backend.config()[0]!.signal?.aborted).toBe(true);
  }
});
