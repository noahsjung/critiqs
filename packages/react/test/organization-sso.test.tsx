import { afterEach, expect, jest, test } from "bun:test";
import type { OrganizationDetails, OrganizationSsoSettings, OrganizationSsoState, OrganizationSummary } from "@critiqs/core";
import { act, type ReactNode, StrictMode, Suspense, startTransition, use, useLayoutEffect, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { convexTransport } from "../src/convex/transport.tsx";
import { type Deployment, portalReturnArg, resolveDeployment } from "../src/deployment.ts";
import type { Session } from "../src/session.ts";
import { CritiqsRequestError, type QueryState, type SsoTransport, TransportContext } from "../src/transport.ts";
import { OrganizationDialog } from "../src/ui/OrganizationDialog.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// Enterprise SSO on the Organization page, where the backend offers it
// (Critiqs Cloud): admins see its state, turn it on and require it, and open
// or copy WorkOS's Admin Portal link for their IT admin.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const acme: OrganizationSummary = { id: "acme", name: "Acme", role: "admin", plan: "Free", home: true };
const studio: OrganizationSummary = { id: "studio", name: "Studio", role: "member", plan: "Plus", home: false };
const asAdmin: OrganizationDetails = {
  id: "acme",
  name: "Acme",
  role: "admin",
  plan: "Free",
  members: [{ userId: "dana", name: "Dana", imageUrl: null, email: "dana@example.com", role: "admin", projectScope: "all", you: true }],
  invites: [],
};
const asMember: OrganizationDetails = {
  id: "studio",
  name: "Studio",
  role: "member",
  plan: "Plus",
  members: [{ userId: "dana", name: "Dana", imageUrl: null, email: null, role: "member", projectScope: "all", you: true }],
  invites: [],
};
const settings = (overrides: Partial<OrganizationSsoSettings> = {}): OrganizationSsoState => ({
  configured: true,
  sso: { domains: ["acme.com", "acme.io"], workosOrganizationId: "org_01", workosConnectionId: "conn_01", enabled: false, enforced: false, updatedAt: 1, ...overrides },
});
const UNCONFIGURED: OrganizationSsoState = { configured: false, sso: null };
const LINK = "https://setup.workos.example/portal/launch?secret=abc";

type Call = { name: string; args: unknown };

/** A backend's SSO: live state the page reads, and changes that resolve when the test says, or at once. */
function fakeSso(initial: QueryState<OrganizationSsoState>) {
  let state = initial;
  const listeners = new Set<() => void>();
  const calls: Call[] = [];
  const publish = (next: QueryState<OrganizationSsoState>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const control = {
    calls,
    publish,
    /** Changes the state without telling the page, which reads it the next time it draws. */
    replace: (next: QueryState<OrganizationSsoState>) => void (state = next),
    /** Replaces how each change answers; by default they succeed and update the state, as the backend does. */
    setEnabled: async (args: Parameters<SsoTransport["setEnabled"]>[0]) => {
      if (state.status !== "ready" || state.data.sso === null) return;
      if ("enforced" in args && args.enforced && !state.data.sso.enabled) throw new CritiqsRequestError("invalid", "Turn on SSO before requiring it.");
      const { organizationId: _, ...change } = args;
      publish({ status: "ready", data: { configured: true, sso: { ...state.data.sso, ...change } } });
    },
    portalLink: async (_args: { organizationId: string; intent?: "sso" | "dsync"; returnUrl?: string }) => ({ link: LINK }),
  };
  const transport: SsoTransport = {
    useSso: (organizationId) => {
      const current = useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => state,
      );
      calls.push({ name: "useSso", args: organizationId });
      return current;
    },
    setEnabled: (args) => {
      calls.push({ name: "setEnabled", args });
      return control.setEnabled(args);
    },
    portalLink: (args) => {
      calls.push({ name: "portalLink", args });
      return control.portalLink(args);
    },
  };
  return { transport, control };
}

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function backend(overrides: Partial<FakeBackend> = {}): FakeBackend {
  return { project: undefined, threads: [], organizations: [acme], organizationDetails: { acme: asAdmin, studio: asMember }, calls: [], ...overrides };
}

let root: Root | null = null;
let container: HTMLElement | null = null;
const originalOpen = window.open;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
let faking = false;
afterEach(async () => {
  jest.useRealTimers();
  faking = false;
  dialogShown = true;
  suspendWith = null;
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  window.open = originalOpen;
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem = originalClipboardItem;
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => true });
});

/** The Organization dialog as Dana sees it, with `sso` as the backend's SSO when given; `strict` draws it under StrictMode. */
async function render(
  data: FakeBackend,
  sso: SsoTransport | undefined,
  { notify = () => undefined, onClose = () => undefined, strict = false }: { notify?: (message: string) => void; onClose?: () => void; strict?: boolean } = {},
) {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const transport = { ...fakeTransport(data), ...(sso === undefined ? {} : { sso }) };
  tree = () => {
    const drawn = (
      <Suspense fallback={null}>
        {dialogShown && (
          <TransportContext.Provider value={transport}>
            <OrganizationDialog projectOrganizationId="acme" projectId="project" onClose={onClose} notify={notify} />
          </TransportContext.Provider>
        )}
        {suspendWith !== null && <Suspender promise={suspendWith} />}
        <CommitProbe />
      </Suspense>
    );
    return strict ? <StrictMode>{drawn}</StrictMode> : drawn;
  };
  redraw = async () => {
    await act(async () => root!.render(tree()));
    await settle();
  };
  await redraw();
  return container;
}

