// Acceptance T8.2: the documents say where sign-in and keys are entered once
// tier 2 is built: sign-in in `signin.html`, framed in Critiqs's card, and API
// keys and tracker tokens only in the extension's own window. Part of the
// default `bun test`; `bun run check:tier2` reports it as T8.2.
import { expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
/** Sentences of a document, roughly, with Markdown's emphasis and code marks dropped and quotes made straight. */
const sentences = (text: string) =>
  text
    .replace(/[*_`]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/);
/** The text under a heading, up to the next heading of the same or a higher level. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^#+\\s+${heading}\\s*$`).test(line));
  if (start === -1) return "";
  const level = /^#+/.exec(lines[start]!)![0].length;
  const end = lines.findIndex((line, index) => index > start && /^#+\s/.test(line) && /^#+/.exec(line)![0].length <= level);
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}
/** A sentence that says keys and tokens are entered in the extension's own window. */
const keysInWindow = (sentence: string) => /\bkeys?\b/i.test(sentence) && /\btokens?\b/i.test(sentence) && /window/i.test(sentence) && /(extension|Critiqs)/i.test(sentence);

test("T8.2 the store listing names signin.html and says keys and tokens are entered in the extension's window", async () => {
  const listing = await read("../store/listing.md");
  const said = sentences(listing);
  expect({ namesSignIn: listing.includes("signin.html"), keysInWindow: said.some(keysInWindow) }).toEqual({ namesSignIn: true, keysInWindow: true });
});

test("T8.2 the extension README says the same under How it works", async () => {
  const how = section(await read("../README.md"), "How it works");
  expect(how === "" ? "no How it works section" : "found").toBe("found");
  expect({ namesSignIn: how.includes("signin.html"), keysInWindow: sentences(how).some(keysInWindow) }).toEqual({ namesSignIn: true, keysInWindow: true });
});

/**
 * The privacy page is the owner's legal text: it changes only with his approval. He approved the sentence it carries
 * now; the design proposes a new one (design §8) for him to approve. Either holds; nothing else does.
 */
const PRIVACY_SENTENCES = {
  approved: "Critiqs runs inside the page you're reviewing, so that page's own code can see what you type into Critiqs there, and may be able to read the comments, names and email addresses Critiqs shows on that page. It can't read your sign-in.",
  proposed: "It can't see your sign-in: you sign in in a part of Critiqs the page can't read, and you enter API keys and tokens only in Critiqs's own window.",
};

test("T8.2 the privacy page carries the owner's approved sentence about sign-in, or the proposed one once he approves it", async () => {
  const privacy = sentences(await read("../../../site-src/content/pages/privacy.md")).join(" ");
  expect(Object.entries(PRIVACY_SENTENCES).filter(([, sentence]) => privacy.includes(sentence)).map(([name]) => name).length).toBe(1);
});

test("T8.2 no document says sign-in or key entry happens in the page's own document", async () => {
  const found: string[] = [];
  for (const path of ["../README.md", "../MANUAL_TEST.md", "../store/listing.md", "../../../site-src/content/pages/privacy.md"]) {
    for (const sentence of sentences(await read(path))) {
      const aboutEntry = /(email and code you sign in with|sign-in card \(email|any key you paste|paste (an? |your )?(api )?key|type (your|the) (key|token|code))/i.test(sentence);
      const onPage = /(on the page|into Critiqs there|page can see what you type|the page you review)/i.test(sentence);
      const denied = /(can't|cannot|never|not|only in|window|frame|signin\.html)/i.test(sentence);
      if (aboutEntry && onPage && !denied) found.push(`${path.replace(/^(\.\.\/)+/, "")}: ${sentence.slice(0, 160)}`);
    }
  }
  expect(found).toEqual([]);
});

// T9.12 (tier-2 addendum): the README says only what holds about a sign-in that ends while a page is open, naming
// the three cases separately, and what the page says when it can't reach the service.
test("T9.12 the README names the three ways a sign-in ends and when each shows, and what the page says when it can't reach the service", async () => {
  const readme = (await read("../README.md")).replace(/[*_`]/g, "").replace(/\s+/g, " ");
  const said = sentences(readme);
  const has = (...parts: RegExp[]) => said.some((sentence) => parts.every((part) => part.test(sentence)));
  expect({
    ownEnd: has(/its own end/i, /within (a few )?seconds/i),
    thisBrowser: has(/on this browser/i, /at once/i),
    elsewhere: has(/elsewhere/i, /next renews its token/i, /15 minutes/i),
    unreachable: readme.includes("Critiqs can't reach its service. Trying again.") && has(/never asks? (you )?to sign in|keeps the sign-in/i),
    // The round-2 sentence that promised a few seconds for every way a sign-in ends is gone.
    overPromise: /because Critiqs ended it or because it reached its end/i.test(readme),
  }).toEqual({ ownEnd: true, thisBrowser: true, elsewhere: true, unreachable: true, overPromise: false });
});

// T9.17 (tier-2 addendum): what the README says about a page that can't reach its service holds for a fault at the
// renewal, a fault at the settings, and a fault while the tab still holds a good token (no words until the page next
// needs the worker; a comment shows Saving… and saves once the service is back).
test("T9.17 the README says what happens when Critiqs can't reach its service, for every kind of fault, and only what holds", async () => {
  const readme = (await read("../README.md")).replace(/[*_`]/g, "").replace(/\s+/g, " ");
  const said = sentences(readme);
  const has = (...parts: RegExp[]) => said.some((sentence) => parts.every((part) => part.test(sentence)));
  expect({
    words: readme.includes("Critiqs can't reach its service. Trying again."),
    // The words come when the page next needs the worker: at its next token renewal, or when the settings are read again.
    whenShown: has(/next needs the worker|next renews its token/i, /token/i),
    // Until then the page keeps what it shows, and a comment sent meanwhile waits and saves.
    goodToken: has(/Saving…/, /saves? (once|when) the service is back/i),
    // Something in the way answering instead of the service is a fault, not a sign-out.
    inTheWay: has(/proxy|something in the way/i),
    onlyRefusal: has(/only/i, /(own|Critiqs's) answer/i, /ended|signs? (the person|you) out/i),
    rateLimitCap: has(/rate limit/i, /2 minutes/i),
    // The round-3 sentence that promised the words for every fault, whenever it happened, is gone.
    overPromise: /\(offline, the service failing or limiting requests, or its settings not loading\), the page says/i.test(readme),
  }).toEqual({ words: true, whenShown: true, goodToken: true, inTheWay: true, onlyRefusal: true, rateLimitCap: true, overPromise: false });
});
