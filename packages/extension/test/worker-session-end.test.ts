import { expect, test } from "bun:test";
import { RETRY_LATER_MS, RETRY_MS, type Send, UNREACHABLE, WorkerSession } from "../src/overlay/WorkerSession.ts";

// The tab keeps one sign-in state, taken from the worker's answers: good,
// ended, or can't tell. Its own timer asks the worker again once the session's
// end passes (and not before, so Chrome can stop the worker), and, while the
// worker can't tell, tries again by itself, backing off after a minute and as
// long as a rate limit asked. Can't tell never asks for the sign-in card and
// keeps the reviewer the interface is for.

const dana = { id: "dana", name: "Dana", email: "dana@example.com" };
const good = (endsAt: number | null = null) => ({ state: "good", reviewer: dana, endsAt });

const clock = { at: Date.now() };
function worker(answers: { session: () => unknown; token: () => unknown }) {
  const sent: string[] = [];
  const send = (async (request: { type: string }) => {
    sent.push(request.type);
    if (request.type === "critiqs:session") return answers.session();
    if (request.type === "critiqs:token") return answers.token();
    return null;
  }) as Send;
  let asked = 0;
  const made = new WorkerSession(send, () => void asked++, () => clock.at);
  return { made, sent, asked: () => asked };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("before the session's end the timer asks the worker nothing, so Chrome can stop it; once it has passed, it asks who is signed in", async () => {
  const now = 1_000_000;
  let ended = false;
  const { made, sent } = worker({ session: () => ({ signIn: ended ? { state: "ended" } : good(now + 60_000) }), token: () => ({ signIn: good(), token: "t" }) });
  await made.refresh();
  sent.length = 0;
  for (let at = now; at < now + 60_000; at += 500) made.tick(at);
  expect(sent).toEqual([]);
  ended = true;
  made.tick(now + 60_000);
  await settle();
  expect(sent).toEqual(["critiqs:session"]);
  expect(made.getSnapshot()).toMatchObject({ reviewer: null, signIn: "ended" });
  made.tick(now + 120_000);
  expect(sent).toEqual(["critiqs:session"]);
});

test("past the end, it asks at most every few seconds while the worker still says the sign-in is good", async () => {
  const now = 2_000_000;
  const { made, sent } = worker({ session: () => ({ signIn: good(now) }), token: () => ({ signIn: good(), token: "t" }) });
  await made.refresh();
  sent.length = 0;
  for (let at = now; at < now + 4000; at += 500) made.tick(at);
  await settle();
  expect(sent).toEqual(["critiqs:session"]);
});

test("can't tell: the reviewer stays, no sign-in card, and it asks again by itself until the worker can tell", async () => {
  let reachable = false;
  const { made, sent, asked } = worker({ session: () => ({ signIn: good() }), token: () => (reachable ? { signIn: good(), token: "back" } : { signIn: { state: "unknown", retryAfterMs: null }, token: null }) });
  await made.refresh();
  expect(await made.fetchAccessToken({ forceRefreshToken: false })).toBeNull();
  expect(made.getSnapshot()).toMatchObject({ reviewer: { id: "dana" }, signIn: "unknown", problem: null });
  expect(UNREACHABLE).toBe("Critiqs can't reach its service. Trying again.");
  await made.signIn();
  expect(asked()).toBe(0);
  sent.length = 0;
  made.tick(clock.at + 1000);
  expect(sent).toEqual([]);
  reachable = true;
  made.tick(clock.at + RETRY_MS + 1000);
  await settle();
  expect(sent).toEqual(["critiqs:token"]);
  expect(made.getSnapshot()).toMatchObject({ signIn: "good", reviewer: { id: "dana" } });
});

test("it backs off to half a minute after a minute of failing, and waits as long as a rate limit asked", async () => {
  let retryAfterMs: number | null = null;
  const { made, sent } = worker({ session: () => ({ signIn: good() }), token: () => ({ signIn: { state: "unknown", retryAfterMs }, token: null }) });
  await made.refresh();
  const start = (clock.at = 5_000_000);
  await made.fetchAccessToken({ forceRefreshToken: false });
  // Every 5 s for the first minute.
  sent.length = 0;
  for (let at = start; at <= start + 60_000; at += 500) {
    clock.at = at;
    made.tick(at);
    await settle();
  }
  const firstMinute = sent.length;
  expect(firstMinute).toBeGreaterThanOrEqual(10);
  expect(firstMinute).toBeLessThanOrEqual(13);
  // Then every 30 s.
  sent.length = 0;
  for (let at = start + 60_500; at <= start + 180_000; at += 500) {
    clock.at = at;
    made.tick(at);
    await settle();
  }
  expect(sent.length).toBeLessThanOrEqual(Math.ceil(120_000 / RETRY_LATER_MS) + 2);
  // A rate limit's Retry-After: nothing asked before it.
  const limited = worker({ session: () => ({ signIn: good() }), token: () => ({ signIn: { state: "unknown", retryAfterMs: 20_000 }, token: null }) });
  await limited.made.refresh();
  const at = (clock.at = 9_000_000);
  await limited.made.fetchAccessToken({ forceRefreshToken: false });
  limited.sent.length = 0;
  for (let t = at; t < at + 19_000; t += 500) {
    clock.at = t;
    limited.made.tick(t);
  }
  expect(limited.sent).toEqual([]);
  clock.at = at + 20_500;
  limited.made.tick(at + 20_500);
  await settle();
  expect(limited.sent).toEqual(["critiqs:token"]);
  retryAfterMs = null;
});

test("the worker not answering at all is can't tell; ended from any answer draws the sign-in card when asked", async () => {
  const silent = worker({ session: () => ({ signIn: good() }), token: () => null });
  await silent.made.refresh();
  await silent.made.fetchAccessToken({ forceRefreshToken: false });
  expect(silent.made.getSnapshot()).toMatchObject({ signIn: "unknown", reviewer: { id: "dana" } });

  let state: unknown = good();
  const ended = worker({ session: () => ({ signIn: state }), token: () => ({ signIn: state, token: null }) });
  await ended.made.refresh();
  state = { state: "ended" };
  await ended.made.signIn();
  expect(ended.made.getSnapshot()).toMatchObject({ reviewer: null, signIn: "ended" });
  expect(ended.asked()).toBe(1);
});

test("a refusal that isn't about the sign-in stays what it is: a problem, not can't tell or ended", async () => {
  const { made } = worker({ session: () => ({ refused: "Chrome didn't let Critiqs keep its sign-in from pages in this browser." }), token: () => null });
  await made.refresh();
  expect(made.getSnapshot()).toMatchObject({ signIn: "loading", problem: "Chrome didn't let Critiqs keep its sign-in from pages in this browser." });
});

test("a retry still out starts no other, however long its answer takes", async () => {
  let answer: (value: unknown) => void = () => undefined;
  const sent: string[] = [];
  const send = (async (request: { type: string }) => {
    sent.push(request.type);
    if (request.type === "critiqs:session") return { signIn: good() };
    return await new Promise((resolve) => (answer = resolve as (value: unknown) => void));
  }) as Send;
  const made = new WorkerSession(send, () => undefined, () => clock.at);
  await made.refresh();
  clock.at = 20_000_000;
  // The first ask goes unanswered for long: the session can't tell.
  void made.fetchAccessToken({ forceRefreshToken: false });
  answer({ signIn: { state: "unknown", retryAfterMs: null }, token: null });
  await settle();
  sent.length = 0;
  // A retry goes out, and stays out past several retry intervals.
  for (let at = clock.at + RETRY_MS; at < clock.at + RETRY_MS + 4 * RETRY_MS; at += 500) made.tick(at);
  expect(sent).toEqual(["critiqs:token"]);
  answer({ signIn: { state: "unknown", retryAfterMs: null }, token: null });
  await settle();
  clock.at += 10 * RETRY_MS;
  made.tick(clock.at);
  expect(sent).toEqual(["critiqs:token", "critiqs:token"]);
});

test("an ask that never comes back is counted lost after 30 s, so the page asks again", async () => {
  const sent: string[] = [];
  const send = (async (request: { type: string }) => {
    sent.push(request.type);
    if (request.type === "critiqs:session") return { signIn: good() };
    if (sent.filter((type) => type === "critiqs:token").length === 1) return { signIn: { state: "unknown", retryAfterMs: null }, token: null };
    return await new Promise(() => undefined);
  }) as Send;
  const made = new WorkerSession(send, () => undefined, () => clock.at);
  await made.refresh();
  clock.at = 30_000_000;
  await made.fetchAccessToken({ forceRefreshToken: false });
  sent.length = 0;
  made.tick(clock.at + RETRY_MS);
  expect(sent).toEqual(["critiqs:token"]);
  made.tick(clock.at + RETRY_MS + 20_000);
  expect(sent).toEqual(["critiqs:token"]);
  made.tick(clock.at + RETRY_MS + 31_000);
  expect(sent).toEqual(["critiqs:token", "critiqs:token"]);
});

test("a question about the sign-in the worker never answers counts as can't tell after a while, so nothing waits on it for ever", async () => {
  const send = (async (request: { type: string }) => {
    if (request.type === "critiqs:session") return { signIn: good() };
    return await new Promise(() => undefined);
  }) as Send;
  const made = new WorkerSession(send, () => undefined, () => clock.at, 50);
  await made.refresh();
  expect(await made.fetchAccessToken({ forceRefreshToken: false })).toBeNull();
  expect(made.getSnapshot()).toMatchObject({ signIn: "unknown", reviewer: { id: "dana" } });
});