/** Draws the dialog again, as after the backend's organization data changed. */
let redraw: () => Promise<void> = async () => undefined;
let tree: () => ReactNode = () => null;
/** Whether the host app still shows the dialog; false as when it closes it. */
let dialogShown = true;
/** While set, the next draw suspends after drawing the dialog, so React throws that draw away. */
let suspendWith: Promise<never> | null = null;
function Suspender({ promise }: { promise: Promise<never> }) {
  return use(promise);
}

/** Run once by the next commit's layout effects: after React commits a page, before its useEffect callbacks run. */
let onCommit: (() => void) | null = null;
function CommitProbe() {
  useLayoutEffect(() => {
    const run = onCommit;
    onCommit = null;
    if (run === null) return;
    run();
    // Holding the commit past the scheduler's 5ms slice makes React yield before running effects, so
    // promise callbacks queued by `run` go first, as they do when a page's effects wait for paint.
    const until = performance.now() + 20;
    while (performance.now() < until);
  });
  return null;
}

/**
 * Draws the dialog again outside act, as a backend update does, and calls
 * `commit` once the new page is committed but before its effects run.
 */
async function redrawCommitted(commit: () => void) {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const order: string[] = [];
  onCommit = () => {
    order.push("commit");
    commit();
  };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    root!.render(tree());
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
  expect(order).toEqual(["commit"]);
  await settle();
}

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => (faking ? void jest.advanceTimersByTime(10) : new Promise((resolve) => setTimeout(resolve, 10))));
}

async function click(element: Element | null | undefined) {
  if (element == null) throw new Error("Nothing to click");
  await act(async () => (element as HTMLElement).click());
  await settle();
}

const navRow = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>("button.ds-nav-row")].find((row) => row.querySelector(".label")?.textContent === label) ?? null;
const navValue = (scope: ParentNode, label: string) => navRow(scope, label)?.querySelector(".value")?.textContent ?? null;
const heading = (scope: ParentNode) => scope.querySelector(".ds-dialog-header h3")?.textContent ?? null;
const switchFor = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((candidate) => scope.querySelector(`[id="${candidate.getAttribute("aria-labelledby")}"]`)?.textContent === label) ?? null;
const alert = (scope: ParentNode) => scope.querySelector('[role="alert"]')?.textContent ?? null;
const back = (scope: ParentNode) => scope.querySelector<HTMLButtonElement>('button[aria-label="Back"]');

async function openSsoPage(state: QueryState<OrganizationSsoState>, options: { notify?: (message: string) => void; onClose?: () => void } = {}) {
  const sso = fakeSso(state);
  const page = await render(backend(), sso.transport, options);
  await click(navRow(page, "Enterprise SSO"));
  expect(heading(page)).toBe("Enterprise SSO");
  return { page, ...sso };
}

test("the Enterprise SSO row is only for admins, and only where the backend offers SSO", async () => {
  // A backend without SSO, as every one but Critiqs Cloud.
  let page = await render(backend(), undefined);
  expect(heading(page)).toBe("Acme");
  expect(navRow(page, "Enterprise SSO")).toBeNull();
  await act(async () => root!.unmount());
  container!.remove();

  // A member of an organization never sees it, and nothing asks the backend for it.
  const sso = fakeSso({ status: "ready", data: settings() });
  page = await render(backend({ organizations: [studio] }), sso.transport);
  expect(heading(page)).toBe("Studio");
  expect(navRow(page, "Enterprise SSO")).toBeNull();
  expect(sso.control.calls).toEqual([]);
});

test("the row shows the organization's SSO in one word, and nothing while it loads or fails", async () => {
  const sso = fakeSso({ status: "loading" });
  const page = await render(backend(), sso.transport);
  expect(navRow(page, "Enterprise SSO")).not.toBeNull();
  expect(navValue(page, "Enterprise SSO")).toBeNull();
  expect(sso.control.calls[0]).toEqual({ name: "useSso", args: "acme" });

  const cases: [QueryState<OrganizationSsoState>, string | null][] = [
    [{ status: "ready", data: UNCONFIGURED }, "Not set up"],
    [{ status: "ready", data: settings({ enabled: false, enforced: true }) }, "Off"],
    [{ status: "ready", data: settings({ enabled: true, enforced: false }) }, "On"],
    [{ status: "ready", data: settings({ enabled: true, enforced: true }) }, "Required"],
    [{ status: "error", code: "forbidden", message: "Only the organization's admins can manage its enterprise SSO." }, null],
  ];
  for (const [state, value] of cases) {
    await act(async () => sso.control.publish(state));
    expect(navValue(page, "Enterprise SSO")).toBe(value);
  }
});

test("the page says how SSO gets set up before the operator has, and shows loading and failures", async () => {
  const { page, control } = await openSsoPage({ status: "loading" });
  expect(page.textContent).toContain("Loading…");

  // Screen readers announce a failure to load, as they do a failed change.
  await act(async () => control.publish({ status: "error", code: "forbidden", message: "Only the organization's admins can manage its enterprise SSO." }));
  expect(alert(page)).toBe("Only the organization's admins can manage its enterprise SSO.");
  expect(page.querySelector(".error")?.getAttribute("role")).toBe("alert");

  await act(async () => control.publish({ status: "ready", data: UNCONFIGURED }));
  const note = page.querySelector(".ds-page > .note")?.textContent ?? "";
  expect(note).toContain("Okta, Entra ID, or another SAML or OIDC provider");
  expect(note).toContain("once its domain is verified");
  expect(page.querySelector('button[role="switch"]')).toBeNull();
  expect(navRow(page, "Open IT setup portal")).toBeNull();

  // Back returns to the organization.
  await click(back(page));
  expect(heading(page)).toBe("Acme");
});

