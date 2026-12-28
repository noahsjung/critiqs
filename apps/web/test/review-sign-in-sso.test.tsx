import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type PanelSignIn, PanelSignInError } from "@critiqs/core";
import { act } from "react";
import type { PanelOptions } from "../src/shared.ts";
import type { ReviewHost } from "../src/ui/ReviewPage.tsx";
import { button, click, fakeAuth, fakeBackend, render, settle, text, type } from "./render.tsx";
import { createReviewHost, readyReviewOpen, reviewPageNode, stubFrameContentWindow } from "./web-harness.tsx";

// A review link's in-page sign-in, for an address whose organization signs in
// only through its own sign-in page (`sso-required`): the dialog offers the
// website's sign-in window instead of ending at an error, and the page goes on
// as it would after an email code.

let restoreFrames: (() => void) | null = null;
beforeEach(() => {
  restoreFrames = stubFrameContentWindow();
});
afterEach(() => {
  restoreFrames?.();
  restoreFrames = null;
});

// The sign-in service's answer (`panelSsoRequired` in the backend's http.ts).
const ssoRequired = () =>
  new PanelSignInError("sso-required", "Your organization signs in through its own sign-in page. Sign in from the sign-in window instead.");

/** A controllable sign-in window: each call waits until the test finishes or fails it. */
function fakeWindow() {
  const opened: { finish: () => void; fail: (error: Error) => void }[] = [];
  const signIn = () =>
    new Promise<void>((resolve, reject) => {
      opened.push({ finish: resolve, fail: reject });
    });
  return { opened, signIn };
}

const fakeHost = (signInClient: Partial<PanelSignIn>, signIn: () => Promise<void>) =>
  createReviewHost({ signInClient, signIn });

async function openPage(host: ReviewHost, adopted: string[] = []) {
  const backend = fakeBackend({
    openReviewLink: async () => readyReviewOpen(),
    adoptReviewLease: async (leaseId: string) => {
      adopted.push(leaseId);
      return { kind: "adopted", projectId: "project-1", projectName: "Acme" };
    },
  });
  const container = await render(reviewPageNode(host), { backend, auth: fakeAuth(null) });
  await settle();
  await settle();
  return container;
}

const dialogOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="dialog"]');

/** Asks to sign in as a post would, and sends a code to an address whose organization requires its own sign-in. */
async function reachOrganizationStep(container: HTMLElement, mounted: { options: PanelOptions }[], answers: boolean[]) {
  await act(async () => void mounted[0]!.options.review!.ensureReviewer().then((value) => answers.push(value)));
  const dialog = dialogOf(container)!;
  await type(dialog.querySelector('input[name="email"]'), "alice@acme.com");
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  await settle();
}

