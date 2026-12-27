import { afterEach, beforeEach, expect, mock, onTestFinished, test } from "bun:test";
import { act } from "react";
import { measured, saveCommentOnScriptedPage, unmountPanel } from "./scripted-page.tsx";

// A frame that loads a page without Critiqs never answers, and no other page
// layer takes over to cancel what was waiting: saving a comment gives up after
// a deadline and says why, instead of staying "Saving…".

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const deadlineModule = "../src/page-layer/deadlines.ts";
beforeEach(async () => {
  const original = { ...(await import(deadlineModule)) };
  onTestFinished(async () => {
    await mock.module(deadlineModule, () => original);
  });
  await mock.module(deadlineModule, () => ({ PAGE_ANSWER_MS: 30, PAGE_CAPTURE_MS: 30 }));
});
afterEach(unmountPanel);

test("a page that never answers ends the save with an error the reviewer can act on", async () => {
  const { shadow, created } = await saveCommentOnScriptedPage({ measure: () => new Promise(() => {}) });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 80)));
  const form = shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(form.textContent).toContain("The prototype's page didn't answer");
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent).toBe("Comment");
  expect(created).toEqual([]);
});

test("once the comment's place is measured, a page that stops answering while it is captured saves it without a picture", async () => {
  let measures = 0;
  const { created } = await saveCommentOnScriptedPage({ measure: () => (++measures === 1 ? measured() : new Promise(() => {})) });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 120)));
  expect(created).toHaveLength(1);
  expect(created[0]!.anchor.evidence.url).toBe("https://prototype.example/pilot");
  expect(created[0]!.capture.status).toBe("failed");
});