test("a configured organization lists its domains, its two switches, and the IT setup rows", async () => {
  const { page } = await openSsoPage({ status: "ready", data: settings({ enabled: true, enforced: false }) });
  const domains = page.querySelector('[role="group"][aria-label="Domains"]')!;
  expect(domains.querySelector(".ds-group-label")?.textContent).toBe("Domains");
  expect([...domains.querySelectorAll(".ds-row")].map((row) => row.textContent)).toEqual(["acme.com", "acme.io"]);
  expect(switchFor(page, "Enable SSO")!.getAttribute("aria-checked")).toBe("true");
  expect(switchFor(page, "Require SSO")!.getAttribute("aria-checked")).toBe("false");
  expect(switchFor(page, "Require SSO")!.disabled).toBe(false);
  expect(page.textContent).toContain("Requiring SSO turns off email-code sign-in for addresses on these domains.");
  expect(navRow(page, "Open IT setup portal")).not.toBeNull();
  expect(navRow(page, "Copy setup link for IT")).not.toBeNull();
});

test("Enable SSO saves at once with a toast, and a failure shows at the top and leaves the switch as it was", async () => {
  const toasts: string[] = [];
  const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
  // Require SSO waits for SSO to be on.
  expect(switchFor(page, "Require SSO")!.disabled).toBe(true);

  await click(switchFor(page, "Enable SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled")).toEqual([{ name: "setEnabled", args: { organizationId: "acme", enabled: true } }]);
  expect(toasts).toEqual(["Enterprise SSO turned on"]);
  expect(switchFor(page, "Enable SSO")!.getAttribute("aria-checked")).toBe("true");
  expect(switchFor(page, "Require SSO")!.disabled).toBe(false);
  expect(navValue(page, "Enterprise SSO")).toBeNull();

  control.setEnabled = async () => {
    throw new CritiqsRequestError("forbidden", "Only the organization's admins can manage its enterprise SSO.");
  };
  await click(switchFor(page, "Enable SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled").at(-1)).toEqual({ name: "setEnabled", args: { organizationId: "acme", enabled: false } });
  expect(alert(page)).toBe("Only the organization's admins can manage its enterprise SSO.");
  // The error sits above the settings, right under the header.
  expect(page.querySelector(".ds-dialog-header")!.nextElementSibling?.getAttribute("role")).toBe("alert");
  expect(switchFor(page, "Enable SSO")!.getAttribute("aria-checked")).toBe("true");
  expect(toasts).toEqual(["Enterprise SSO turned on"]);

  // The next change clears it.
  control.setEnabled = async () => undefined;
  await click(switchFor(page, "Enable SSO"));
  expect(alert(page)).toBeNull();
  expect(toasts).toEqual(["Enterprise SSO turned on", "Enterprise SSO turned off"]);
});

test("Require SSO saves only whether it is required, with its own toasts", async () => {
  const toasts: string[] = [];
  const { page, control } = await openSsoPage({ status: "ready", data: settings({ enabled: true }) }, { notify: (message) => toasts.push(message) });
  await click(switchFor(page, "Require SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled")).toEqual([{ name: "setEnabled", args: { organizationId: "acme", enforced: true } }]);
  expect(switchFor(page, "Require SSO")!.getAttribute("aria-checked")).toBe("true");
  expect(toasts).toEqual(["SSO required for claimed domains"]);

  await click(switchFor(page, "Require SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled").at(-1)).toEqual({ name: "setEnabled", args: { organizationId: "acme", enforced: false } });
  expect(toasts).toEqual(["SSO required for claimed domains", "Email-code sign-in allowed again"]);

  control.setEnabled = async () => {
    throw new CritiqsRequestError("not-found", "Enterprise SSO is not configured for this organization.");
  };
  await click(switchFor(page, "Require SSO"));
  expect(alert(page)).toBe("Enterprise SSO is not configured for this organization.");
  expect(switchFor(page, "Require SSO")!.getAttribute("aria-checked")).toBe("false");
});

test("while a change saves, the switches and portal rows wait for it", async () => {
  const { page, control } = await openSsoPage({ status: "ready", data: settings({ enabled: true }) });
  const saving = deferred<void>();
  control.setEnabled = () => saving.promise;
  await click(switchFor(page, "Enable SSO"));
  expect(switchFor(page, "Enable SSO")!.disabled).toBe(true);
  expect(switchFor(page, "Require SSO")!.disabled).toBe(true);
  expect(navRow(page, "Open IT setup portal")!.disabled).toBe(true);
  expect(navRow(page, "Copy setup link for IT")!.disabled).toBe(true);
  await act(async () => saving.resolve());
  await settle();
  expect(switchFor(page, "Enable SSO")!.disabled).toBe(false);
});

test("Open IT setup portal opens WorkOS's one-time link in a new tab without the page behind it, and keeps the link in case no tab opened", async () => {
  const opened: unknown[][] = [];
  // With noopener, browsers return null whether or not the tab opened.
  window.open = ((...args: unknown[]) => {
    opened.push(args);
    return null;
  }) as typeof window.open;
  const { page, control } = await openSsoPage({ status: "ready", data: settings() });
  await click(navRow(page, "Open IT setup portal"));
  expect(control.calls.filter((call) => call.name === "portalLink")).toEqual([{ name: "portalLink", args: { organizationId: "acme", intent: "sso" } }]);
  expect(opened).toEqual([[LINK, "_blank", "noopener,noreferrer"]]);
  const fallback = page.querySelector<HTMLAnchorElement>(`a[href="${LINK}"]`)!;
  expect(fallback.textContent).toBe("open the portal here");
  expect(fallback.target).toBe("_blank");
  expect(fallback.rel).toBe("noopener noreferrer");
  expect(fallback.closest(".note")!.textContent).toBe("If no tab opened, open the portal here. The link works for 5 minutes.");
});

