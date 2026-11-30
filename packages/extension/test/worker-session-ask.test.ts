import { expect, test } from "bun:test";
import { type Send, WorkerSession } from "../src/overlay/WorkerSession.ts";

// When Critiqs's interface asks the reviewer to sign in (such as Comment mode
// pressed before its connection has confirmed the sign-in), the page shows the
// sign-in card only when the worker really holds no sign-in for it.

function session(token: string | null, reviewer: { id: string; name: string; email: string } | null) {
  const sent: string[] = [];
  let asked = 0;
  const send = (async (request: { type: string }) => {
    sent.push(request.type);
    const good = reviewer === null ? null : { state: "good", reviewer, endsAt: null };
    if (request.type === "critiqs:session") return { signIn: good ?? { state: "ended" } };
    if (request.type === "critiqs:token") return { signIn: token === null || good === null ? { state: "ended" } : good, token };
    return null;
  }) as Send;
  const made = new WorkerSession(send, () => void asked++);
  return { made, sent, asked: () => asked };
}

const dana = { id: "dana", name: "Dana", email: "dana@example.com" };

test("signed in with a token the worker still hands out: no sign-in card", async () => {
  const { made, sent, asked } = session("token", dana);
  await made.refresh();
  await made.signIn();
  expect(asked()).toBe(0);
  expect(sent).toEqual(["critiqs:session", "critiqs:token"]);
});

test("the sign-in ended (no token for the reviewer the page shows): the card is asked for", async () => {
  const { made, asked } = session(null, dana);
  await made.refresh();
  await made.signIn();
  expect(asked()).toBe(1);
});

test("signed out: the card is asked for without asking for a token", async () => {
  const { made, sent, asked } = session("token", null);
  await made.refresh();
  await made.signIn();
  expect(asked()).toBe(1);
  expect(sent).toEqual(["critiqs:session"]);
});
