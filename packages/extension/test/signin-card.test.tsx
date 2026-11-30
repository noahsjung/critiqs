import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CardRequest } from "../src/card-protocol.ts";
import type { SignInHandle } from "../src/overlay-protocol.ts";
import { SignInCard, type SignInStep } from "../src/signin/SignInCard.tsx";

// The sign-in card as Critiqs's sign-in page draws it, in a frame the
// reviewed page can't read: every step asks the worker, which keeps the
// attempt; the card holds only its handle.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

/** Draws the card with a stand-in for the worker that answers each request type from `answers`. */
async function draw(answers: Record<string, unknown>, props: { initial?: SignInStep; onClose?: () => void } = {}) {
  const sent: unknown[] = [];
  let signedIn = 0;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <SignInCard
        send={async (request: CardRequest) => {
          sent.push(request);
          return (answers[request.type] ?? null) as never;
        }}
        onSignedIn={() => void signedIn++}
        {...props}
      />,
    ),
  );
  return { container, sent, signedIn: () => signedIn };
}

async function type(container: HTMLElement, name: string, value: string) {
  const field = container.querySelector(`input[name="${name}"]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void field.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

const heading = (container: HTMLElement) => container.querySelector("h1")?.textContent;

test("the email goes to the worker, which keeps the attempt; the card holds only its handle and shows the development code", async () => {
  const handle = "h".repeat(43);
  const { container, sent, signedIn } = await draw({
    "critiqs:sign-in/email": { handle, email: "dana@example.com", developmentCode: "123456" },
    "critiqs:sign-in/code": { status: "signed-in" },
  });
  // In the frame the email field is an email field again, with Chrome's autofill. (The content script's edit guard
  // makes its own page's email fields text fields; this test process may share that change, the frame never does,
  // so the type is read from the card's source.)
  const email = container.querySelector('input[name="email"]') as HTMLInputElement;
  expect(email.autocomplete).toBe("email");
  const source = await Bun.file(new URL("../src/signin/SignInCard.tsx", import.meta.url)).text();
  const at = source.indexOf('name="email"');
  const tag = source.slice(source.lastIndexOf("<input", at), source.indexOf("/>", at));
  expect(/\btype="email"/.test(tag)).toBe(true);
  await type(container, "email", " dana@example.com ");
  expect(sent).toEqual([{ type: "critiqs:sign-in/email", email: "dana@example.com" }]);
  expect(heading(container)).toBe("Check your email");
  expect(container.textContent).toContain("Development code: 123456");
  await type(container, "code", "123456");
  expect(sent.at(-1)).toEqual({ type: "critiqs:sign-in/code", handle, code: "123456" });
  expect(signedIn()).toBe(1);
});

test("a frame drawn in the middle of a sign-in starts at the code step for the same email", async () => {
  const handle = "r".repeat(43) as SignInHandle;
  const { container, sent } = await draw({ "critiqs:sign-in/code": { status: "needs-name" } }, { initial: { name: "code", handle, email: "dana@example.com" } });
  expect(heading(container)).toBe("Check your email");
  expect(container.textContent).toContain("Enter the code we sent to dana@example.com.");
  await type(container, "code", "654321");
  expect(sent).toEqual([{ type: "critiqs:sign-in/code", handle, code: "654321" }]);
  expect(heading(container)).toBe("Choose your name");
});

test("the card asked for after the sign-in ended offers Not now", async () => {
  let closed = 0;
  const { container } = await draw({}, { onClose: () => void closed++ });
  const notNow = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Not now")!;
  await act(async () => notNow.click());
  expect(closed).toBe(1);
});