test("a portal link the backend refuses shows its failure at the top and opens nothing", async () => {
  const opened: unknown[] = [];
  window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
  const { page, control } = await openSsoPage({ status: "ready", data: settings() });
  control.portalLink = async () => {
    throw new CritiqsRequestError("unavailable", "Enterprise SSO is not configured on this deployment.");
  };
  await click(navRow(page, "Open IT setup portal"));
  expect(alert(page)).toBe("Enterprise SSO is not configured on this deployment.");
  expect(opened).toEqual([]);
  expect(page.querySelector("a[href]")).toBeNull();

  await click(navRow(page, "Copy setup link for IT"));
  expect(alert(page)).toBe("Enterprise SSO is not configured on this deployment.");
  expect(page.querySelector("input.field")).toBeNull();
});

test("Copy setup link for IT copies the link with a toast, and shows it to copy by hand when the browser refuses", async () => {
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  const toasts: string[] = [];
  const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
  await click(navRow(page, "Copy setup link for IT"));
  expect(control.calls.filter((call) => call.name === "portalLink")).toEqual([{ name: "portalLink", args: { organizationId: "acme", intent: "sso" } }]);
  expect(copied).toEqual([LINK]);
  expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
  expect(page.querySelector("input.field")).toBeNull();

  // A page whose policy refuses the clipboard, and no fallback copy either.
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("Not allowed")) } });
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  await click(navRow(page, "Copy setup link for IT"));
  expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
  const field = page.querySelector<HTMLInputElement>("input.field")!;
  expect(field.value).toBe(LINK);
  expect(field.readOnly).toBe(true);
  expect(field.closest("label")!.textContent).toBe("Setup link for IT (valid for 5 minutes)");
  expect(alert(page)).toBeNull();
});

test("the clipboard is handed the link during the click, before the backend answers, as Safari requires", async () => {
  const written: Promise<string>[] = [];
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items: { items: Record<string, Promise<Blob>> }[]) => {
        const text = items[0]!.items["text/plain"]!.then((blob) => blob.text());
        written.push(text);
        await text;
      },
      writeText: async () => undefined,
    },
  });
  const toasts: string[] = [];
  const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
  const link = deferred<{ link: string }>();
  control.portalLink = () => link.promise;
  await click(navRow(page, "Copy setup link for IT"));
  expect(written.length).toBe(1);
  expect(toasts).toEqual([]);
  await act(async () => link.resolve({ link: LINK }));
  await settle();
  expect(await written[0]).toBe(LINK);
  expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
});

test("leaving the page or closing the dialog before a change or link arrives reports nothing and opens nothing", async () => {
  const opened: unknown[] = [];
  window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
  const toasts: string[] = [];
  const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });

  // A portal link that arrives after Back opens no tab.
  const link = deferred<{ link: string }>();
  control.portalLink = () => link.promise;
  await click(navRow(page, "Open IT setup portal"));
  await click(back(page));
  expect(heading(page)).toBe("Acme");
  await act(async () => link.resolve({ link: LINK }));
  await settle();
  expect(opened).toEqual([]);

  // A change that fails after Back shows no stale error when the page opens again.
  const failing = deferred<void>();
  control.setEnabled = () => failing.promise;
  await click(navRow(page, "Enterprise SSO"));
  await click(switchFor(page, "Enable SSO"));
  await click(back(page));
  await act(async () => failing.reject(new Error("Refused.")));
  await settle();
  await click(navRow(page, "Enterprise SSO"));
  expect(alert(page)).toBeNull();
  expect(page.querySelector("a[href]")).toBeNull();

  // A change that succeeds after the dialog closed says nothing.
  const saving = deferred<void>();
  control.setEnabled = () => saving.promise;
  await click(switchFor(page, "Enable SSO"));
  await act(async () => root!.unmount());
  root = null;
  await act(async () => saving.resolve());
  await settle();
  expect(toasts).toEqual([]);
});

test("the backend's configuration turns SSO on, and the portal links back only from Critiqs's website", async () => {
  const config = (extra: object) =>
    (async () => Response.json({ signInUrl: "https://team.convex.site", protocol: 5, ...extra })) as unknown as typeof fetch;
  expect((await resolveDeployment("https://team.convex.cloud", config({ sso: true }))).sso).toBe(true);
  expect("sso" in (await resolveDeployment("https://team.convex.cloud", config({})))).toBe(false);
  expect("sso" in (await resolveDeployment("https://team.convex.cloud", config({ sso: "yes" })))).toBe(false);

  const cloud = { website: "https://critiqs.example" } as Deployment;
  expect(portalReturnArg(cloud, "https://critiqs.example/projects/abc?tab=1#key")).toEqual({ returnUrl: "https://critiqs.example/projects/abc" });
  // In a customer's prototype, the backend would refuse its address, so none is sent.
  expect(portalReturnArg(cloud, "https://prototype.example/pilot")).toEqual({});
  expect(portalReturnArg({} as Deployment, "https://critiqs.example/projects")).toEqual({});
  expect(portalReturnArg(cloud, undefined)).toEqual({});
});

