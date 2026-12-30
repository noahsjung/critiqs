import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Deployment } from "../src/deployment.ts";
import { CookieSession } from "../src/http/session.ts";
import { httpTransport, POLL_MS } from "../src/http/transport.tsx";
import { CritiqsRequestError, type CritiqsTransport } from "../src/transport.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const deployment: Deployment = {
  backendUrl: "http://localhost/critiqs",
  siteUrl: "http://localhost/critiqs",
  signInUrl: "http://localhost/critiqs",
  transport: "http",
  signIn: "email",
};

/** A fake server in the host app: counts changes and keeps threads. */
function fakeServer() {
  const calls: { url: string; init?: RequestInit }[] = [];
  let version = 1;
  const threads: { _id: string }[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    if (url.endsWith("/changes")) return Response.json({ version });
    if (url.endsWith("/api/threads")) return Response.json({ value: [...threads] });
    if (url.endsWith("/api/remove")) return Response.json({ error: { code: "not-found", message: "This thread does not exist." } }, { status: 404 });
    if (url.endsWith("/api/createThread")) {
      threads.push({ _id: `t${threads.length + 1}` });
      version++;
      return Response.json({ value: `t${threads.length}` });
    }
    return Response.json({ error: { code: "not-found", message: "Unknown request." } }, { status: 404 });
  };
  return { calls, fetchFn, addElsewhere: () => (threads.push({ _id: `t${threads.length + 1}` }), version++) };
}

function Threads({ transport, onState }: { transport: CritiqsTransport; onState: (count: number | null) => void }) {
  const state = transport.useThreads("p1");
  onState(state.status === "ready" ? state.data.length : null);
  return null;
}

test("calls carry the request header, report Critiqs's errors, and reload what's shown after a change", async () => {
  const server = fakeServer();
  const session = new CookieSession(deployment.backendUrl, "email", server.fetchFn);
  const transport = httpTransport(deployment, session, server.fetchFn);
  const shown = { count: null as number | null };
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(shown.count).toBe(0);
  await act(async () => void (await transport.createThread({} as never)));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(shown.count).toBe(1);
  const call = server.calls.find((entry) => entry.url.endsWith("/api/createThread"))!;
  expect(new Headers(call.init?.headers).get("X-Critiqs-Request")).toBe("1");
  expect(call.init?.credentials).toBe("same-origin");
  const failure = await transport.remove("t9").catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CritiqsRequestError);
  expect((failure as CritiqsRequestError).code).toBe("not-found");
  await act(async () => root.unmount());
});

test("someone else's change shows on the next check", async () => {
  const server = fakeServer();
  const session = new CookieSession(deployment.backendUrl, "email", server.fetchFn);
  const transport = httpTransport(deployment, session, server.fetchFn);
  const shown = { count: null as number | null };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  server.addElsewhere();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3300)));
  expect(shown.count).toBe(1);
  expect(session.getSnapshot().reviewer?.name).toBe("Dana");
  await act(async () => root.unmount());
});

function Suggestions({ transport, threadId }: { transport: CritiqsTransport; threadId: string | null }) {
  transport.useParticipants("p1", "", threadId);
  return null;
}

test("mention suggestions name the thread being replied in, only to a backend that takes it", async () => {
  for (const threadMentions of [true, false]) {
    const server = fakeServer();
    const session = new CookieSession(deployment.backendUrl, "email", server.fetchFn);
    const transport = httpTransport({ ...deployment, threadMentions }, session, server.fetchFn);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<><Suggestions transport={transport} threadId="t1" /><Suggestions transport={transport} threadId={null} /></>));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const asked = server.calls.filter((call) => call.url.endsWith("/api/participants")).map((call) => JSON.parse(String(call.init?.body)));
    expect(asked).toContainEqual({ projectId: "p1", query: "" });
    expect(asked.some((args) => args.threadId === "t1")).toBe(threadMentions);
    await act(async () => root.unmount());
  }
});

