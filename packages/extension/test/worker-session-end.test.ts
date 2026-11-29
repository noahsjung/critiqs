import { expect, test } from "bun:test";
import { RETRY_MS, type Send, UNREACHABLE, WorkerSession } from "../src/overlay/WorkerSession.ts";

// The page learns that the sign-in ended without waiting for its own token to
// fall due: the worker tells it when the session ends, on this computer's
// clock, and the page's own timer asks again then. While the sign-in stands but
// the worker can't renew it (offline, or the service failed), the page says so
// and keeps trying, instead of dropping the pins under a signed-in avatar.

const dana = { id: "dana", name: "Dana", email: "dana@example.com" };

function worker(answers: { session: () => unknown; token: () => unknown }) {
  const sent: string[] = [];
  const send = (async (request: { type: string }) => {
    sent.push(request.type);
    if (request.type === "critiqs:session") return answers.session();
    if (request.type === "critiqs:token") return answers.token();
    return null;
  }) as Send;
  let asked = 0;
  const made = new WorkerSession(send, () => void asked++);
  return { made, sent, asked: () => asked };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("before the session's end the timer asks the worker nothing, so Chrome can stop it; once it has passed, it asks who is signed in", async () => {
  const now = 1_000_000;
  let reviewer: typeof dana | null = dana;
  const { made, sent } = worker({ session: () => ({ reviewer, endsAt: reviewer === null ? undefined : now + 60_000 }), token: () => ({ token: "t" }) });
  await made.refresh();
  sent.length = 0;
  for (let at = now; at < now + 60_000; at += 500) made.tick(at);
  expect(sent).toEqual([]);
  reviewer = null;
  made.tick(now + 60_000);
  await settle();
  expect(sent).toEqual(["critiqs:session"]);
  expect(made.getSnapshot().reviewer).toBeNull();
  // Signed out now: nothing more to ask.
  made.tick(now + 120_000);
  expect(sent).toEqual(["critiqs:session"]);
});

test("past the end, it asks at most every few seconds while the worker still names the reviewer", async () => {
  const now = 2_000_000;
  const { made, sent } = worker({ session: () => ({ reviewer: dana, endsAt: now }), token: () => ({ token: "t" }) });
  await made.refresh();
  sent.length = 0;
  for (let at = now; at < now + 4000; at += 500) made.tick(at);
  await settle();
  expect(sent).toEqual(["critiqs:session"]);
});

test("no token while the sign-in stands: Critiqs says it can't reach its service, keeps the reviewer, and tries again until a token comes", async () => {
  let token: string | null = null;
  const { made, sent, asked } = worker({ session: () => ({ reviewer: dana, endsAt: Date.now() + 86_400_000 }), token: () => (token === null ? { token: null, unreachable: true } : { token }) });
  await made.refresh();
  expect(await made.fetchAccessToken({ forceRefreshToken: false })).toBeNull();
  expect(made.getSnapshot()).toMatchObject({ reviewer: { id: "dana" }, problem: UNREACHABLE });
  expect(UNREACHABLE).toBe("Critiqs can't reach its service. Trying again.");
  // Asked to sign in meanwhile, it doesn't ask for the card: signing in again wouldn't help.
  await made.signIn();
  expect(asked()).toBe(0);
  sent.length = 0;
  made.tick(Date.now() + 1000);
  expect(sent).toEqual([]);
  token = "back";
  made.tick(Date.now() + RETRY_MS + 1000);
  await settle();
  expect(sent).toEqual(["critiqs:token"]);
  expect(made.getSnapshot().problem).toBeNull();
});

test("the worker not answering at all counts as not reaching the service; a token with no reviewer kept is the sign-in ending", async () => {
  const silent = worker({ session: () => ({ reviewer: dana }), token: () => null });
  await silent.made.refresh();
  await silent.made.fetchAccessToken({ forceRefreshToken: false });
  expect(silent.made.getSnapshot().problem).toBe(UNREACHABLE);

  let reviewer: typeof dana | null = dana;
  const ended = worker({ session: () => ({ reviewer }), token: () => ({ token: null }) });
  await ended.made.refresh();
  reviewer = null;
  await ended.made.fetchAccessToken({ forceRefreshToken: false });
  await settle();
  expect(ended.made.getSnapshot()).toMatchObject({ reviewer: null, problem: null });
});