test("Require SSO on a page that missed another admin turning SSO off never turns it back on", async () => {
  const toasts: string[] = [];
  // This page shows SSO on; another admin has since turned it off, and the page hasn't heard yet.
  const { page, control } = await openSsoPage({ status: "ready", data: settings({ enabled: true }) }, { notify: (message) => toasts.push(message) });
  let server = { enabled: false, enforced: false };
  control.setEnabled = async ({ organizationId: _, ...change }) => {
    // As sso:setEnabled: each setting left out stays as the server has it, and requiring SSO while it is off is refused.
    if (!("enabled" in change) && change.enforced && !server.enabled) throw new CritiqsRequestError("invalid", "Turn on SSO before requiring it.");
    server = { ...server, ...change };
  };
  await click(switchFor(page, "Require SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled")).toEqual([{ name: "setEnabled", args: { organizationId: "acme", enforced: true } }]);
  expect(server).toEqual({ enabled: false, enforced: false });
  expect(alert(page)).toBe("Turn on SSO before requiring it.");
  expect(toasts).toEqual([]);

  // Enable SSO sends only whether SSO is on, never whether it is required.
  await click(switchFor(page, "Enable SSO"));
  expect(control.calls.filter((call) => call.name === "setEnabled").at(-1)).toEqual({ name: "setEnabled", args: { organizationId: "acme", enabled: false } });
  expect(server).toEqual({ enabled: false, enforced: false });
});

test("Convex sends each SSO switch as its one setting", async () => {
  const sent: unknown[] = [];
  const client = {
    mutation: async (reference: unknown, args: unknown) => {
      sent.push([getFunctionName(reference as never), args]);
      return null;
    },
  } as unknown as ConvexReactClient;
  const sso = convexTransport(client, { siteUrl: "https://example.convex.site", backendUrl: "https://example.convex.cloud", transport: "convex", sso: true } as Deployment, session).sso!;
  await sso.setEnabled({ organizationId: "acme", enforced: true });
  await sso.setEnabled({ organizationId: "acme", enabled: false });
  expect(sent).toEqual([
    ["sso:setEnabled", { organizationId: "acme", enforced: true }],
    ["sso:setEnabled", { organizationId: "acme", enabled: false }],
  ]);
});

const session = { fetchAccessToken: async () => "token" } as unknown as Session;
const BETA_LINK = "https://setup.workos.example/portal/launch?secret=beta";
const beta: OrganizationSummary = { id: "beta", name: "Beta", role: "admin", plan: "Free", home: false };
const betaAdmin: OrganizationDetails = { ...asAdmin, id: "beta", name: "Beta" };

/** A clipboard that records what it holds, in the order written, through `writeText` or, as Safari, `write` with a promised item. */
function recordingClipboard(kind: "writeText" | "ClipboardItem") {
  const copied: string[] = [];
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem =
    kind === "ClipboardItem"
      ? class {
          constructor(readonly items: Record<string, Promise<Blob>>) {}
        }
      : undefined;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items: { items: Record<string, Promise<Blob>> }[]) => void copied.push(await (await items[0]!.items["text/plain"]!).text()),
      writeText: async (text: string) => void copied.push(text),
    },
  });
  return copied;
}