test("with the app's own sign-in, Critiqs's sign-in explains where to sign in", async () => {
  const session = new CookieSession(deployment.backendUrl, "host", fakeServer().fetchFn);
  await expect(session.signIn()).rejects.toThrow("Sign in to this app to comment.");
});

test("a query that failed loads again once the server answers, even if nothing changed", async () => {
  const server = fakeServer();
  let down = true;
  const flaky = async (url: string, init?: RequestInit) =>
    down && url.endsWith("/api/threads") ? Response.json({ error: { code: "error", message: "Offline" } }, { status: 503 }) : server.fetchFn(url, init);
  const session = new CookieSession(deployment.backendUrl, "email", flaky);
  const transport = httpTransport(deployment, session, flaky);
  const shown = { count: null as number | null };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(shown.count).toBeNull();
  down = false;
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3300)));
  expect(shown.count).toBe(0);
  await act(async () => root.unmount());
});

test("the first change check reloads what loaded before it", async () => {
  const server = fakeServer();
  // Someone adds a thread after the list loaded but before the first check answers.
  let listed!: () => void;
  const listLoaded = new Promise<void>((resolve) => (listed = resolve));
  let checks = 0;
  const racing = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes") && checks++ === 0) {
      await listLoaded;
      server.addElsewhere();
    }
    const response = await server.fetchFn(url, init);
    if (url.endsWith("/api/threads")) listed();
    return response;
  };
  const session = new CookieSession(deployment.backendUrl, "email", racing);
  // Already signed in, as when the component loads the session first.
  await session.refresh();
  const transport = httpTransport(deployment, session, racing);
  const shown = { count: null as number | null };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(shown.count).toBe(1);
  await act(async () => root.unmount());
});

test("Your AI's calls use the server's names and arguments", async () => {
  const sent: { name: string; body: unknown }[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    const name = url.slice(url.lastIndexOf("/") + 1);
    sent.push({ name, body: JSON.parse(String(init?.body ?? "null")) });
    return Response.json({ value: { ok: true, message: "Connected" } });
  };
  const transport = httpTransport(deployment, new CookieSession(deployment.backendUrl, "email", fetchFn), fetchFn);
  await transport.savePersonalAiSettings({ enabled: true, mode: "managed", managedModel: "fast" });
  await transport.testPersonalAiConnection({ enabled: true, mode: "own", provider: "openai", model: "gpt-test" });
  await transport.testPersonalAiConnection();
  await transport.removePersonalAiSettings();
  expect(sent).toEqual([
    { name: "savePersonalAiSettings", body: { enabled: true, mode: "managed", managedModel: "fast" } },
    { name: "testPersonalAiConnection", body: { draft: { enabled: true, mode: "own", provider: "openai", model: "gpt-test" } } },
    { name: "testPersonalAiConnection", body: {} },
    { name: "removePersonalAiSettings", body: {} },
  ]);
});

test("model lists and the model choice use the server's names and arguments", async () => {
  const sent: { name: string; body: unknown }[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    const name = url.slice(url.lastIndexOf("/") + 1);
    sent.push({ name, body: JSON.parse(String(init?.body ?? "null")) });
    return Response.json({ value: { ok: true, models: [], truncated: false } });
  };
  const transport = httpTransport(deployment, new CookieSession(deployment.backendUrl, "email", fetchFn), fetchFn);
  await transport.listAiModels("p1", { provider: "openrouter", apiKey: "sk-typed" });
  await transport.listAiModels("p1");
  await transport.listPersonalAiModels({ provider: "openai", baseUrl: null });
  await transport.listPersonalAiModels();
  expect(sent).toEqual([
    { name: "listAiModels", body: { projectId: "p1", draft: { provider: "openrouter", apiKey: "sk-typed" } } },
    { name: "listAiModels", body: { projectId: "p1" } },
    { name: "listPersonalAiModels", body: { draft: { provider: "openai", baseUrl: null } } },
    { name: "listPersonalAiModels", body: {} },
  ]);
});

