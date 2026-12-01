// Runs in Chrome, on a page served with a review link's headers or as a host
// app's page (see ../check-copy-referrer.ts): takes hostile page copies
// through the panel's real code, the review frame's endpoint
// (`reviewEndpoint`, which cleans every copy) and Mockup mode's renderer
// (`renderSnapshot`), then requests an image from the prototype's host. The
// check reads the Referer of every request that host gets.
//
// - `?control` parses the first copy with this window's own `DOMParser`
//   instead, to show the browser applies a parsed copy's referrer policy at all.
// - `?mxss-control` shows the mutating copy after one parse, uncleaned, to
//   show that its referrer meta is text on the first parse and a live tag in
//   the frame, so the mXSS cases below would see a leak.
// - Otherwise every mXSS copy (packages/core/test/mxss-payloads.ts) is shown
//   too, twice: as stored, straight to `renderSnapshot` (a mockup made in a
//   host app, opened on the review page), and through the review frame's
//   endpoint first. Each shown copy's own document requests a probe image
//   once it has loaded, under whatever referrer policy the copy ended up with.
// - `?host` is a host app's page: copies go only straight to
//   `renderSnapshot`, as the panel's Mockup canvas shows them.
import { parsePageCopy, type PageCopy } from "@critiqs/core";
import { MUTATING_PAYLOAD, mxssPayloads } from "../../../../packages/core/test/mxss-payloads.ts";
import { renderSnapshot } from "../../../../packages/react/src/mockup/render.ts";
import { reviewEndpoint } from "../../../../packages/react/src/page-layer/review.ts";

const query = new URLSearchParams(location.search);
const prototype = query.get("prototype")!;

/** A copy as a prototype's own scripts could send it: a referrer policy in the head, in the body, and set again by a change. */
const hostile = [
  '<!DOCTYPE html><html class="dark"><head><meta name="referrer" content="unsafe-url">',
  `<link rel="stylesheet" href="${prototype}/copy.css"></head>`,
  '<body data-critiqs-node="1"><meta name="referrer" content="unsafe-url" data-critiqs-node="2">',
  `<img src="${prototype}/copy.png" data-critiqs-node="3"></body></html>`,
].join("");

const page = (body: string) => `<!DOCTYPE html><html><head></head><body data-critiqs-node="1">${body}</body></html>`;

/** The copy as the review frame's endpoint cleans it. */
async function fromFrame(html: string): Promise<string> {
  const copy: PageCopy = {
    html,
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
  return ((await endpoint.request("copyPage", {} as never)) as PageCopy).html;
}

/** Asks the shown copy's own document for an image, so the request takes the copy's referrer policy. */
function probe(frame: HTMLIFrameElement, name: string): void {
  const shown = frame.contentDocument!;
  const image = shown.createElement("img");
  image.src = `${prototype}/probe-${name}.png`;
  shown.body.append(image);
}

const liveReferrer = (doc: Document) => Array.from(doc.querySelectorAll('meta[name="referrer" i]')).filter((meta) => meta.getAttribute("content")).length;

async function run(): Promise<string> {
  if (query.has("control")) {
    new DOMParser().parseFromString(hostile, "text/html");
    return "parsed in this window";
  }
  if (query.has("mxss-control")) {
    const html = page(mxssPayloads(prototype)[MUTATING_PAYLOAD]!);
    const once = parsePageCopy(html);
    const frame = document.body.appendChild(document.createElement("iframe"));
    frame.setAttribute("sandbox", "allow-same-origin");
    await new Promise((resolve) => {
      frame.addEventListener("load", resolve, { once: true });
      frame.srcdoc = `<!DOCTYPE html>${once.documentElement.outerHTML}`;
    });
    probe(frame, MUTATING_PAYLOAD);
    return `${MUTATING_PAYLOAD} after one parse, uncleaned: ${liveReferrer(once)} live referrer meta parsed, ${liveReferrer(frame.contentDocument!)} shown`;
  }

  const frame = document.body.appendChild(document.createElement("iframe"));
  // Mockup mode shows the copy as stored, with a change that sets the body's referrer policy again.
  await renderSnapshot(frame, query.has("host") ? hostile : await fromFrame(hostile), [{ kind: "attribute", node: 2, name: "content", value: "unsafe-url" }], 0);
  const shown = frame.contentDocument!;
  const results = [`shown: html class "${shown.documentElement.className}", ${shown.doctype === null ? "no doctype" : "doctype"}, ${shown.images.length} image`];
  for (const [name, body] of Object.entries(mxssPayloads(prototype))) {
    for (const via of query.has("host") ? ["stored"] : ["stored", "frame"]) {
      const copyFrame = document.body.appendChild(document.createElement("iframe"));
      await renderSnapshot(copyFrame, via === "frame" ? await fromFrame(page(body)) : page(body), [], 0);
      probe(copyFrame, `${name}-${via}`);
      const live = liveReferrer(copyFrame.contentDocument!);
      if (live > 0) results.push(`${name} ${via}: ${live} live referrer meta`);
    }
  }
  return results.join("; ");
}

run().then(
  (result) => {
    // After the copy: a request from the page itself.
    new Image().src = `${prototype}/after.png`;
    (window as { checkResult?: string }).checkResult = result;
  },
  (error) => ((window as { checkResult?: string }).checkResult = `error: ${String(error)}`),
);