test("a link for an earlier organization that arrives late never replaces a later organization's on the clipboard", async () => {
  for (const kind of ["writeText", "ClipboardItem"] as const) {
    const copied = recordingClipboard(kind);
    const toasts: string[] = [];
    const sso = fakeSso({ status: "ready", data: settings() });
    const acmeLink = deferred<{ link: string }>();
    sso.control.portalLink = async (args) => (args.organizationId === "acme" ? acmeLink.promise : { link: BETA_LINK });
    const page = await render(backend({ organizations: [acme, beta], organizationDetails: { acme: asAdmin, beta: betaAdmin } }), sso.transport, {
      notify: (message) => toasts.push(message),
    });
    expect(heading(page)).toBe("Organizations");

    // Copy Acme's link, which takes a while, then go to Beta and copy its link.
    await click(navRow(page, "Acme"));
    await click(navRow(page, "Enterprise SSO"));
    await click(navRow(page, "Copy setup link for IT"));
    await click(back(page));
    await click(back(page));
    await click(navRow(page, "Beta"));
    await click(navRow(page, "Enterprise SSO"));
    await click(navRow(page, "Copy setup link for IT"));
    expect(copied).toEqual([BETA_LINK]);
    expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);

    // Acme's link arrives: the clipboard keeps Beta's, and nothing on the page speaks for Acme.
    await act(async () => acmeLink.resolve({ link: LINK }));
    await settle();
    expect(copied).toEqual([BETA_LINK]);
    expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
    expect(heading(page)).toBe("Enterprise SSO");
    expect(alert(page)).toBeNull();
    expect(page.querySelector("input.field")).toBeNull();

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a portal link that arrives after the admin lost admin access opens no tab and shows nothing", async () => {
  for (const outcome of ["arrives", "fails"] as const) {
    const opened: unknown[] = [];
    window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
    const data = backend({ organizationDetails: { acme: asAdmin } });
    const sso = fakeSso({ status: "ready", data: settings() });
    const page = await render(data, sso.transport);
    await click(navRow(page, "Enterprise SSO"));
    const link = deferred<{ link: string }>();
    sso.control.portalLink = () => link.promise;
    await click(navRow(page, "Open IT setup portal"));

    // Another admin makes Dana a member: the SSO page goes away.
    data.organizations = [{ ...acme, role: "member" }];
    data.organizationDetails = { acme: { ...asAdmin, role: "member", members: [{ ...asAdmin.members[0]!, role: "member" }] } };
    await redraw();
    expect(heading(page)).toBe("Acme");
    expect(navRow(page, "Enterprise SSO")).toBeNull();

    await act(async () => (outcome === "arrives" ? link.resolve({ link: LINK }) : link.reject(new CritiqsRequestError("forbidden", "Only the organization's admins can manage its enterprise SSO."))));
    await settle();
    expect(opened).toEqual([]);
    expect(alert(page)).toBeNull();
    expect(page.querySelector("a[href]")).toBeNull();

    // Made an admin again, the dialog returns to the SSO page, and it starts clean.
    data.organizations = [acme];
    data.organizationDetails = { acme: asAdmin };
    await redraw();
    expect(heading(page)).toBe("Enterprise SSO");
    expect(alert(page)).toBeNull();
    expect(page.querySelector("a[href]")).toBeNull();

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

/** Each portal action, with what it should never do for a page that is gone: open a tab, or write the clipboard by either API. */
const PORTAL_ACTIONS = [
  { action: "Open IT setup portal", clipboard: "writeText" },
  { action: "Copy setup link for IT", clipboard: "writeText" },
  { action: "Copy setup link for IT", clipboard: "ClipboardItem" },
] as const;

test("a portal link that arrives right after the render that took admin away, before effects run, opens no tab and copies nothing", async () => {
  for (const { action, clipboard } of PORTAL_ACTIONS) {
    const opened: unknown[] = [];
    window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
    const copied = recordingClipboard(clipboard);
    const toasts: string[] = [];
    const data = backend({ organizationDetails: { acme: asAdmin } });
    const sso = fakeSso({ status: "ready", data: settings() });
    const page = await render(data, sso.transport, { notify: (message) => toasts.push(message) });
    await click(navRow(page, "Enterprise SSO"));
    const link = deferred<{ link: string }>();
    sso.control.portalLink = () => link.promise;
    await click(navRow(page, action));

    // Another admin makes Dana a member, and the link arrives as soon as that page is committed.
    data.organizations = [{ ...acme, role: "member" }];
    data.organizationDetails = { acme: { ...asAdmin, role: "member", members: [{ ...asAdmin.members[0]!, role: "member" }] } };
    await redrawCommitted(() => link.resolve({ link: LINK }));

    expect(heading(page)).toBe("Acme");
    expect(navRow(page, "Enterprise SSO")).toBeNull();
    expect(opened).toEqual([]);
    expect(copied).toEqual([]);
    expect(toasts).toEqual([]);
    expect(alert(page)).toBeNull();
    expect(page.querySelector("a[href], input.field")).toBeNull();

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a portal link that arrives right after the render that replaced the WorkOS organization, before effects run, opens no tab and copies nothing", async () => {
  for (const { action, clipboard } of PORTAL_ACTIONS) {
    const opened: unknown[] = [];
    window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
    const copied = recordingClipboard(clipboard);
    const toasts: string[] = [];
    const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
    const link = deferred<{ link: string }>();
    control.portalLink = () => link.promise;
    await click(navRow(page, action));

    // The operator moves Acme to another WorkOS organization, and org_01's link arrives as soon as that page is committed.
    control.replace({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) });
    await redrawCommitted(() => link.resolve({ link: LINK }));

    expect(heading(page)).toBe("Enterprise SSO");
    expect(opened).toEqual([]);
    expect(copied).toEqual([]);
    expect(toasts).toEqual([]);
    expect(alert(page)).toBeNull();
    expect(page.querySelector("a[href], input.field")).toBeNull();

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a portal link that arrives right after the host app closed the dialog, before effects run, opens no tab and copies nothing", async () => {
  for (const { action, clipboard } of PORTAL_ACTIONS) {
    const opened: unknown[] = [];
    window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
    const copied = recordingClipboard(clipboard);
    const toasts: string[] = [];
    const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
    const link = deferred<{ link: string }>();
    control.portalLink = () => link.promise;
    await click(navRow(page, action));

    // The host app closes the dialog, and the link arrives as soon as React has removed it.
    dialogShown = false;
    await redrawCommitted(() => link.resolve({ link: LINK }));

    expect(page.textContent).toBe("");
    expect(opened).toEqual([]);
    expect(copied).toEqual([]);
    expect(toasts).toEqual([]);

    dialogShown = true;
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a draw React throws away while the SSO page stays shown leaves the portal link it asked for working", async () => {
  for (const { action, clipboard } of PORTAL_ACTIONS) {
    const opened: unknown[] = [];
    window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
    const copied = recordingClipboard(clipboard);
    const toasts: string[] = [];
    const { page, control } = await openSsoPage({ status: "ready", data: settings() }, { notify: (message) => toasts.push(message) });
    const link = deferred<{ link: string }>();
    control.portalLink = () => link.promise;
    await click(navRow(page, action));

    // A draw that reads another WorkOS organization suspends, so React throws it away and keeps the page it shows.
    control.replace({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) });
    suspendWith = new Promise<never>(() => undefined);
    await act(async () => startTransition(() => root!.render(tree())));
    control.replace({ status: "ready", data: settings() });

    await act(async () => link.resolve({ link: LINK }));
    await settle();
    expect(heading(page)).toBe("Enterprise SSO");
    expect(alert(page)).toBeNull();
    if (action === "Open IT setup portal") {
      expect(opened).toEqual([[LINK, "_blank", "noopener,noreferrer"]]);
      expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
    } else {
      expect(copied).toEqual([LINK]);
      expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
    }

    suspendWith = null;
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("under StrictMode, portal links open and copy, and one that arrives after Back opens nothing", async () => {
  const opened: unknown[] = [];
  window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
  const copied = recordingClipboard("writeText");
  const toasts: string[] = [];
  const sso = fakeSso({ status: "ready", data: settings() });
  const page = await render(backend(), sso.transport, { strict: true, notify: (message) => toasts.push(message) });
  await click(navRow(page, "Enterprise SSO"));
  expect(heading(page)).toBe("Enterprise SSO");

  await click(navRow(page, "Open IT setup portal"));
  expect(opened).toEqual([[LINK, "_blank", "noopener,noreferrer"]]);
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
  await click(navRow(page, "Copy setup link for IT"));
  expect(copied).toEqual([LINK]);
  expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);

  // A new WorkOS organization still takes the shown link away.
  await click(navRow(page, "Open IT setup portal"));
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
  await act(async () => sso.control.publish({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) }));
  await settle();
  expect(page.querySelector("a[href]")).toBeNull();

  const link = deferred<{ link: string }>();
  sso.control.portalLink = () => link.promise;
  await click(navRow(page, "Open IT setup portal"));
  await click(back(page));
  await act(async () => link.resolve({ link: LINK }));
  await settle();
  expect(heading(page)).toBe("Acme");
  expect(opened).toHaveLength(2);
});

test("when the browser refuses the promised link after the page went or changed, nothing copies it another way", async () => {
  for (const change of ["none", "demoted", "workos"] as const) {
    const written: string[] = [];
    const refuse = deferred<void>();
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        // Takes the link, then refuses it, as a browser may once the page lost focus.
        write: async (items: { items: Record<string, Promise<Blob>> }[]) => {
          await items[0]!.items["text/plain"];
          await refuse.promise;
          throw new DOMException("Write permission denied.", "NotAllowedError");
        },
        writeText: async (text: string) => void written.push(text),
      },
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => written.push("execCommand") > 0 });
    const toasts: string[] = [];
    const data = backend({ organizationDetails: { acme: asAdmin } });
    const sso = fakeSso({ status: "ready", data: settings() });
    const page = await render(data, sso.transport, { notify: (message) => toasts.push(message) });
    await click(navRow(page, "Enterprise SSO"));
    // The link arrives at once, for this page, and the browser holds on to it.
    await click(navRow(page, "Copy setup link for IT"));
    expect(written).toEqual([]);

    if (change === "demoted") {
      data.organizations = [{ ...acme, role: "member" }];
      data.organizationDetails = { acme: { ...asAdmin, role: "member", members: [{ ...asAdmin.members[0]!, role: "member" }] } };
      await redraw();
      expect(heading(page)).toBe("Acme");
    } else if (change === "workos") {
      await act(async () => sso.control.publish({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) }));
      await settle();
    }
    await act(async () => refuse.resolve());
    await settle();

    if (change === "none") {
      // Still on the page it was asked from, the link is copied the other way.
      expect(written).toEqual([LINK]);
      expect(toasts).toEqual(["Setup link copied (valid for 5 minutes)"]);
    } else {
      expect(written).toEqual([]);
      expect(toasts).toEqual([]);
      expect(page.querySelector("input.field")).toBeNull();
      expect(alert(page)).toBeNull();
    }

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a refused copy shows the link only for what is left of its 5 minutes from when the backend made it", async () => {
  jest.useFakeTimers();
  faking = true;
  for (const refusedAfter of [5 * 60_000 + 1, 200_000]) {
    const refuse = deferred<void>();
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        // Holds the link, as a browser asking for permission, then refuses it; the other ways refuse too.
        write: async (items: { items: Record<string, Promise<Blob>> }[]) => {
          await items[0]!.items["text/plain"];
          await refuse.promise;
          throw new DOMException("Write permission denied.", "NotAllowedError");
        },
        writeText: async () => Promise.reject(new Error("Not allowed")),
      },
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    const { page, control } = await openSsoPage({ status: "ready", data: settings() });
    const link = deferred<{ link: string }>();
    control.portalLink = () => link.promise;
    await click(navRow(page, "Copy setup link for IT"));
    const madeAt = Date.now();
    await act(async () => link.resolve({ link: LINK }));
    const at = (elapsed: number) => act(async () => void jest.advanceTimersByTime(madeAt + elapsed - Date.now()));

    await at(refusedAfter);
    await act(async () => refuse.resolve());
    await settle();
    if (refusedAfter > 5 * 60_000) {
      // The link no longer works, so it isn't shown; the admin is asked to copy again.
      expect(page.querySelector("input.field")).toBeNull();
      expect(page.textContent).not.toContain(LINK);
      expect(alert(page)).toBe("The setup link expired before it could be copied. Copy it again.");
    } else {
      expect(page.querySelector<HTMLInputElement>("input.field")?.value).toBe(LINK);
      await at(5 * 60_000 - 1_000);
      expect(page.querySelector<HTMLInputElement>("input.field")?.value).toBe(LINK);
      await at(5 * 60_000);
      expect(page.querySelector("input.field")).toBeNull();
    }

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
  }
});

test("a portal link shown on the page goes after 5 minutes, when it stops working", async () => {
  jest.useFakeTimers();
  faking = true;
  window.open = (() => null) as typeof window.open;
  const { page } = await openSsoPage({ status: "ready", data: settings() });
  await click(navRow(page, "Open IT setup portal"));
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
  await act(async () => void jest.advanceTimersByTime(5 * 60_000 - 1_000));
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
  await act(async () => void jest.advanceTimersByTime(1_000));
  expect(page.querySelector(`a[href="${LINK}"]`)).toBeNull();

  // The link to copy by hand goes too.
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("Not allowed")) } });
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  await click(navRow(page, "Copy setup link for IT"));
  expect(page.querySelector<HTMLInputElement>("input.field")?.value).toBe(LINK);
  await act(async () => void jest.advanceTimersByTime(5 * 60_000));
  expect(page.querySelector("input.field")).toBeNull();
});