test("a person's own Critiqs AI usage asks the server for today's, and an older server's missing call is an error, not a crash", async () => {
  const sent: { name: string; body: unknown }[] = [];
  let older = false;
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    const name = url.slice(url.lastIndexOf("/") + 1);
    sent.push({ name, body: JSON.parse(String(init?.body ?? "null")) });
    if (older) return Response.json({ error: { code: "not-found", message: "Unknown request." } }, { status: 404 });
    return Response.json({ value: { plan: "Team", rows: [{ period: "day", used: 12, max: 500 }] } });
  };
  const states: unknown[] = [];
  function Usage({ transport }: { transport: CritiqsTransport }) {
    states.push(transport.usePersonalAiUsage(true));
    return null;
  }
  for (const answer of ["current", "older"]) {
    older = answer === "older";
    const transport = httpTransport(deployment, new CookieSession(deployment.backendUrl, "email", fetchFn), fetchFn);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Usage transport={transport} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(async () => root.unmount());
  }
  expect(sent[0]).toEqual({ name: "personalAiUsage", body: { day: new Date().toISOString().slice(0, 10) } });
  expect(states).toContainEqual({ status: "ready", data: { plan: "Team", rows: [{ period: "day", used: 12, max: 500 }] } });
  expect(states.at(-1)).toMatchObject({ status: "error" });
});

test("project usage asks for aiCredits only from a server that reports the overage cap, which came with it", async () => {
  const sent: unknown[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    sent.push(JSON.parse(String(init?.body ?? "null")));
    return Response.json({ value: null });
  };
  function Usage({ transport }: { transport: CritiqsTransport }) {
    transport.useUsage("p1");
    return null;
  }
  for (const overageCap of [false, true]) {
    const current = { ...deployment, overageCap };
    const transport = httpTransport(current, new CookieSession(current.backendUrl, "email", fetchFn), fetchFn);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Usage transport={transport} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(async () => root.unmount());
  }
  const day = new Date().toISOString().slice(0, 10);
  expect([...new Set(sent.map((body) => JSON.stringify(body)))].map((body) => JSON.parse(body))).toEqual([
    { projectId: "p1", day },
    { projectId: "p1", day, aiCredits: true },
  ]);
});

test("setOverageCap refuses non-finite and out-of-range numbers before JSON serialization can coerce them to null", async () => {
  const sent: unknown[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    sent.push(JSON.parse(String(init?.body ?? "null")));
    return Response.json({ value: null });
  };
  const current = { ...deployment, overageCap: true };
  const transport = httpTransport(current, new CookieSession(current.backendUrl, "email", fetchFn), fetchFn);
  for (const invalid of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -1, 2.5, 100_000_001]) {
    await expect(transport.setOverageCap({ organizationId: "org-1", cap: invalid })).rejects.toMatchObject({ code: "invalid" });
  }
  expect(sent).toEqual([]);

  await transport.setOverageCap({ organizationId: "org-1", cap: 0 });
  await transport.setOverageCap({ organizationId: "org-1", cap: 100_000_000 });
  await transport.setOverageCap({ organizationId: "org-1", cap: null });
  await transport.setOverageCap({ organizationId: "org-1", cap: "default" });
  expect(sent).toEqual([
    { organizationId: "org-1", cap: 0 },
    { organizationId: "org-1", cap: 100_000_000 },
    { organizationId: "org-1", cap: null },
    { organizationId: "org-1", cap: "default" },
  ]);
});

