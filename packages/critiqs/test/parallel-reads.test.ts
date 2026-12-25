import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listMockups, postReply, readMockup, readThread } from "../bin/agent.mjs";

// Which requests the reading tools send together, and that sending them
// together changes neither their results nor which failure is reported.

const TEAM = "https://team.convex.cloud";
const SITE = "https://team.convex.site";
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const settle = () => new Promise((done) => setTimeout(done, 5));
const anchor = { screen: "home", viewState: {}, scope: "screen", target: {}, evidence: { url: "https://proto.example/" } };
const message = (index: number) => ({ _id: `m${index}`, authorId: `u${index}`, author: { name: `Person ${index}` }, createdAt: index, body: `Message ${index}`, mentions: [] });
/** A thread's messages: 90 in `long`, two pages past the first; one in any other. */
const messagesIn = (threadId: string) => Array.from({ length: threadId === "long" ? 90 : 1 }, (_, index) => message(index));
const snapshots = ["s1", "s2", "s3"].map((id, index) => ({ _id: id, width: 1440 - index, height: 900, capturedAt: 1 }));
const mockup = { _id: "k1", title: "Save", source: { url: "https://proto.example/", screen: "home" }, createdByName: "Dana", createdAt: 1, updatedAt: 1, versionCount: 1, threadCount: 1, snapshots, threads: [] };
const edits = Object.fromEntries(snapshots.map(({ _id }) => [_id, [{ kind: "text", node: 1, text: "Save changes" }]]));

const ANSWERS: Record<string, (args: any) => unknown> = {
  "projects:get": () => ({ name: "Pilot", reviewUrl: "https://proto.example/" }),
  "threads:get": ({ threadId, paginationOpts: { numItems, cursor } }) => {
    const all = messagesIn(threadId);
    const end = Number(cursor ?? 0) + numItems;
    return { _id: threadId, projectId: "p1", status: "open", tags: [], anchor, messageCount: all.length, page: all.slice(end - numItems, end), isDone: end >= all.length, continueCursor: String(end) };
  },
  "threads:listReactions": () => ({ page: [{ messageId: "m0", emoji: "👍", mine: true }], isDone: true, continueCursor: "" }),
  "threads:reply": () => "m99",
  "mockups:list": () => [mockup],
  "mockups:get": () => ({ ...mockup, projectId: "p1", linkedThreadIds: ["l1", "l2"], versions: [{ number: 1, summary: "Renamed", authorName: "Dana", byAi: false, createdAt: 1, restoredFrom: null, threadId: null, messageId: null, edits }] }),
  "mockups:threads": () => [{ _id: "d1" }],
};

/**
 * A backend that answers in rounds: every request waiting is answered at once,
 * when no more arrive. `rounds` is thus each round trip and what it carried.
 * Requests named in `failures` are refused with that name; with `slowest`,
 * that one is answered only after the others.
 */
function backend({ failures = [], slowest = null, config = {} }: { failures?: string[]; slowest?: string | null; config?: Record<string, unknown> } = {}) {
  const config_ = { protocol: 99, signInUrl: SITE, mockups: true, agentReplies: true, ...config };
  const rounds: string[][] = [];
  const bodies: { path: string; args: any }[] = [];
  let waiting: { name: string; answer: () => void }[] = [];
  let scheduled = false;
  const release = () => {
    scheduled = false;
    const round = waiting;
    waiting = [];
    rounds.push(round.map(({ name }) => name).sort());
    for (const { name, answer } of round) name === slowest ? setTimeout(answer, 20) : answer();
  };
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const body = init.body === undefined ? null : JSON.parse(String(init.body));
    if (body !== null) bodies.push(body);
    const id = body === null ? url.searchParams.get("snapshotId") : body.path === "threads:get" ? body.args.threadId : null;
    const name = `${body?.path ?? url.pathname}${id === null ? "" : ` ${id}`}`;
    await new Promise<void>((answer) => {
      waiting.push({ name, answer });
      if (!scheduled) setTimeout(release, 5);
      scheduled = true;
    });
    if (url.pathname === "/critiqs/config") return Response.json(config_);
    if (failures.includes(name)) {
      return body === null ? new Response(null, { status: 404 }) : Response.json({ status: "error", errorMessage: `Refused ${name}` });
    }
    if (body === null) return new Response(`<html><body data-critiqs-node="1">Copy ${id}</body></html>`);
    return Response.json({ status: "success", value: ANSWERS[body.path]!(body.args) });
  }) as unknown as typeof fetch;

  const folder = mkdtempSync(join(tmpdir(), "critiqs-parallel-reads-"));
  folders.push(folder);
  const entry = { origin: SITE, bindings: [{ backend: TEAM, site: SITE }], refreshToken: "r1", accessToken: "a1", accessExpiresAt: Date.now() + 600_000 };
  writeFileSync(join(folder, "sign-in.v2.json"), JSON.stringify({ version: 2, services: { [SITE]: entry } }));
  return { services: { env: { CRITIQS_CONFIG_DIR: folder }, fetchFn }, rounds, bodies };
}

/** What a tool sent after the backend was looked up. */
const sent = (rounds: string[][]) => rounds.slice(1);
const CONFIG = ["/critiqs/config"];