test("a portal link shown on the page goes when the organization's SSO setup is replaced or removed", async () => {
  window.open = (() => null) as typeof window.open;
  const { page, control } = await openSsoPage({ status: "ready", data: settings() });
  await click(navRow(page, "Open IT setup portal"));
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();

  // The operator moves the organization to another WorkOS organization.
  await act(async () => control.publish({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) }));
  await settle();
  expect(page.querySelector(`a[href="${LINK}"]`)).toBeNull();

  // Removed, then set up again with the same WorkOS organization: the old link stays gone.
  await click(navRow(page, "Open IT setup portal"));
  expect(page.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
  await act(async () => control.publish({ status: "ready", data: UNCONFIGURED }));
  await settle();
  await act(async () => control.publish({ status: "ready", data: settings({ workosOrganizationId: "org_02" }) }));
  await settle();
  expect(page.querySelector(`a[href="${LINK}"]`)).toBeNull();

  // A link asked for under one setup and arriving under the next one shows nothing.
  const link = deferred<{ link: string }>();
  control.portalLink = () => link.promise;
  const opened: unknown[] = [];
  window.open = ((...args: unknown[]) => void opened.push(args)) as unknown as typeof window.open;
  await click(navRow(page, "Open IT setup portal"));
  await act(async () => control.publish({ status: "ready", data: settings({ workosOrganizationId: "org_03" }) }));
  await act(async () => link.resolve({ link: LINK }));
  await settle();
  expect(opened).toEqual([]);
  expect(page.querySelector("a[href]")).toBeNull();
  expect(alert(page)).toBeNull();
});