test("resendProjectInvite sends the invite's ID, answers what became of the email, and reloads the organization shown", async () => {
  let expiresAt = 1;
  const resent: unknown[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    if (url.endsWith("/api/organization")) return Response.json({ value: { projectInvites: [{ _id: "invite", expiresAt }] } });
    if (!url.endsWith("/api/resendProjectInvite")) return Response.json({ error: { code: "not-found", message: "Unknown request." } }, { status: 404 });
    resent.push(JSON.parse(String(init?.body)));
    expiresAt = 2;
    return Response.json({ value: { status: "invited", email: "sent" } });
  };
  const transport = httpTransport(deployment, new CookieSession(deployment.backendUrl, "email", fetchFn), fetchFn);
  let shown: number | undefined;
  function Organization() {
    const state = transport.useOrganization("acme");
    if (state.status === "ready") shown = state.data.projectInvites?.[0]?.expiresAt;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Organization />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(shown).toBe(1);
  await act(async () => expect(await transport.resendProjectInvite("invite")).toEqual({ status: "invited", email: "sent" }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(resent).toEqual([{ inviteId: "invite" }]);
  expect(shown).toBe(2);
  await act(async () => root.unmount());
});

test("sites are asked for only from a server that reports them; it serves no review links, so none opens one", async () => {
  const asked: string[] = [];
  const sites = [{ origin: "https://app.acme.com", name: "Production", primary: true, linked: false }];
  const fetchFn = async (url: string) => {
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    if (url.endsWith("/me")) return Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } });
    asked.push(url.slice(url.lastIndexOf("/") + 1));
    return Response.json({ value: url.endsWith("/api/projectSites") ? sites : [] });
  };
  const shown: unknown[] = [];
  function Sites({ transport }: { transport: CritiqsTransport }) {
    const state = transport.useSites("p1");
    transport.useProjectAddressEntries("p1");
    shown.push(state.status === "ready" ? state.data : state.status);
    return null;
  }
  for (const reported of [false, true]) {
    const current = { ...deployment, sites: reported };
    const transport = httpTransport(current, new CookieSession(current.backendUrl, "email", fetchFn), fetchFn);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Sites transport={transport} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(shown.at(-1)).toEqual(reported ? sites : null);
    expect(await transport.siteReviewLink("p1", "https://app.acme.com", "/")).toBeNull();
    await act(async () => root.unmount());
  }
  expect([...new Set(asked)].sort()).toEqual(["projectAddressEntries", "projectSites"]);
});

test("CookieSession sequences refresh responses so older answers never overwrite newer state", async () => {
  const resolvers: ((response: Response) => void)[] = [];
  const fetchFn = async (_url: string) =>
    await new Promise<Response>((resolve) => {
      resolvers.push(resolve);
    });
  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  const first = session.refresh();
  const second = session.refresh();
  // Second (newer) response returns Dana first; first (older) response returns null later.
  resolvers[1]!(Response.json({ reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null } }));
  await second;
  expect(session.getSnapshot()).toEqual({
    reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null },
    loaded: true,
  });
  resolvers[0]!(Response.json({ reviewer: null }));
  await first;
  expect(session.getSnapshot()).toEqual({
    reviewer: { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null },
    loaded: true,
  });
});

