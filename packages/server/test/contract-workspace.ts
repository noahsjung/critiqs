import { afterEach, expect, setSystemTime, test } from "bun:test";
import { MAX_ACTIVITY_THREADS, MAX_WORKSPACE_PROJECTS } from "@critiqs/core";
import * as ops from "../src/operations.ts";
import { ORGANIZATION_ONLY } from "../src/organizations.ts";
import type { Identity } from "../src/store.ts";
import { getProjectActivity, listWorkspace } from "../src/workspace.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";
import { joinOrganization as join, refusalInfo as refusal } from "./test-helpers.ts";

/**
 * The website's workspace on every backend: which projects a person sees
 * across their organizations, in what order, and how many of each one's
 * threads are open and unread to them.
 */
export function defineWorkspaceContract(name: string, fresh: () => ContractBackend) {
  const dana = reviewer("Dana");
  const lee = reviewer("Lee");
  const kim = reviewer("Kim");
  const riley = reviewer("Riley");
  const page = { numItems: 40, cursor: null };
  const failed = { status: "failed" as const, failureReason: "Blocked" };

  afterEach(() => setSystemTime());

  const create = (backend: ContractBackend, who: Identity, projectName: string, organizationId?: string, reviewAccess?: "anyone" | "organization") =>
    backend.run((store) => ops.createProject(store, who, { name: projectName, ...(organizationId === undefined ? {} : { organizationId }), ...(reviewAccess === undefined ? {} : { reviewAccess }) }));
  const comment = (backend: ContractBackend, who: Identity, projectId: string, body = "Spacing") =>
    backend.run((store) => ops.createThread(store, who, { projectId, anchor, body, tags: [], capture: failed }));
  const workspace = (backend: ContractBackend, who: Identity | null) => backend.run((store) => listWorkspace(store, who));
  const names = async (backend: ContractBackend, who: Identity | null) => (await workspace(backend, who)).projects.map((project) => project.name);
  const activity = (backend: ContractBackend, who: Identity | null, projectId: string) => backend.run((store) => getProjectActivity(store, who, { projectId }));
  const organizationOf = async (backend: ContractBackend, projectId: string) =>
    (await backend.run((store) => ops.getProject(store, dana, { projectId }))).organization!.id;

  test(`${name}: signed out, or before a first change, the workspace is empty and complete`, async () => {
    const backend = fresh();
    await create(backend, dana, "Alpha");
    expect(await workspace(backend, null)).toEqual({ projects: [], complete: true });
    expect(await workspace(backend, riley)).toEqual({ projects: [], complete: true });
  });

  test(`${name}: admins and members see every project in their organizations, as every other read reports it; outsiders see none`, async () => {
    const backend = fresh();
    const alpha = await create(backend, dana, "Alpha");
    const beta = await create(backend, dana, "Beta");
    const danas = await organizationOf(backend, alpha);
    await join(backend, kim, danas, "admin");
    await join(backend, lee, danas, "member");
    const gamma = await create(backend, lee, "Gamma", danas);
    const leesOwn = await create(backend, lee, "Lee's own");
    // Limited to the organization, a project is still everyone's in it.
    await backend.run((store) => ops.setReviewAccess(store, dana, { projectId: beta, reviewAccess: "organization" }));
    // Riley has a record but belongs to no organization of these.
    await create(backend, riley, "Riley's own");

    const sorted = (list: string[]) => [...list].sort();
    expect(sorted(await names(backend, dana))).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(sorted(await names(backend, kim))).toEqual(["Alpha", "Beta", "Gamma"]);
    // A person in two organizations sees both.
    expect(sorted(await names(backend, lee))).toEqual(["Alpha", "Beta", "Gamma", "Lee's own"]);
    expect(await names(backend, riley)).toEqual(["Riley's own"]);

    // Each project is the one `projects:get` returns to that person, with its activity: isOwner, organization, and access match.
    const result = await workspace(backend, lee);
    expect(result.complete).toBe(true);
    for (const project of result.projects) {
      expect(project).toEqual({ ...(await backend.run((store) => ops.getProject(store, lee, { projectId: project._id }))), lastActivityAt: null });
    }
    const byName = new Map(result.projects.map((project) => [project.name, project]));
    expect(byName.get("Alpha")).toMatchObject({ _id: alpha, isOwner: false, organization: { id: danas, role: "member" } });
    expect(byName.get("Beta")).toMatchObject({ _id: beta, isOwner: false, reviewAccess: "organization", organization: { id: danas, role: "member" } });
    expect(byName.get("Gamma")).toMatchObject({ _id: gamma, isOwner: true, organization: { id: danas, role: "member" } });
    const leesOrganization = await backend.run(async (store) => (await ops.getProject(store, lee, { projectId: leesOwn })).organization!.id);
    expect(leesOrganization).not.toBe(danas);
    expect(byName.get("Lee's own")).toMatchObject({ _id: leesOwn, isOwner: true, organization: { id: leesOrganization, role: "admin" } });
    // It says nothing about review links: only what a project read says, and its activity.
    for (const project of result.projects) {
      expect(Object.keys(project).every((key) => ["_id", "name", "tags", "createdAt", "reviewUrl", "isOwner", "organization", "reviewAccess", "startupVisibility", "lastActivityAt"].includes(key))).toBe(true);
    }

    // Leaving the organization takes its projects out of the workspace.
    await backend.run(async (store) => {
      const leeId = (await store.users.byToken(lee.tokenIdentifier))!._id;
      await store.memberships.delete((await store.memberships.find(danas, leeId))!._id);
    });
    expect(await names(backend, lee)).toEqual(["Lee's own"]);
  });

  test(`${name}: projects come newest activity first, and those without threads last, newest first`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 10, 1, 12);
    const at = (minutes: number) => setSystemTime(new Date(start + minutes * 60_000));
    at(0);
    await create(backend, dana, "Quiet, older");
    at(1);
    const busy = await create(backend, dana, "Busy");
    at(2);
    const steady = await create(backend, dana, "Steady", undefined, "anyone");
    at(3);
    await create(backend, dana, "Quiet, newer");
    at(10);
    const steadyThread = await comment(backend, dana, steady);
    at(20);
    const threadId = await comment(backend, dana, busy);
    expect(await names(backend, dana)).toEqual(["Busy", "Steady", "Quiet, newer", "Quiet, older"]);
    const result = await workspace(backend, dana);
    expect(result.projects.map((project) => project.lastActivityAt)).toEqual([start + 20 * 60_000, start + 10 * 60_000, null, null]);

    // A reply is new activity.
    at(30);
    await backend.run((store) => ops.reply(store, lee, { threadId: steadyThread, body: "Agreed", revision: null }));
    expect(await names(backend, dana)).toEqual(["Steady", "Busy", "Quiet, newer", "Quiet, older"]);
    // A deleted thread is no activity.
    await backend.run((store) => ops.removeThread(store, dana, { threadId }));
    expect(await names(backend, dana)).toEqual(["Steady", "Quiet, newer", "Busy", "Quiet, older"]);
  });

  test(`${name}: 201 hidden projects do not crowd out a visible project or mark a workspace incomplete`, async () => {
    const backend = fresh();
    const first = await backend.run((s) => ops.createProject(s, dana, { name: "Hidden", reviewAccess: "invited" }));
    const organizationId = await organizationOf(backend, first);
    await join(backend, lee, organizationId, "member");
    await backend.run(async (s) => {
      const { createdBy } = (await s.projects.get(first))!;
      for (let i = 1; i <= MAX_WORKSPACE_PROJECTS; i++) {
        await s.projects.insert({ name: `Hidden ${i}`, tags: [], createdBy, createdAt: i, organizationId, reviewAccess: "invited" });
      }
    });
    const hidden = await workspace(backend, lee);
    const visible = await create(backend, dana, "Visible", organizationId);
    const result = await workspace(backend, lee);
    expect([result.projects.map((p) => p._id), result.complete]).toEqual([[visible], true]);
    expect(hidden).toEqual({ projects: [], complete: true });
  });

  test(`${name}: a workspace past ${MAX_WORKSPACE_PROJECTS} projects returns that many, marked incomplete`, async () => {
    const backend = fresh();
    const first = await create(backend, dana, "Project 000");
    await join(backend, kim, await organizationOf(backend, first), "member");
    await backend.run(async (store) => {
      const project = (await store.projects.get(first))!;
      for (let index = 1; index <= MAX_WORKSPACE_PROJECTS + 5; index++) {
        await store.projects.insert({ name: `Project ${String(index).padStart(3, "0")}`, tags: [], createdBy: project.createdBy, createdAt: Date.now(), organizationId: project.organizationId! });
      }
    });
    for (const who of [dana, kim]) {
      const result = await workspace(backend, who);
      expect(result.complete).toBe(false);
      expect(result.projects).toHaveLength(MAX_WORKSPACE_PROJECTS);
      expect(new Set(result.projects.map((project) => project._id)).size).toBe(MAX_WORKSPACE_PROJECTS);
    }
    // Exactly at the limit, nothing is left out.
    const exact = fresh();
    const only = await create(exact, dana, "Project 000");
    await exact.run(async (store) => {
      const project = (await store.projects.get(only))!;
      for (let index = 1; index < MAX_WORKSPACE_PROJECTS; index++) {
        await store.projects.insert({ name: `Project ${index}`, tags: [], createdBy: project.createdBy, createdAt: Date.now(), organizationId: project.organizationId! });
      }
    });
    const atLimit = await workspace(exact, dana);
    expect(atLimit.complete).toBe(true);
    expect(atLimit.projects).toHaveLength(MAX_WORKSPACE_PROJECTS);
  });

  test(`${name}: activity counts open threads, and unread ones per person until they read them`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Pilot", undefined, "anyone");
    const first = await comment(backend, dana, projectId, "One");
    await comment(backend, dana, projectId, "Two");
    const resolved = await comment(backend, dana, projectId, "Three");
    await backend.run((store) => ops.setStatus(store, dana, { threadId: resolved, status: "resolved" }));

    // Her own comments are read to their author; Lee, who never opened them, has both open ones unread.
    expect(await activity(backend, dana, projectId)).toEqual({ open: 2, unread: 0, partial: false });
    expect(await activity(backend, lee, projectId)).toEqual({ open: 2, unread: 2, partial: false });
    // Matches the panel's own unread state.
    const panelUnread = async (who: Identity) =>
      (await backend.run((store) => ops.listThreads(store, who, { projectId }, page))).page.filter((thread) => thread.status === "open" && thread.unread).length;
    expect(await panelUnread(lee)).toBe(2);

    const thread = await backend.run((store) => ops.getThread(store, lee, { threadId: first }, page));
    await backend.run((store) => ops.markRead(store, lee, { threadId: first, seenThrough: thread.lastMessageAt }));
    expect(await activity(backend, lee, projectId)).toEqual({ open: 2, unread: 1, partial: false });
    expect(await panelUnread(lee)).toBe(1);
    // Lee's reply in the thread he read is unread to Dana, and stays read to Lee.
    await backend.run((store) => ops.reply(store, lee, { threadId: first, body: "Agreed", revision: null }));
    expect(await activity(backend, dana, projectId)).toEqual({ open: 2, unread: 1, partial: false });
    expect(await activity(backend, lee, projectId)).toEqual({ open: 2, unread: 1, partial: false });
    expect(await panelUnread(dana)).toBe(1);
    // Reopening a resolved thread counts it again; Lee never read it.
    await backend.run((store) => ops.setStatus(store, dana, { threadId: resolved, status: "open" }));
    expect(await activity(backend, lee, projectId)).toEqual({ open: 3, unread: 2, partial: false });
    expect(await panelUnread(lee)).toBe(2);
  });

  test(`${name}: activity past ${MAX_ACTIVITY_THREADS} threads counts the most recent ones and says it is partial`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Busy", undefined, "anyone");
    for (let batch = 0; batch < MAX_ACTIVITY_THREADS; batch += 25) {
      await backend.run(async (store) => {
        for (let index = batch; index < Math.min(batch + 25, MAX_ACTIVITY_THREADS); index++) {
          await ops.createThread(store, dana, { projectId, anchor, body: `Thread ${index}`, tags: [], capture: failed });
        }
      });
    }
    expect(await activity(backend, lee, projectId)).toEqual({ open: MAX_ACTIVITY_THREADS, unread: MAX_ACTIVITY_THREADS, partial: false });
    await comment(backend, dana, projectId, "One more");
    expect(await activity(backend, lee, projectId)).toEqual({ open: MAX_ACTIVITY_THREADS, unread: MAX_ACTIVITY_THREADS, partial: true });
  });

  test(`${name}: activity over open, resolved, and deleted threads counts the same for a reader and someone without a record`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Mixed", undefined, "anyone");
    const threadIds: string[] = [];
    // More than are counted, even after four are deleted.
    for (let batch = 0; batch < MAX_ACTIVITY_THREADS + 10; batch += 25) {
      await backend.run(async (store) => {
        for (let index = batch; index < Math.min(batch + 25, MAX_ACTIVITY_THREADS + 10); index++) {
          threadIds.push(await ops.createThread(store, dana, { projectId, anchor, body: `Thread ${index}`, tags: [], capture: failed }));
        }
      });
    }
    // Of the newest: 4 deleted, 6 resolved, 10 read by Lee, one of those replied to since.
    const newest = threadIds.slice(-20);
    await backend.run(async (store) => {
      for (const threadId of newest.slice(0, 4)) await ops.removeThread(store, dana, { threadId });
      for (const threadId of newest.slice(4, 10)) await ops.setStatus(store, dana, { threadId, status: "resolved" });
      for (const threadId of newest.slice(10)) await ops.markRead(store, lee, { threadId, seenThrough: (await store.threads.get(threadId))!.lastMessageAt });
      await ops.reply(store, dana, { threadId: newest[10]!, body: "One more thing", revision: null });
    });
    const open = MAX_ACTIVITY_THREADS - 6;
    expect(await activity(backend, dana, projectId)).toEqual({ open, unread: 0, partial: true });
    expect(await activity(backend, lee, projectId)).toEqual({ open, unread: open - 9, partial: true });
    expect(await activity(backend, riley, projectId)).toEqual({ open, unread: open, partial: true });
  });

  test(`${name}: activity looks up every open thread's read state together, once each, and none without a record`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Together", undefined, "anyone");
    const opened: string[] = [];
    for (let index = 0; index < 12; index++) opened.push(await comment(backend, dana, projectId, `Thread ${index}`));
    const resolved = opened.pop()!;
    await backend.run((store) => ops.setStatus(store, dana, { threadId: resolved, status: "resolved" }));
    const lookups = (who: Identity) =>
      backend.run(async (store) => {
        const looked: string[] = [];
        let inFlight = 0;
        let most = 0;
        const find: typeof store.readStates.find = async (userId, threadId) => {
          looked.push(threadId);
          most = Math.max(most, ++inFlight);
          try {
            return await store.readStates.find(userId, threadId);
          } finally {
            inFlight--;
          }
        };
        await getProjectActivity({ ...store, readStates: { ...store.readStates, find } }, who, { projectId });
        return { looked: looked.sort(), most };
      });
    expect(await lookups(dana)).toEqual({ looked: [...opened].sort(), most: opened.length });
    expect(await lookups(riley)).toEqual({ looked: [], most: 0 });
  });

  test(`${name}: activity is refused exactly as the thread list is`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Limited");
    await comment(backend, dana, projectId);
    await backend.run((store) => ops.setReviewAccess(store, dana, { projectId, reviewAccess: "organization" }));
    const threads = (who: Identity | null, id = projectId) => backend.run((store) => ops.listThreads(store, who, { projectId: id }, page));

    // Someone outside the organization of a project limited to it.
    expect(await refusal(activity(backend, riley, projectId))).toEqual({ code: "forbidden", message: ORGANIZATION_ONLY });
    expect(await refusal(activity(backend, riley, projectId))).toEqual(await refusal(threads(riley)));
    // Signed out.
    expect(await refusal(activity(backend, null, projectId))).toMatchObject({ code: "unauthenticated" });
    expect(await refusal(activity(backend, null, projectId))).toEqual(await refusal(threads(null)));
    // An ID that isn't one answers as a project that doesn't exist.
    expect(await refusal(activity(backend, dana, "not-a-project-id"))).toEqual({ code: "not-found", message: "This project does not exist." });
    expect(await refusal(activity(backend, dana, "not-a-project-id"))).toEqual(await refusal(threads(dana, "not-a-project-id")));
  });
}