test("the portal's back link is left out when the backend would refuse it: too long, or not https", async () => {
  const cloud = { website: "https://critiqs.example" } as Deployment;
  const origin = "https://critiqs.example";
  const longest = `${origin}/${"a".repeat(2000 - origin.length - 1)}`;
  expect(longest.length).toBe(2000);
  expect(portalReturnArg(cloud, `${longest}?tab=1`)).toEqual({ returnUrl: longest });
  expect(portalReturnArg(cloud, `${longest}a`)).toEqual({});
  expect(portalReturnArg({ website: "http://critiqs.example" } as Deployment, "http://critiqs.example/projects")).toEqual({});
  // On this computer, a local deployment takes http.
  expect(portalReturnArg({ website: "http://localhost:5299" } as Deployment, "http://localhost:5299/projects")).toEqual({ returnUrl: "http://localhost:5299/projects" });
  expect(portalReturnArg({ website: "http://127.0.0.1:5299" } as Deployment, "http://127.0.0.1:5299/projects")).toEqual({ returnUrl: "http://127.0.0.1:5299/projects" });
});

test("a back link the backend refuses is dropped and the portal asked for again, so the IT portal still opens", async () => {
  const happyDOM = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const originalUrl = window.location.href;
  happyDOM.setURL("https://critiqs.example/projects/abc?tab=1#key");
  try {
    const deployment = { siteUrl: "https://example.convex.site", backendUrl: "https://example.convex.cloud", transport: "convex", sso: true, website: "https://critiqs.example" } as Deployment;
    const ask = (answer: (args: { returnUrl?: string }) => unknown) => {
      const sent: unknown[] = [];
      const client = {
        mutation: async () => null,
        action: async (reference: unknown, args: { returnUrl?: string }) => {
          sent.push([getFunctionName(reference as never), args]);
          return answer(args);
        },
      } as unknown as ConvexReactClient;
      return { sent, sso: convexTransport(client, deployment, session).sso! };
    };

    // The backend lists the website under another address, so it refuses the back link.
    const refusing = ask((args) => {
      if (args.returnUrl !== undefined) throw new ConvexError({ code: "invalid", message: "The return address must be a page of Critiqs's website." });
      return { link: LINK };
    });
    expect(await refusing.sso.portalLink({ organizationId: "acme", intent: "sso" })).toEqual({ link: LINK });
    expect(refusing.sent).toEqual([
      ["sso:portalLink", { organizationId: "acme", intent: "sso", returnUrl: "https://critiqs.example/projects/abc" }],
      ["sso:portalLink", { organizationId: "acme", intent: "sso" }],
    ]);

    // Taken, it is asked for once.
    const taking = ask(() => ({ link: LINK }));
    expect(await taking.sso.portalLink({ organizationId: "acme", intent: "sso" })).toEqual({ link: LINK });
    expect(taking.sent).toHaveLength(1);

    // Any other refusal is the admin's to see, and isn't asked again.
    const forbidden = ask(() => {
      throw new ConvexError({ code: "forbidden", message: "Only the organization's admins can manage its enterprise SSO." });
    });
    await expect(forbidden.sso.portalLink({ organizationId: "acme", intent: "sso" })).rejects.toMatchObject({ data: { code: "forbidden" } });
    expect(forbidden.sent).toHaveLength(1);

    // An address too long to send isn't sent at all.
    happyDOM.setURL(`https://critiqs.example/${"a".repeat(2100)}`);
    const long = ask(() => ({ link: LINK }));
    await long.sso.portalLink({ organizationId: "acme", intent: "sso" });
    expect(long.sent).toEqual([["sso:portalLink", { organizationId: "acme", intent: "sso" }]]);
  } finally {
    happyDOM.setURL(originalUrl);
  }
});