test("CookieSession notifies subscribers when the first anonymous response flips loaded from false to true", async () => {
  const fetchFn = async (url: string) => {
    if (url.endsWith("/me")) return Response.json({ reviewer: null });
    return Response.json({ version: 1 });
  };
  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  let notifications = 0;
  session.subscribe(() => notifications++);
  expect(session.loaded).toBe(false);
  expect(session.getSnapshot()).toEqual({ reviewer: null, loaded: false });

  await session.refresh();
  expect(session.loaded).toBe(true);
  expect(session.getSnapshot()).toEqual({ reviewer: null, loaded: true });
  expect(notifications).toBe(1);

  // Subsequent identical anonymous refresh does not notify again.
  await session.refresh();
  expect(notifications).toBe(1);

  // Also verify useAuth transitions from isLoading: true -> false on anonymous response.
  const freshSession = new CookieSession(deployment.backendUrl, "email", fetchFn);
  const transport = httpTransport(deployment, freshSession, fetchFn);
  const authStates: { isLoading: boolean; isAuthenticated: boolean }[] = [];
  function AuthView() {
    const auth = transport.useAuth();
    authStates.push({ isLoading: auth.isLoading, isAuthenticated: auth.isAuthenticated });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<AuthView />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(authStates[0]).toEqual({ isLoading: true, isAuthenticated: false });
  expect(authStates.at(-1)).toEqual({ isLoading: false, isAuthenticated: false });
  await act(async () => root.unmount());
});

test("CookieSession signOut invalidates in-flight refreshes on success and keeps signed-in state without rejecting on failure", async () => {
  const dana = { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null };
  let mode: "ok" | "500" | "network" = "500";
  const meResolvers: ((response: Response) => void)[] = [];
  let deferMe = false;

  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/auth/sign-out") && init?.method === "POST") {
      if (mode === "network") throw new TypeError("network down");
      if (mode === "500") return new Response("error", { status: 500 });
      return Response.json({ ok: true });
    }
    if (url.endsWith("/me")) {
      if (deferMe) {
        return await new Promise<Response>((resolve) => {
          meResolvers.push(resolve);
        });
      }
      return Response.json({ reviewer: mode === "ok" ? null : dana });
    }
    return new Response("not found", { status: 404 });
  };

  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  await session.refresh();
  expect(session.getSnapshot().reviewer).toEqual(dana);

  // HTTP 500 on signOut: does not silently sign out AND does not reject.
  mode = "500";
  await expect(session.signOut()).resolves.toBeUndefined();
  expect(session.getSnapshot().reviewer).toEqual(dana);

  // Network error on signOut: does not silently sign out AND does not reject.
  mode = "network";
  await expect(session.signOut()).resolves.toBeUndefined();
  expect(session.getSnapshot().reviewer).toEqual(dana);

  // Successful signOut invalidates an older in-flight /me returning Dana.
  mode = "ok";
  deferMe = true;
  const staleRefresh = session.refresh();
  deferMe = false;
  await session.signOut();
  expect(session.getSnapshot()).toEqual({ reviewer: null, loaded: true });
  meResolvers[0]!(Response.json({ reviewer: dana }));
  await staleRefresh;
  expect(session.getSnapshot()).toEqual({ reviewer: null, loaded: true });
});

test("CookieSession signIn completion invalidates an older in-flight anonymous refresh", async () => {
  const dana = { id: "u1", name: "Dana", email: "d@example.com", pictureUrl: null };
  const meResolvers: ((response: Response) => void)[] = [];
  const fetchFn = async (url: string) => {
    if (url.endsWith("/me")) {
      return await new Promise<Response>((resolve) => {
        meResolvers.push(resolve);
      });
    }
    return new Response("not found", { status: 404 });
  };

  const fakePopup = { closed: false } as unknown as Window;
  const origOpen = window.open;
  let capturedState = "";
  window.open = ((url: string) => {
    capturedState = new URL(url).searchParams.get("state") ?? "";
    return fakePopup;
  }) as unknown as typeof window.open;

  try {
    const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
    // Start an older refresh before sign-in completes.
    const olderRefresh = session.refresh();
    const signingIn = session.signIn();
    window.dispatchEvent(new MessageEvent("message", { source: fakePopup, origin: window.location.origin, data: { type: "critiqs:sign-in", state: capturedState } }));
    // Sign-in's refresh resolves with Dana first, then the pre-sign-in refresh resolves with null.
    expect(meResolvers).toHaveLength(2);
    meResolvers[1]!(Response.json({ reviewer: dana }));
    await signingIn;
    expect(session.getSnapshot()).toEqual({ reviewer: dana, loaded: true });
    meResolvers[0]!(Response.json({ reviewer: null }));
    await olderRefresh;
    expect(session.getSnapshot()).toEqual({ reviewer: dana, loaded: true });
  } finally {
    window.open = origOpen;
  }
});