describe("sign-in for an organization that requires its own sign-in page", () => {
  test("sso-required offers the organization's sign-in instead of a dead end, and signing in there continues the post", async () => {
    const popup = fakeWindow();
    const { host, mounted, accepted } = fakeHost({ sendCode: async () => Promise.reject(ssoRequired()) }, popup.signIn);
    const adopted: string[] = [];
    const container = await openPage(host, adopted);
    const answers: boolean[] = [];
    await reachOrganizationStep(container, mounted, answers);

    const dialog = dialogOf(container)!;
    expect(text(dialog)).toContain("Sign in with your organization");
    expect(text(dialog)).toContain("opens in a new window");
    expect(dialog.querySelector('input[name="email"]')).toBeNull();
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    const primary = dialog.querySelector<HTMLButtonElement>("button.primary")!;
    expect(primary.textContent).toBe("Sign in with your organization");
    expect(document.activeElement).toBe(primary);

    // The window opens in the click itself, so the browser allows it.
    await click(primary);
    expect(popup.opened.length).toBe(1);
    expect(text(dialogOf(container)!)).toContain("Finish signing in in the other window.");
    expect(button(dialogOf(container)!, "Sign in with your organization")!.disabled).toBe(true);
    expect(answers).toEqual([]);

    await act(async () => popup.opened[0]!.finish());
    await settle();
    await settle();
    expect(answers).toEqual([true]);
    expect(dialogOf(container)).toBeNull();
    // The window keeps its own tokens; nothing passes through the panel's sign-in.
    expect(accepted).toEqual([]);
    expect(adopted).toEqual(["lease-1"]);
    expect(mounted[0]!.options.review).toBeDefined();
  });

  test("a sign-in window that fails or is closed says so and stays open for another try or Cancel", async () => {
    const popup = fakeWindow();
    const { host, mounted } = fakeHost({ sendCode: async () => Promise.reject(ssoRequired()) }, popup.signIn);
    const adopted: string[] = [];
    const container = await openPage(host, adopted);
    const answers: boolean[] = [];
    await reachOrganizationStep(container, mounted, answers);

    await click(button(dialogOf(container)!, "Sign in with your organization"));
    await act(async () => popup.opened[0]!.fail(new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.")));
    await settle();
    const dialog = dialogOf(container)!;
    expect(dialog.querySelector('[role="alert"]')!.textContent).toContain("Your browser blocked the sign-in window");
    expect(button(dialog, "Sign in with your organization")!.disabled).toBe(false);
    expect(answers).toEqual([]);

    // Another try opens another window.
    await click(button(dialog, "Sign in with your organization"));
    expect(popup.opened.length).toBe(2);
    await act(async () => popup.opened[1]!.fail(new Error("The sign-in window was closed.")));
    await settle();
    expect(dialogOf(container)!.querySelector('[role="alert"]')!.textContent).toContain("The sign-in window was closed.");

    await click(button(dialogOf(container)!, "Cancel"));
    await settle();
    expect(answers).toEqual([false]);
    expect(dialogOf(container)).toBeNull();
    expect(adopted).toEqual([]);
  });

  test("a window that finishes after its dialog was cancelled answers nothing and never closes a newer sign-in", async () => {
    const popup = fakeWindow();
    const { host, mounted } = fakeHost({ sendCode: async () => Promise.reject(ssoRequired()) }, popup.signIn);
    const adopted: string[] = [];
    const container = await openPage(host, adopted);
    const answers: boolean[] = [];
    await reachOrganizationStep(container, mounted, answers);
    await click(button(dialogOf(container)!, "Sign in with your organization"));
    await click(button(dialogOf(container)!, "Cancel"));
    await settle();
    expect(answers).toEqual([false]);

    // A newer sign-in is showing when the first window finishes.
    await act(async () => void mounted[0]!.options.review!.ensureReviewer().then((value) => answers.push(value)));
    expect(text(dialogOf(container)!)).toContain("Sign in to post your comment");
    await act(async () => popup.opened[0]!.finish());
    await settle();
    await settle();
    expect(answers).toEqual([false]);
    expect(dialogOf(container)).not.toBeNull();
    expect(text(dialogOf(container)!)).toContain("Sign in to post your comment");
    expect(adopted).toEqual([]);
  });

  test("a code sent before the organization required its own sign-in leads there too, and another email goes back", async () => {
    const popup = fakeWindow();
    const sent: string[] = [];
    const { host, mounted } = fakeHost(
      {
        sendCode: async (email) => {
          sent.push(email);
          return { attempt: "attempt-1", email };
        },
        checkCode: async () => Promise.reject(ssoRequired()),
      },
      popup.signIn,
    );
    const container = await openPage(host);
    const answers: boolean[] = [];
    await reachOrganizationStep(container, mounted, answers);
    await type(container.querySelector('input[name="code"]'), "123456");
    await act(async () => container.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit());
    await settle();
    expect(text(dialogOf(container)!)).toContain("Sign in with your organization");

    await click(button(dialogOf(container)!, "Use another email"));
    const dialog = dialogOf(container)!;
    expect(dialog.querySelector('input[name="email"]')).not.toBeNull();
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    expect(popup.opened).toEqual([]);
    expect(sent).toEqual(["alice@acme.com"]);
    expect(answers).toEqual([]);
  });
});
