// Runs in Chrome, on a page served with a review link's headers (see
// ../check-copy-referrer.ts): takes a hostile page copy through the panel's
// real code, the review frame's endpoint (`reviewEndpoint`, which cleans every
// copy) and Mockup mode's renderer (`renderSnapshot`), then requests an image
// from the prototype's host. The check reads the Referer of every request that
// host gets. `?control` parses the same copy with this window's own
// `DOMParser` instead, to show the browser applies a parsed copy's referrer
// policy at all.
import type { PageCopy } from "@critiqs/core";
import { renderSnapshot } from "../../../../packages/react/src/mockup/render.ts";
import { reviewEndpoint } from "../../../../packages/react/src/page-layer/review.ts";

const prototype = new URLSearchParams(location.search).get("prototype")!;
const control = new URLSearchParams(location.search).has("control");

/** A copy as a prototype's own scripts could send it: a referrer policy in the head, in the body, and set again by a change. */
const hostile = [
  '<!DOCTYPE html><html class="dark"><head><meta name="referrer" content="unsafe-url">',
  `<link rel="stylesheet" href="${prototype}/copy.css"></head>`,
  '<body data-critiqs-node="1"><meta name="referrer" content="unsafe-url" data-critiqs-node="2">',
  `<img src="${prototype}/copy.png" data-critiqs-node="3"></body></html>`,
].join("");

async function run(): Promise<string> {
  if (control) {
    new DOMParser().parseFromString(hostile, "text/html");
    return "parsed in this window";
  }
  const copy: PageCopy = {
    html: hostile,
    width: 800,
    height: 600,
    viewportWidth: 800,
    viewportHeight: 600,
    scrollY: 0,
    capturedAt: 1,
    url: `${prototype}/pilot`,
    context: { screen: "pilot", viewState: {}, persona: null },
    recordKey: null,
  };
  const endpoint = reviewEndpoint(
    { request: async () => copy as never, on: () => () => {}, close: () => {} },
    { frameOrigin: prototype, mapUrl: (url) => url.href },
  );
  const cleaned = await endpoint.request("copyPage", {} as never);
  const frame = document.body.appendChild(document.createElement("iframe"));
  // Mockup mode shows the copy as stored, with a change that sets the body's referrer policy again.
  await renderSnapshot(frame, (cleaned as PageCopy).html, [{ kind: "attribute", node: 2, name: "content", value: "unsafe-url" }], 0);
  const shown = frame.contentDocument!;
  return `shown: html class "${shown.documentElement.className}", ${shown.doctype === null ? "no doctype" : "doctype"}, ${shown.images.length} image`;
}

run().then(
  (result) => {
    // After the copy: a request from the review page itself.
    new Image().src = `${prototype}/after.png`;
    (window as { checkResult?: string }).checkResult = result;
  },
  (error) => ((window as { checkResult?: string }).checkResult = `error: ${String(error)}`),
);