test("httpTransport prevents overlapping polls and aborts outstanding poll and query requests on unmount", async () => {
  let activeChanges = 0;
  let maxConcurrentChanges = 0;
  let abortedChanges = 0;
  let abortedQueries = 0;
  const releaseChanges: (() => void)[] = [];

  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) {
      activeChanges++;
      maxConcurrentChanges = Math.max(maxConcurrentChanges, activeChanges);
      return await new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortedChanges++;
            activeChanges--;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
        releaseChanges.push(() => {
          activeChanges--;
          resolve(Response.json({ version: 1 }));
        });
      });
    }
    if (url.endsWith("/api/threads")) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortedQueries++;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    }
    if (url.endsWith("/me")) return Response.json({ reviewer: null });
    return Response.json({ value: [] });
  };

  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  const transport = httpTransport(deployment, session, fetchFn);
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Threads transport={transport} onState={() => {}} />));
  // Wait longer than POLL_MS (3000ms) while the first /changes request is still stalled: zero overlapping polls should fire.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3200)));
  expect(maxConcurrentChanges).toBe(1);
  expect(releaseChanges).toHaveLength(1);

  // Unmounting aborts both the stalled /changes poll and the stalled /api/threads query.
  await act(async () => root.unmount());
  expect(abortedChanges).toBe(1);
  expect(abortedQueries).toBe(1);
});

test("httpTransport aborts a stalled poll after its timeout and recovers live updates on the next poll", async () => {
  const server = fakeServer();
  let changesCalls = 0;
  let firstAborted = false;
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/changes")) {
      changesCalls++;
      if (changesCalls === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              firstAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      }
    }
    return await server.fetchFn(url, init);
  };

  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  const transport = httpTransport(deployment, session, fetchFn, { pollTimeoutMs: 50 });
  const shown = { count: null as number | null };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
  server.addElsewhere();
  // Wait past the 50ms poll timeout + one 3000ms poll interval so the recovery poll runs.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3300)));
  expect(firstAborted).toBe(true);
  expect(changesCalls).toBeGreaterThanOrEqual(2);
  expect(shown.count).toBe(1);
  expect(session.loaded).toBe(true);
  await act(async () => root.unmount());
});

/** Hides or shows the tab, as switching tabs does. */
function setTab(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Checks for changes on a clock the test moves, in a tab the test hides and shows. */
async function withTab(
  start: "hidden" | "visible",
  run: (tab: {
    server: ReturnType<typeof fakeServer>;
    session: CookieSession;
    shown: { count: number | null };
    /** Lets answered requests reach the page. */
    settle: () => Promise<void>;
    /** Moves the clock, up to one second at a time. */
    pass: (seconds: number) => Promise<void>;
    /** `/changes` and `/me` requests since the last call. */
    checks: () => { changes: number; me: number };
    /** Makes `/changes` wait until the returned function is called. */
    hold: () => () => void;
    /** Timers waiting to check again. */
    waiting: () => number;
    /** Turns the system clock back, which timers don't follow. */
    turnBack: (seconds: number) => void;
    /** Makes `/changes` fail from now on. */
    fail: () => void;
    signedOut: () => void;
    unmount: () => Promise<void>;
  }) => Promise<void>,
) {
  // Only the wait between checks and the system clock run on the test's clock.
  let now = 0;
  let turnedBack = 0;
  const systemClock = spyOn(Date, "now").mockImplementation(() => 1_000_000_000_000 + now - turnedBack);
  const timers = new Map<unknown, { due: number; callback: () => void }>();
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    if (delay === undefined || delay <= 0 || delay > POLL_MS) return set(callback, delay);
    const id = Symbol();
    timers.set(id, { due: now + delay, callback });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
    if (!timers.delete(id)) clear(id);
  }) as typeof clearTimeout;
  const server = fakeServer();
  let held: Promise<void> | null = null;
  let signedIn = true;
  let failing = false;
  const fetchFn = async (url: string, init?: RequestInit) => {
    const response = await server.fetchFn(url, init);
    if (url.endsWith("/changes") && held !== null) await held;
    if (url.endsWith("/changes") && failing) return new Response("Offline", { status: 503 });
    return url.endsWith("/me") && !signedIn ? Response.json({ reviewer: null }) : response;
  };
  const session = new CookieSession(deployment.backendUrl, "email", fetchFn);
  const transport = httpTransport(deployment, session, fetchFn);
  const shown = { count: null as number | null };
  const root = createRoot(document.createElement("div"));
  const settle = () => act(async () => Bun.sleep(5));
  let counted = 0;
  try {
    setTab(start);
    await act(async () => root.render(<Threads transport={transport} onState={(value) => (shown.count = value)} />));
    await settle();
    await run({
      server,
      session,
      shown,
      settle,
      pass: async (seconds) => {
        for (let left = seconds * 1000; left > 0; left -= 1000) {
          now += Math.min(left, 1000);
          for (const [id, timer] of [...timers]) {
            if (timer.due > now) continue;
            timers.delete(id);
            timer.callback();
          }
          await settle();
        }
      },
      checks: () => {
        const since = server.calls.slice(counted).map((call) => call.url);
        counted = server.calls.length;
        return { changes: since.filter((url) => url.endsWith("/changes")).length, me: since.filter((url) => url.endsWith("/me")).length };
      },
      hold: () => {
        let release!: () => void;
        held = new Promise((resolve) => (release = resolve));
        return () => {
          held = null;
          release();
        };
      },
      waiting: () => timers.size,
      turnBack: (seconds) => (turnedBack += seconds * 1000),
      fail: () => (failing = true),
      signedOut: () => (signedIn = false),
      unmount: () => act(async () => root.unmount()),
    });
  } finally {
    await act(async () => root.unmount());
    systemClock.mockRestore();
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
    Reflect.deleteProperty(document, "visibilityState");
  }
}