test("a thread and its reactions are read together", async () => {
  const { services, rounds } = backend();
  const { project, thread } = await readThread({ thread: "t1", backend: TEAM }, services);
  expect(sent(rounds)).toEqual([["threads:get t1", "threads:listReactions"], ["projects:get"]]);
  expect(project).toEqual({ id: "p1", name: "Pilot", reviewUrl: "https://proto.example/" });
  expect(thread.messages.map(({ id, reactions }) => ({ id, reactions }))).toEqual([{ id: "m0", reactions: [{ emoji: "👍", count: 1, mine: true }] }]);
});

test("a project and its mockups are read together, once the backend is known to have mockups", async () => {
  const { services, rounds } = backend();
  const result = await listMockups({ projectId: "p1", backend: TEAM }, services);
  expect(sent(rounds)).toEqual([CONFIG, ["mockups:list", "projects:get"]]);
  expect({ name: result.project.name, mockups: result.mockups.map(({ id }) => id) }).toEqual({ name: "Pilot", mockups: ["k1"] });
});

test("a mockup's project, threads, and linked threads are read together, then its page copies", async () => {
  const { services, rounds } = backend({ slowest: "/mockup/snapshot s1" });
  const result = await readMockup({ mockup: "k1", backend: TEAM }, services);
  expect(sent(rounds)).toEqual([
    CONFIG,
    ["mockups:get"],
    ["mockups:threads", "projects:get", "threads:get l1", "threads:get l2"],
    ["threads:get d1"],
    ["/mockup/snapshot s1", "/mockup/snapshot s2", "/mockup/snapshot s3"],
  ]);
  // Each copy keeps its place and its own markup, though the first was answered last.
  expect(result.copies.map(({ id, edits }) => [id, (edits[0] as any).original.text])).toEqual([["s1", "Copy s1"], ["s2", "Copy s2"], ["s3", "Copy s3"]]);
  expect(result.threads.map(({ id }) => id)).toEqual(["d1"]);
  expect(result.linkedThreads.map(({ id, link }) => [id, link])).toEqual([["l1", "https://proto.example/?critiqs=l1"], ["l2", "https://proto.example/?critiqs=l2"]]);
});

test("a reply that mentions no one reads one message; one with a mention reads them all", async () => {
  const plain = backend();
  const reply = await postReply({ thread: "long", body: "Fixed", backend: TEAM }, plain.services);
  // The reply is sent only after the feature check, then the access check, have passed.
  expect(sent(plain.rounds)).toEqual([CONFIG, ["threads:get long"], ["projects:get", "threads:reply"]]);
  expect(plain.bodies[0]!.args.paginationOpts).toEqual({ numItems: 1, cursor: null });
  expect(reply).toMatchObject({ messageId: "m99", body: "Fixed", link: "https://proto.example/?critiqs=long.m99", project: { id: "p1", name: "Pilot" } });

  // Someone who wrote only the last message is still found.
  const mentioning = backend();
  const mentioned = await postReply({ thread: "long", body: "Fixed", mention: ["u89"], backend: TEAM }, mentioning.services);
  expect(sent(mentioning.rounds)).toEqual([CONFIG, ["threads:get long"], ["threads:get long"], ["threads:get long"], ["projects:get", "threads:reply"]]);
  expect(mentioned).toMatchObject({ body: "@Person 89 Fixed", mentioned: [{ id: "u89", name: "Person 89" }] });
});

test("a reply is never sent when the backend can't take it or the thread can't be read", async () => {
  const older = backend({ config: { agentReplies: false } });
  await expect(postReply({ thread: "t1", body: "Fixed", backend: TEAM }, older.services)).rejects.toThrow("runs an older version that can't post agent replies yet");
  expect(older.bodies).toEqual([]);

  const refused = backend({ failures: ["threads:get t1"] });
  await expect(postReply({ thread: "t1", body: "Fixed", backend: TEAM }, refused.services)).rejects.toThrow("Refused threads:get t1");
  await settle();
  expect(refused.bodies.map(({ path }) => path)).toEqual(["threads:get"]);
});

test("when reads sent together fail, the one that used to be read first is reported, however late it fails, and none goes unhandled", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  const tools = {
    thread: (services: any) => readThread({ thread: "t1", backend: TEAM }, services),
    mockups: (services: any) => listMockups({ projectId: "p1", backend: TEAM }, services),
    mockup: (services: any) => readMockup({ mockup: "k1", backend: TEAM }, services),
    reply: (services: any) => postReply({ thread: "t1", body: "Fixed", backend: TEAM }, services),
  };
  // Each tool's reads that overlap, in the order they were read one by one.
  const cases: [keyof typeof tools, string[]][] = [
    ["thread", ["threads:get t1", "threads:listReactions"]],
    ["mockups", ["projects:get", "mockups:list"]],
    ["mockup", ["projects:get", "mockups:threads", "threads:get l1", "threads:get l2"]],
    ["mockup", ["/mockup/snapshot s1", "/mockup/snapshot s2", "threads:get l1"]],
    ["reply", ["threads:reply", "projects:get"]],
  ];
  const messageOf = (name: string) => (name.startsWith("/mockup") ? `Page copy ${name.split(" ")[1]} isn't available.` : `Refused ${name}`);
  try {
    const runs = cases.flatMap(([tool, reads]) => reads.map((first, index) => ({ tool, first, failures: reads.slice(index) })));
    const reported = await Promise.all(
      runs.map(({ tool, first, failures }) => tools[tool](backend({ failures, slowest: first }).services).then(() => "nothing", (error: Error) => error.message)),
    );
    expect(reported).toEqual(runs.map(({ first }) => messageOf(first)));
    await new Promise((done) => setTimeout(done, 40));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