test("a hidden tab sends nothing and keeps no timer; showing it checks once, at once, then every 3 seconds", async () => {
  await withTab("visible", async ({ server, shown, settle, pass, checks, waiting }) => {
    expect(checks()).toEqual({ changes: 1, me: 1 });
    expect(waiting()).toBe(1);
    await pass(1);
    setTab("hidden");
    expect(waiting()).toBe(0);
    server.addElsewhere();
    await pass(60);
    expect(checks()).toEqual({ changes: 0, me: 0 });
    expect(waiting()).toBe(0);

    setTab("visible");
    await settle();
    expect(checks()).toEqual({ changes: 1, me: 1 });
    expect(shown.count).toBe(1);

    await pass(2);
    expect(checks()).toEqual({ changes: 0, me: 0 });
    await pass(1);
    expect(checks()).toEqual({ changes: 1, me: 1 });
    await pass(6);
    expect(checks()).toEqual({ changes: 2, me: 2 });
  });
});

test("a tab that starts hidden first checks when it is shown", async () => {
  await withTab("hidden", async ({ session, settle, pass, checks, waiting }) => {
    await pass(10);
    expect(checks()).toEqual({ changes: 0, me: 0 });
    expect(waiting()).toBe(0);
    setTab("visible");
    await settle();
    expect(checks()).toEqual({ changes: 1, me: 1 });
    expect(session.getSnapshot().reviewer?.name).toBe("Dana");
    await pass(3);
    expect(checks()).toEqual({ changes: 1, me: 1 });
  });
});

test("a session that ended while the tab was hidden is noticed as soon as it is shown", async () => {
  await withTab("visible", async ({ session, settle, pass, signedOut }) => {
    expect(session.getSnapshot().reviewer?.name).toBe("Dana");
    setTab("hidden");
    signedOut();
    await pass(10);
    expect(session.getSnapshot().reviewer?.name).toBe("Dana");
    setTab("visible");
    await settle();
    expect(session.getSnapshot().reviewer).toBeNull();
  });
});

test("hiding and showing the tab while a check is open starts no second one", async () => {
  await withTab("visible", async ({ settle, pass, checks, hold, waiting }) => {
    setTab("hidden");
    await pass(3);
    checks();
    const release = hold();
    for (let toggle = 0; toggle < 5; toggle++) {
      setTab("visible");
      setTab("hidden");
    }
    setTab("visible");
    await pass(5);
    expect(checks()).toEqual({ changes: 1, me: 0 });
    release();
    await settle();
    expect(checks()).toEqual({ changes: 0, me: 1 });
    expect(waiting()).toBe(1);
    await pass(3);
    expect(checks()).toEqual({ changes: 1, me: 1 });

    // A check that ends in a hidden tab leaves no timer behind.
    const releaseHidden = hold();
    await pass(3);
    setTab("hidden");
    releaseHidden();
    await settle();
    expect(waiting()).toBe(0);
    checks();
    setTab("visible");
    await pass(3);
    expect(checks()).toEqual({ changes: 1, me: 1 });
  });
});

test("quickly hiding and showing the tab brings checks no closer together, whether they succeed or fail", async () => {
  for (const failing of [false, true]) {
    await withTab("visible", async ({ settle, pass, checks, fail }) => {
      if (failing) fail();
      await pass(3);
      checks();
      // 20 toggles in 4 seconds, each long enough for a check to finish.
      for (let toggle = 0; toggle < 20; toggle++) {
        setTab("hidden");
        await pass(0.1);
        setTab("visible");
        await settle();
        await pass(0.1);
      }
      expect(checks()).toEqual({ changes: 1, me: failing ? 0 : 1 });
    });
  }
});

test("a tab shown again within 3 seconds of the last check waits only for the rest of them", async () => {
  await withTab("visible", async ({ server, shown, settle, pass, checks }) => {
    checks();
    await pass(0.5);
    setTab("hidden");
    server.addElsewhere();
    await pass(1.5);
    setTab("visible");
    await settle();
    expect(checks()).toEqual({ changes: 0, me: 0 });
    await pass(0.9);
    expect(checks()).toEqual({ changes: 0, me: 0 });
    await pass(0.1);
    expect(checks()).toEqual({ changes: 1, me: 1 });
    expect(shown.count).toBe(1);

    // Exactly 3 seconds after the last check, there is nothing left to wait for.
    setTab("hidden");
    await pass(3);
    setTab("visible");
    await settle();
    expect(checks()).toEqual({ changes: 1, me: 1 });
  });
});

test("a system clock turned back doesn't hold up the next check", async () => {
  await withTab("visible", async ({ settle, pass, checks, turnBack }) => {
    checks();
    setTab("hidden");
    turnBack(3600);
    await pass(1);
    setTab("visible");
    await settle();
    expect(checks()).toEqual({ changes: 1, me: 1 });
    await pass(3);
    expect(checks()).toEqual({ changes: 1, me: 1 });
  });
});

test("without a document, it still checks every 3 seconds and stops cleanly", async () => {
  await withTab("visible", async ({ server, session, pass, checks, waiting, unmount }) => {
    // Rendering needs a document, so take it away around the transport's own start and stop.
    await unmount();
    checks();
    const { fetchFn } = server;
    const transport = httpTransport(deployment, session, fetchFn);
    const root = createRoot(document.createElement("div"));
    const kept = Object.getOwnPropertyDescriptor(globalThis, "document")!;
    Reflect.deleteProperty(globalThis, "document");
    try {
      expect(typeof document).toBe("undefined");
      await act(async () => root.render(<Threads transport={transport} onState={() => {}} />));
      await pass(3);
      expect(checks().changes).toBe(2);
      await act(async () => root.unmount());
      expect(waiting()).toBe(0);
    } finally {
      Object.defineProperty(globalThis, "document", kept);
    }
  });
});

test("after unmounting, no timer is left and showing the tab checks nothing", async () => {
  await withTab("visible", async ({ settle, pass, checks, waiting, unmount }) => {
    const added = spyOn(document, "addEventListener");
    const removed = spyOn(document, "removeEventListener");
    await unmount();
    expect(removed.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(added).not.toHaveBeenCalled();
    added.mockRestore();
    removed.mockRestore();
    expect(waiting()).toBe(0);
    checks();
    setTab("hidden");
    setTab("visible");
    await settle();
    await pass(10);
    expect(checks()).toEqual({ changes: 0, me: 0 });
    expect(waiting()).toBe(0);
  });
});
