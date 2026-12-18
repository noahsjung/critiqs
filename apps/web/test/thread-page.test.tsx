import { describe, expect, test } from "bun:test";
import { act } from "react";
import type { ThreadPageData } from "../src/backend.ts";
import { routeOf } from "../src/route.ts";
import type { QueryState } from "../src/shared.ts";
import { convexBackend } from "../src/backend.ts";
import { extensionWay, threadPlace, ThreadPage, threadPeople } from "../src/ui/ThreadPage.tsx";
import { button, click, fakeAuth, fakeBackend, fakeClipboard, refusingClipboard, render, rerender, settle, text } from "./render.tsx";

// The thread page at /t/<key> in each state its link can open in.

const KEY = "Sp5fZsEobWkBBmdtnkjpzw";
const THREAD_ID = "ps76vrs8shr6nh0wzk70t2sx0x8jx9zn";
const HOUR = 3_600_000;
const now = Date.now();
const dana = { name: "Dana Park", imageUrl: null };
const lee = { name: "Lee Ortiz", imageUrl: null };

function message(id: string, author: typeof dana, body: string, ago: number, extra: Partial<ThreadPageData["messages"][number]> = {}): ThreadPageData["messages"][number] {
  return { _id: id, body, mentions: [], createdAt: now - ago, editedAt: null, revision: "4f2c1ab", author, isMine: false, ...extra };
}

const THREAD: ThreadPageData = {
  _id: THREAD_ID,
  projectId: "n57f2az354ae4vpx2dsmtwzdfd8jx3ct",
  status: "open",
  anchor: {
    screen: "checkout",
    viewState: {},
    target: { purposeId: null, recordKey: null, clues: { tagName: "button", role: "button", label: "Place order", path: "main:1/button:1" } },
    scope: "shared",
    evidence: {
      url: "https://acme-checkout.example/checkout?step=2",
      viewport: { width: 1440, height: 900 },
      marker: { x: 900, y: 520, width: 160, height: 44 },
      capturedAt: now - 3 * HOUR,
      revision: "4f2c1ab",
      persona: null,
      userAgent: null,
    },
  },
  tags: ["bug", "checkout"],
  textTags: ["bug", "checkout"],
  capture: { status: "captured" },
  createdAt: now - 3 * HOUR,
  lastMessageAt: now - HOUR,
  messageCount: 3,
  statusChangedByName: null,
  reattachedByName: null,
  readState: null,
  project: { name: "Acme checkout", reviewUrl: "https://acme-checkout.example/" },
  prototype: { pageUrl: "https://acme-checkout.example/checkout?step=2", screen: "checkout" },
  messages: [
    message("m1", dana, "The total doesn't drop when the coupon applies. #bug", 3 * HOUR),
    message("m2", lee, "Seeing it on mobile too.", 2 * HOUR, { editedAt: now - 2 * HOUR + 60_000 }),
    message("m3", dana, "Thanks @Lee Ortiz. Same with free shipping? #checkout", HOUR, {
      mentions: [{ _id: "u_lee", label: "Lee Ortiz", name: "Lee Ortiz" }],
    }),
  ],
};
const ready = (data: ThreadPageData): QueryState<ThreadPageData> => ({ status: "ready", data });

function typeInto(field: Element | null, value: string) {
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("Not a text area.");
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the route", () => {
  test("/t#<key> and legacy /t/<key> are thread pages; anything deeper is not", () => {
    expect(routeOf("/t", "", `#${KEY}`)).toEqual({ page: "thread", key: KEY });
    expect(routeOf("/t/", "", `#${KEY}`)).toEqual({ page: "thread", key: KEY });
    expect(routeOf(`/t/${KEY}`)).toEqual({ page: "thread", key: KEY });
    expect(routeOf(`/t/${KEY}/`)).toEqual({ page: "thread", key: KEY });
    expect(routeOf(`/t/${KEY}/more`)).toEqual({ page: "start" });
    expect(routeOf("/t/")).toEqual({ page: "start" });
    expect(routeOf("/t", "", "")).toEqual({ page: "start" });
  });
});

describe("the thread page", () => {
  test("signed out: one clear way to sign in, and nothing is asked of the backend", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend, auth: fakeAuth(null) });
    expect(page.querySelector("h1")?.textContent).toBe("Sign in to see this comment");
    expect(button(page, "Sign in with email")).toBeDefined();
    expect(text(page)).not.toContain("Acme");
    expect(backend.calls).toEqual([]);
  });

  test("not available: a missing thread, a refused one, and a malformed key read exactly the same", async () => {
    const shown: string[] = [];
    for (const [state, key] of [
      [{ status: "error", code: "not-found", message: "This thread doesn't exist, or you can't open it." }, KEY],
      [{ status: "error", code: "forbidden", message: "This project is limited to members of its organization." }, KEY],
      [ready(THREAD), "not-a-key"],
    ] as const) {
      const backend = fakeBackend({ threadPageState: state as QueryState<ThreadPageData> });
      const page = await render(<ThreadPage pageKey={key} />, { backend, auth: fakeAuth("omar@elsewhere.test") });
      shown.push(page.innerHTML);
      if (key === "not-a-key") expect(backend.calls.filter((call) => call.name.includes("Thread"))).toEqual([]);
    }
    expect(new Set(shown).size).toBe(1);
    const page = document.createElement("div");
    page.innerHTML = shown[0]!;
    expect(page.querySelector("h1")?.textContent).toBe("This comment isn't available");
    expect([...page.querySelectorAll("h1, p, li, button")].map((element) => element.textContent)).toEqual([
      "This comment isn't available",
      "It doesn't exist, or this email address can't open it.",
      "If you use Critiqs with another email address, sign in with that one.",
      "Otherwise, ask whoever shared the link to add you to their team on Critiqs.",
      "Signed in as omar@elsewhere.test.",
      "Use another email",
    ]);
  });

  test("not available: Use another email signs out, so the person can sign in again", async () => {
    let signedOut = false;
    const auth = { ...fakeAuth("omar@elsewhere.test"), signOut: async () => void (signedOut = true) };
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: { status: "error", code: "not-found", message: "" } }), auth });
    await click(button(page, "Use another email"));
    expect(signedOut).toBe(true);
  });

  test("a deleted thread says so, as the backend tells only people who could open it", async () => {
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: { status: "error", code: "unavailable", message: "This thread was deleted." } }) });
    expect(page.querySelector("h1")?.textContent).toBe("This comment was deleted");
  });

  test("with a capture: the image, the discussion with names and times, mentions and tags as the panel shows them", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    expect(page.querySelector("h1")?.textContent).toBe("Comment on Acme checkout");
    expect(backend.calls.filter((call) => call.name === "loadThreadPageCapture").map((call) => call.args)).toEqual([[KEY]]);
    const image = page.querySelector(".thread-capture img");
    expect(image?.getAttribute("src")).toStartWith("blob:");
    expect(image?.getAttribute("alt")).toBe("The page when the comment was left");
    const rows = [...page.querySelectorAll(".thread-messages .message")];
    expect(rows.map((row) => [row.querySelector(".author")?.textContent, row.querySelector("time")?.textContent])).toEqual([
      ["Dana Park", "3h"],
      ["Lee Ortiz", "2h"],
      ["Dana Park", "1h"],
    ]);
    expect(rows[1]!.querySelector(".edited")?.textContent).toBe("(edited)");
    expect(rows[2]!.querySelector(".mention")?.textContent).toBe("@Lee Ortiz");
    expect([...page.querySelectorAll(".thread-messages .hashtag")].map((tag) => tag.textContent)).toEqual(["#bug", "#checkout"]);
    expect([...page.querySelectorAll(".thread-tags .tag-chip")].map((tag) => tag.textContent)).toEqual(["#bug", "#checkout"]);
    expect(page.querySelector(".resolved")).toBeNull();
  });

  const OPEN = "Open on acme-checkout.example";
  const openLink = (page: Element) => [...page.querySelectorAll("a")].find((anchor) => anchor.textContent === OPEN);

  test("Open on <host> opens the page the comment was left on, in a new tab that isn't told where it came from", async () => {
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD) }) });
    const link = openLink(page);
    expect(link?.getAttribute("href")).toBe(`https://acme-checkout.example/checkout?step=2&critiqs=${THREAD_ID}`);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(text(page)).toContain("Opens acme-checkout.example/checkout?step=2");
    // Left on another of the project's sites, it opens there, not at the review address; plain http too.
    for (const pageUrl of ["https://qa.acme-checkout.example/cart?x=1", "http://staging.acme-checkout.example/cart?x=1"]) {
      const host = new URL(pageUrl).host;
      const other = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready({ ...THREAD, prototype: { pageUrl, screen: "cart" } }) }) });
      expect([...other.querySelectorAll("a.btn")].map((anchor) => [anchor.textContent, anchor.getAttribute("href")])[0]).toEqual([`Open on ${host}`, `${pageUrl}&critiqs=${THREAD_ID}`]);
    }
  });

  /** Clicks `link`; true when the page let the browser follow it, which it never does here. */
  async function follows(link: Element | undefined): Promise<boolean> {
    let followed = false;
    const after = (event: Event) => {
      followed = !event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", after);
    await act(async () => void link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    document.removeEventListener("click", after);
    return followed;
  }

  test("where Critiqs isn't known to be installed, Open on <host> asks first; installed there, it opens at once", async () => {
    const notInstalled = { ...THREAD, prototype: { ...THREAD.prototype, installed: false } };
    // Not installed on the thread's site: the dialog, with Install on the site for the project's owners only.
    for (const isOwner of [true, false]) {
      const project = { _id: THREAD.projectId, name: "Acme checkout", tags: [], createdAt: 0, reviewUrl: "https://acme-checkout.example/", isOwner };
      const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(notInstalled), project }) });
      expect(await follows(openLink(page))).toBe(false);
      const dialog = page.querySelector("[role='dialog']")!;
      expect(dialog.querySelector("h3")?.textContent).toBe("Comment on acme-checkout.example");
      expect([...dialog.querySelectorAll("a")].map((action) => action.textContent)).toEqual([...(isOwner ? ["Install on the site"] : []), "Get the extension", "Open site anyway"]);
    }
    // Installed on the thread's own site, as the backend says with the page: opens at once, for anyone who may open the page.
    const installed = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready({ ...THREAD, prototype: { ...THREAD.prototype, installed: true } }) }) });
    expect(await follows(openLink(installed))).toBe(true);
    expect(installed.querySelector("[role='dialog']")).toBeNull();
    // The project loading Critiqs somewhere (another site's install) says nothing about this one.
    const elsewhere = { ...notInstalled, project: { ...THREAD.project, connectedAt: now - HOUR } };
    const recent = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(elsewhere), sites: true, projectSites: { [THREAD.projectId]: [{ origin: "https://acme-checkout.example", name: null, primary: true, linked: false, installed: true }] } }) });
    expect(await follows(openLink(recent))).toBe(false);
  });

  test("left on a local address: no Open on <host>, whatever the review address, and it says where the comment was left", async () => {
    for (const reviewUrl of ["https://acme-checkout.example/", null]) {
      const thread = { ...THREAD, project: { name: "Acme admin", reviewUrl }, prototype: { pageUrl: "http://localhost:5173/checkout?step=2", screen: "checkout" } };
      const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(thread) }) });
      expect([...page.querySelectorAll("a")].some((anchor) => anchor.textContent?.startsWith("Open on"))).toBe(false);
      expect(text(page)).toContain("Left on a local address, localhost:5173/checkout?step=2.");
    }
  });

  test("without a review address, a comment left on a public address still opens there", async () => {
    const thread = { ...THREAD, project: { name: "Acme", reviewUrl: null } };
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(thread) }) });
    expect(openLink(page)?.getAttribute("href")).toBe(`https://acme-checkout.example/checkout?step=2&critiqs=${THREAD_ID}`);
  });

  test("a comment on a live site never asks for or offers a review link; a shared build's opens it, alone", async () => {
    const REVIEW = "https://critiqs.example/r/e3wpz767dgupur6kns2ox725mg#/checkout";
    const asked: string[] = [];
    const useThreadReviewLink = (key: string) => {
      asked.push(key);
      return { status: "ready", data: REVIEW } as const;
    };
    const live = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD), useThreadReviewLink }) });
    expect([...live.querySelectorAll("a.btn")].map((anchor) => anchor.textContent)).toEqual([OPEN]);
    expect(asked).toEqual([]);
    const build = { ...THREAD, project: { name: "Acme build", reviewUrl: null }, prototype: { pageUrl: "https://bkkkkkkkkkkkkkkkkkkkk.build.invalid/pricing", screen: "/pricing" } };
    const alone = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(build), useThreadReviewLink }) });
    expect([...alone.querySelectorAll("a")].find((anchor) => anchor.textContent === "Open in prototype")?.getAttribute("href")).toBe(REVIEW);
    expect(text(alone)).toContain("Opens the shared build in its review link, with nothing installed.");
    expect(asked).toContain(KEY);
    // Once the build stops being shared, the page says so rather than naming its .build.invalid address.
    const gone = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(build) }) });
    expect(text(gone)).toContain("The comment was left on a shared build, which only its review link opens.");
    expect(text(gone)).not.toContain("build.invalid");
    // However its host is spelled (case, the root's trailing dot), it is the same host to the one canonical-host rule.
    const spelled = { ...build, prototype: { pageUrl: "https://BKKKKKKKKKKKKKKKKKKKK.Build.Invalid./pricing", screen: "/pricing" } };
    const same = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(spelled) }) });
    expect(text(same)).toContain("The comment was left on a shared build, which only its review link opens.");
  });

  test("a comment on a shared build in a project that also has a live address opens the build, never the live site", async () => {
    const BUILD_REVIEW = "https://critiqs.example/r/bbbbbbbbbbbbbbbbbbbbbbbbbb#/pricing";
    const onBuild = { ...THREAD, prototype: { pageUrl: "https://bkkkkkkkkkkkkkkkkkkkk.build.invalid/pricing", screen: "/pricing" } };
    const shared = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(onBuild), useThreadReviewLink: () => ({ status: "ready", data: BUILD_REVIEW }) }) });
    const opens = [...shared.querySelectorAll("a.btn")].map((anchor) => [anchor.textContent, anchor.getAttribute("href")]);
    expect(opens).toEqual([["Open in prototype", BUILD_REVIEW]]);
    expect(text(shared)).toContain("Opens the shared build in its review link, with nothing installed.");
    // Someone the build's link isn't for, or a build no longer shared: nothing opens, and the page says why, not the live address.
    const closed = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(onBuild) }) });
    expect([...closed.querySelectorAll("a")].some((anchor) => anchor.textContent === "Open in prototype")).toBe(false);
    expect(text(closed)).toContain("The comment was left on a shared build, which only its review link opens.");
    expect(text(closed)).not.toContain("Opens ");
  });

  test("Open on <host> goes only to a public web address, the one the comment was left on", () => {
    expect(threadPlace("https://acme.example/a?b=1#c", "t1")).toEqual({ kind: "live", href: "https://acme.example/a?b=1&critiqs=t1#c" });
    expect(threadPlace("http://localhost:5173/a", "t1")).toEqual({ kind: "local" });
    expect(threadPlace("http://192.168.1.4:3000/", "t1")).toEqual({ kind: "local" });
    expect(threadPlace("https://bkkkkkkkkkkkkkkkkkkkk.build.invalid/pricing", "t1")).toEqual({ kind: "build" });
    expect(threadPlace("javascript:alert(1)", "t1")).toEqual({ kind: "unknown" });
    expect(threadPlace("not a url", "t1")).toEqual({ kind: "unknown" });
  });

  test("without a capture: says no image was saved and never asks for one", async () => {
    const backend = fakeBackend({ threadPageState: ready({ ...THREAD, capture: { status: "failed", failureReason: "The page blocked the capture." } }) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    expect(page.querySelector(".thread-capture")).toBeNull();
    expect(text(page)).toContain("No image was saved with this comment.");
    expect(backend.calls.some((call) => call.name === "loadThreadPageCapture")).toBe(false);
  });

  test("an image the backend won't return reads as no image", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD), loadThreadPageCapture: async () => null });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    expect(page.querySelector(".thread-capture img")).toBeNull();
    expect(text(page.querySelector(".thread-capture")!)).toBe("No image was saved with this comment.");
  });

  test("resolved: the heading and a line say who resolved it and when, and replies stay open", async () => {
    const at = now - HOUR;
    const thread: ThreadPageData = { ...THREAD, status: "resolved", statusChangedByName: "Dana Park", statusChangedAt: at };
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(thread) }) });
    expect(page.querySelector("h1")?.textContent).toBe("Resolved comment on Acme checkout");
    expect(page.querySelector(".resolved")?.textContent).toBe(`Resolved by Dana Park, ${new Date(at).toLocaleString()}.`);
    expect(page.querySelector("textarea")).not.toBeNull();
  });

  test("tickets: each linked ticket shows its tracker, key, and status, opening the ticket; a last-known status says so; none shows no list", async () => {
    const ticket = (changes: Record<string, unknown>) =>
      ({
        _id: "l1", threadId: THREAD._id, tracker: "linear", externalId: "i1", key: "ENG-12", url: "https://linear.app/acme/issue/ENG-12", title: "Department is wrong",
        status: { label: "In Progress", category: "started" }, statusCheckedAt: 1, statusStale: false, createdFromCritiqs: true, linkedByName: "Dana", linkedAt: 1, canUnlink: false, canAddLinkBack: false,
        ...changes,
      }) as NonNullable<ThreadPageData["tickets"]>[number];
    const tickets = [
      ticket({}),
      ticket({ _id: "l2", tracker: "github", key: "acme/web#9", url: "https://github.com/acme/web/issues/9", status: { label: "Closed", category: "done" }, statusStale: true }),
      ticket({ _id: "l3", tracker: "jira", key: "WEB-3", url: "javascript:alert(1)", status: null }),
    ];
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready({ ...THREAD, tickets }) }) });
    const list = page.querySelector('[aria-label="Linked tickets"]')!;
    expect([...list.querySelectorAll(".ticket-chip")].map((chip) => text(chip))).toEqual(["LinearENG-12In Progress", "GitHub Issuesacme/web#9Closed · last known", "JiraWEB-3"]);
    expect([...list.querySelectorAll("a")].map((link) => [link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")])).toEqual([
      ["https://linear.app/acme/issue/ENG-12", "_blank", "noopener noreferrer"],
      ["https://github.com/acme/web/issues/9", "_blank", "noopener noreferrer"],
    ]);
    expect(list.querySelector("li")!.getAttribute("title")).toBe("Department is wrong");
    // Between the tags and the discussion.
    expect(list.compareDocumentPosition(page.querySelector(".discussion")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const none = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready({ ...THREAD, tickets: [] }) }) });
    expect(none.querySelector('[aria-label="Linked tickets"]')).toBeNull();
  });

  test("Copy link copies the page's own address", async () => {
    const clipboard = fakeClipboard();
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`https://critiqs.app/t?from=email#${KEY}`);
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD) }) });
    await click(button(page, "Copy link"));
    expect(clipboard.text).toBe(`https://critiqs.app/t#${KEY}`);
    expect(text(page)).toContain("Link copied");
  });

  test("a reply is sent from the page, the box empties, and the reply shows when the live page brings it", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    const reply = button(page, "Reply")!;
    expect(reply.disabled).toBe(true);
    await typeInto(page.querySelector("textarea"), "Same with free shipping. #checkout");
    await click(button(page, "Reply"));
    expect(backend.calls.filter((call) => call.name === "replyOnThreadPage").map((call) => call.args)).toEqual([[THREAD_ID, "Same with free shipping. #checkout", []]]);
    expect(page.querySelector("textarea")?.value).toBe("");
    const live = { ...THREAD, messages: [...THREAD.messages, message("m4", lee, "Same with free shipping. #checkout", 0)] };
    await rerender(<ThreadPage pageKey={KEY} />, { backend: { ...backend, useThreadPage: () => ready(live) } });
    expect(page.querySelectorAll(".thread-messages .message").length).toBe(4);
    const added = page.querySelectorAll(".thread-messages .message")[3]!;
    expect([added.querySelector(".author")?.textContent, added.querySelector("time")?.textContent, added.querySelector(".body")?.textContent]).toEqual([
      "Lee Ortiz",
      "now",
      "Same with free shipping. #checkout",
    ]);
  });

  test("Ctrl or Cmd with Enter sends, as in the thread window", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    const field = page.querySelector("textarea")!;
    await typeInto(field, "Looks fixed.");
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })));
    expect(backend.calls.filter((call) => call.name === "replyOnThreadPage").map((call) => call.args)).toEqual([[THREAD_ID, "Looks fixed.", []]]);
  });

  test("a refused reply says so in words and keeps the text", async () => {
    const backend = fakeBackend({
      threadPageState: ready(THREAD),
      replyOnThreadPage: async () => Promise.reject(Object.assign(new Error("refused"), { data: { code: "not-found", message: "This thread doesn't exist, or you can't open it." } })),
    });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await typeInto(page.querySelector("textarea"), "One more thing");
    await click(button(page, "Reply"));
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Your reply wasn't sent. This email address can't reply to this comment.");
    expect(page.querySelector("textarea")?.value).toBe("One more thing");
    expect(button(page, "Reply")?.disabled).toBe(false);
  });

  test("a reply the backend turns down for another reason shows its reason", async () => {
    const backend = fakeBackend({
      threadPageState: ready(THREAD),
      replyOnThreadPage: async () => Promise.reject(Object.assign(new Error("limit"), { data: { code: "invalid", message: "This thread has reached its reply limit; start a new thread." } })),
    });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await typeInto(page.querySelector("textarea"), "Again");
    await click(button(page, "Reply"));
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("This thread has reached its reply limit; start a new thread.");
  });

  test("signing in accepts the person's pending invitations before the page asks for the thread", async () => {
    let finish!: () => void;
    const backend = fakeBackend({ threadPageState: ready(THREAD), syncReviewer: () => new Promise<void>((resolve) => (finish = resolve)) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    expect(backend.calls.map((call) => call.name)).toEqual(["syncReviewer"]);
    expect(text(page)).toBe("Loading…");
    await act(async () => finish());
    expect(backend.calls.filter((call) => call.name === "useThreadPage").length).toBeGreaterThan(0);
    expect(page.querySelector("h1")?.textContent).toBe("Comment on Acme checkout");
    expect(backend.calls.filter((call) => call.name === "syncReviewer").length).toBe(1);
  });

  test("if accepting invitations fails, the page still opens with the access the person has", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD), syncReviewer: async () => Promise.reject(new Error("offline")) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    expect(page.querySelector("h1")?.textContent).toBe("Comment on Acme checkout");
  });

  test("text typed while a reply is sending stays in the box", async () => {
    let finish!: () => void;
    const backend = fakeBackend({ threadPageState: ready(THREAD), replyOnThreadPage: () => new Promise<void>((resolve) => (finish = resolve)) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await typeInto(page.querySelector("textarea"), "First");
    await click(button(page, "Reply"));
    await typeInto(page.querySelector("textarea"), "First, and a second thought");
    await act(async () => finish());
    expect(page.querySelector("textarea")?.value).toBe("First, and a second thought");
  });

  test("a saved page address that can't be read still shows the discussion, and says it can't be opened", async () => {
    const thread = { ...THREAD, prototype: { pageUrl: "http://[", screen: "checkout" } };
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(thread) }) });
    expect(page.querySelectorAll(".thread-messages .message").length).toBe(3);
    expect([...page.querySelectorAll("a")].some((anchor) => anchor.textContent?.startsWith("Open on"))).toBe(false);
    expect(text(page)).toContain("The comment was left on http://[, an address that can't be opened from here.");
  });

  test("the browser tab's title never names the project", async () => {
    await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD) }) });
    expect(document.title).toBe("Comment · Critiqs");
  });

  test("when the browser won't copy, Copy link shows the link to select", async () => {
    refusingClipboard();
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`https://critiqs.app/t#${KEY}`);
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD) }) });
    await click(button(page, "Copy link"));
    expect(page.querySelector<HTMLTextAreaElement>(".copy-fallback textarea")?.value).toBe(`https://critiqs.app/t#${KEY}`);
  });

  test("Resolve resolves an open comment and Reopen reopens a resolved one, as in the panel; a refusal says so", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await click(button(page, "Resolve"));
    expect(backend.calls.filter((call) => call.name === "setThreadStatus").map((call) => call.args)).toEqual([[THREAD_ID, "resolved"]]);
    const resolved = fakeBackend({ threadPageState: ready({ ...THREAD, status: "resolved", statusChangedByName: "Dana Park", statusChangedAt: now }) });
    const again = await render(<ThreadPage pageKey={KEY} />, { backend: resolved });
    expect(button(again, "Resolve")).toBeUndefined();
    await click(button(again, "Reopen"));
    expect(resolved.calls.filter((call) => call.name === "setThreadStatus").map((call) => call.args)).toEqual([[THREAD_ID, "open"]]);
    const refusing = fakeBackend({ threadPageState: ready(THREAD), setThreadStatus: async () => Promise.reject(new Error("offline")) });
    const refused = await render(<ThreadPage pageKey={KEY} />, { backend: refusing });
    await click(button(refused, "Resolve"));
    await settle();
    expect(refused.querySelector(".thread-status-error")?.textContent).toBe("The comment's status couldn't be changed. Try again.");
    expect(button(refused, "Resolve")).toBeDefined();
  });

  test("a mockup thread links to its mockup's page, for the project's team only", async () => {
    const mockupThread: ThreadPageData = { ...THREAD, mockup: { mockupId: "m1", snapshotId: null, node: null } };
    const team = await render(<ThreadPage pageKey={KEY} />, {
      backend: fakeBackend({ threadPageState: ready(mockupThread), sites: true, projectSites: { [THREAD.projectId]: [] } }),
    });
    expect([...team.querySelectorAll<HTMLAnchorElement>(".thread-actions a")].find((link) => link.textContent === "Open its mockup")?.getAttribute("href")).toBe(`/projects/${THREAD.projectId}/mockups/m1`);
    const outsider = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(mockupThread), sites: true }) });
    expect(text(outsider)).not.toContain("Open its mockup");
    const plain = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD), sites: true, projectSites: { [THREAD.projectId]: [] } }) });
    expect(text(plain)).not.toContain("Open its mockup");
  });

  test("a thread resolved while someone types leaves them in the reply box", async () => {
    const backend = fakeBackend({ threadPageState: ready(THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    const field = page.querySelector("textarea")!;
    await typeInto(field, "Half a thought");
    await act(async () => field.focus());
    const resolved: ThreadPageData = { ...THREAD, status: "resolved", statusChangedByName: "Dana Park", statusChangedAt: now };
    await rerender(<ThreadPage pageKey={KEY} />, { backend: { ...backend, useThreadPage: () => ready(resolved) } });
    expect(page.querySelector("h1")?.textContent).toBe("Resolved comment on Acme checkout");
    expect(document.activeElement).toBe(page.querySelector("textarea"));
    expect(page.querySelector("textarea")?.value).toBe("Half a thought");
  });

  test("an image that fails to download says so and can be tried again", async () => {
    let attempts = 0;
    const backend = fakeBackend({
      threadPageState: ready(THREAD),
      loadThreadPageCapture: async () => {
        attempts++;
        if (attempts === 1) throw new Error("offline");
        return new Blob([new Uint8Array([137])], { type: "image/png" });
      },
    });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    expect(text(page.querySelector(".thread-capture")!)).toBe("Couldn't load the image.Try again");
    await click(button(page, "Try again"));
    await settle();
    expect(page.querySelector(".thread-capture img")?.getAttribute("src")).toStartWith("blob:");
  });

  test("a failed download of a supplied screenshot shows Try again with nothing over it", async () => {
    const thread: ThreadPageData = { ...THREAD, capture: { status: "supplied", failureReason: "Blocked" } };
    const backend = fakeBackend({ threadPageState: ready(thread), loadThreadPageCapture: async () => Promise.reject(new Error("offline")) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    const figure = page.querySelector<HTMLElement>(".thread-capture")!;
    expect(button(figure, "Try again")).toBeDefined();
    expect(figure.querySelector("figcaption")).toBeNull();
    expect(figure.style.aspectRatio).toBe("");
  });

  test("Try again keeps keyboard focus while it retries, and after another failure", async () => {
    const answers: { reject: (error: Error) => void }[] = [];
    const backend = fakeBackend({ threadPageState: ready(THREAD), loadThreadPageCapture: () => new Promise<Blob | null>((_, reject) => answers.push({ reject })) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await act(async () => answers[0]!.reject(new Error("offline")));
    const retry = button(page, "Try again")!;
    await act(async () => retry.focus());
    await click(retry);
    expect(answers.length).toBe(2);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await click(retry);
    expect(answers.length).toBe(2);
    await act(async () => answers[1]!.reject(new Error("offline")));
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("false");
  });
});

describe("loading a thread page's image from Convex", () => {
  const load = async (getToken: () => Promise<string | null>, answer: () => Promise<Response>) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => answer()) as unknown as typeof fetch;
    try {
      return await convexBackend({} as never, null, { siteUrl: "https://site.example", getToken }, { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null }).loadThreadPageCapture(KEY);
    } finally {
      globalThis.fetch = original;
    }
  };
  const token = async () => "token";

  test("the page key goes in a request header, never in the image's address, which servers and their logs record", async () => {
    const original = globalThis.fetch;
    const asked: { url: string; headers: Headers }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push({ url: String(url), headers: new Headers(init?.headers) });
      return new Response(new Uint8Array([137]), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      await convexBackend({} as never, null, { siteUrl: "https://site.example", getToken: token }, { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null }).loadThreadPageCapture(KEY);
    } finally {
      globalThis.fetch = original;
    }
    expect(asked.map((each) => each.url)).toEqual(["https://site.example/capture"]);
    expect(asked[0]!.headers.get("X-Critiqs-Thread-Page")).toBe(KEY);
    expect(asked[0]!.headers.get("Authorization")).toBe("Bearer token");
  });

  test("none to give (404) is no image; other failures, and a sign-in that can't refresh, can be tried again", async () => {
    expect(await load(token, async () => new Response("", { status: 404 }))).toBeNull();
    expect(await load(token, async () => new Response(new Uint8Array([137]), { status: 200 }))).toBeInstanceOf(Blob);
    await expect(load(token, async () => new Response("", { status: 503 }))).rejects.toThrow();
    await expect(load(token, async () => Promise.reject(new TypeError("offline")))).rejects.toThrow();
    await expect(load(async () => null, async () => new Response(new Uint8Array([137]), { status: 200 }))).rejects.toThrow();
  });
});

test("the website sends only its origin as the referrer, so a page key never leaves in one, even to its own address", async () => {
  // A host can keep /t/<key> out of its logs (docs/technical-direction.md, "Thread page links"), but the page's own
  // requests, such as its scripts, would still name the page in their Referer under the browser's default policy.
  const html = await Bun.file(new URL("../index.html", import.meta.url)).text();
  expect(html).toContain('<meta name="referrer" content="strict-origin" />');
});

describe("Open on <host> and the extension", () => {
  test("only a thread left with the extension offers it, saying whether the project is installed; never on an older backend", () => {
    expect(extensionWay(null, "extension")).toBe("not-installed");
    expect(extensionWay(2_000, "extension")).toBe("made-with-extension");
    expect(extensionWay(null, "install")).toBeNull();
    expect(extensionWay(2_000, "install")).toBeNull();
    // From before threads recorded it: every thread was left with an install.
    expect(extensionWay(null, undefined)).toBeNull();
    expect(extensionWay(2_000, undefined)).toBeNull();
    expect(extensionWay(undefined, "extension")).toBeNull();
  });

  // Each check reads text, never an element: a failing match on a rendered element prints its whole React tree.
  const cardOf = async (project: Partial<ThreadPageData["project"]>, madeWith?: "install" | "extension") => {
    const prototype = { ...THREAD.prototype, ...(madeWith === undefined ? {} : { madeWith }) };
    const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready({ ...THREAD, project: { ...THREAD.project, ...project }, prototype }) }) });
    await settle();
    return page;
  };
  const heading = (page: Element) => page.querySelector(".extension-way strong")?.textContent ?? null;

  test("left with the extension on a project not installed: Open on <host>, and how to see the comment there with the extension", async () => {
    const page = await cardOf({ connectedAt: null }, "extension");
    const way = page.querySelector(".extension-way");
    expect(way?.textContent).toBe("Not installed on the prototype yetOpen the prototype in Chrome and click Critiqs in the toolbar to see this comment there. Get the extension");
    expect(way?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/noahsjung/critiqs/tree/main/packages/extension#build-and-load-it-unpacked");
    // The installed link stays: it opens the page the comment was left on.
    expect(page.querySelector("a.btn")?.textContent).toBe("Open on acme-checkout.example");
  });

  test("left with the extension on a project installed since: both ways", async () => {
    expect(heading(await cardOf({ connectedAt: now - 10 * HOUR }, "extension"))).toBe("Left with the Critiqs extension");
    expect(heading(await cardOf({ connectedAt: now + HOUR }, "extension"))).toBe("Left with the Critiqs extension");
  });

  test("left with an install, or from before threads recorded it: only the installed link, whenever the project last loaded", async () => {
    // A project installed before Connected shipped first reports after every older thread, or not yet.
    for (const madeWith of [undefined, "install"] as const) {
      for (const connectedAt of [null, now - 10 * HOUR, now]) {
        const page = await cardOf({ connectedAt }, madeWith);
        expect([madeWith, connectedAt, heading(page), page.querySelector("a.btn")?.textContent ?? null]).toEqual([madeWith, connectedAt, null, "Open on acme-checkout.example"]);
      }
    }
  });
});

describe("@ suggestions on the thread page", () => {
  const PEOPLE_THREAD: ThreadPageData = {
    ...THREAD,
    messages: [
      message("m1", dana, "The total doesn't drop. #bug", 3 * HOUR, { authorId: "u_dana", isMine: true }),
      message("m2", lee, "Seeing it on mobile too.", 2 * HOUR, { authorId: "u_lee" }),
      message("m3", dana, "@Kim Ray can you check?", HOUR, { authorId: "u_dana", isMine: true, mentions: [{ _id: "u_kim", label: "Kim Ray", name: "Kim Ray" }] }),
    ],
  };

  test("the people in the thread: who wrote and who was mentioned, once each, never the signed-in person", () => {
    expect(threadPeople(PEOPLE_THREAD.messages).map((person) => [person._id, person.name])).toEqual([
      ["u_lee", "Lee Ortiz"],
      ["u_kim", "Kim Ray"],
    ]);
  });

  test("two people outside the team in one thread are each offered the other", () => {
    const mo = { name: "Mo Diaz", imageUrl: null };
    const asSeenBy = (me: string) => [
      message("m1", lee, "Lee's thread", 3 * HOUR, { authorId: "u_lee", isMine: me === "u_lee" }),
      message("m2", mo, "Mo here", 2 * HOUR, { authorId: "u_mo", isMine: me === "u_mo" }),
    ];
    expect(threadPeople(asSeenBy("u_lee")).map((person) => person.name)).toEqual(["Mo Diaz"]);
    expect(threadPeople(asSeenBy("u_mo")).map((person) => person.name)).toEqual(["Lee Ortiz"]);
  });

  test("typing @ suggests only people in the thread; choosing one mentions them in the reply", async () => {
    const backend = fakeBackend({ threadPageState: ready(PEOPLE_THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    const box = page.querySelector("textarea")!;
    await typeInto(box, "Thanks @");
    expect([...page.querySelectorAll("[role='option']")].map((option) => option.textContent)).toEqual(["LOLee Ortiz", "KRKim Ray"]);
    expect(box.getAttribute("aria-expanded")).toBe("true");
    await typeInto(box, "Thanks @le");
    expect([...page.querySelectorAll("[role='option']")].map((option) => option.textContent)).toEqual(["LOLee Ortiz"]);
    await act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(box.value).toBe("Thanks @Lee Ortiz ");
    expect(page.querySelector("[role='listbox']")).toBeNull();
    await typeInto(box, "Thanks @Lee Ortiz, fixed now.");
    await click(button(page, "Reply"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "replyOnThreadPage").map((call) => call.args)).toEqual([
      [THREAD_ID, "Thanks @Lee Ortiz, fixed now.", [{ userId: "u_lee", label: "Lee Ortiz" }]],
    ]);
  });

  test("no one matches, or Escape: no list; a mention whose text was deleted isn't sent", async () => {
    const backend = fakeBackend({ threadPageState: ready(PEOPLE_THREAD) });
    const page = await render(<ThreadPage pageKey={KEY} />, { backend });
    await settle();
    const box = page.querySelector("textarea")!;
    await typeInto(box, "@zz");
    expect(page.querySelector("[role='listbox']")).toBeNull();
    await typeInto(box, "@k");
    await act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(page.querySelector("[role='listbox']")).toBeNull();
    // A new @ elsewhere suggests again; the arrow keys move through the list.
    await typeInto(box, "ok @");
    await act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    expect(box.value).toBe("ok @Kim Ray ");
    await typeInto(box, "Never mind.");
    await click(button(page, "Reply"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "replyOnThreadPage").map((call) => call.args)).toEqual([[THREAD_ID, "Never mind.", []]]);
  });
});

describe("shared review attribution on thread pages", () => {
  test("shows a subtle Reviewed with Critiqs footer link when signed out and when viewing a thread", async () => {
    for (const auth of [fakeAuth(null), fakeAuth()]) {
      const page = await render(<ThreadPage pageKey={KEY} />, { backend: fakeBackend({ threadPageState: ready(THREAD) }), auth });
      await settle();
      const link = page.querySelector<HTMLAnchorElement>("footer.page-attribution a.review-attribution")!;
      expect(link.textContent).toBe("Reviewed with Critiqs");
      expect(link.getAttribute("href")).toBe("https://critiqs.app");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("aria-label")).toBe("Reviewed with Critiqs — learn more at critiqs.app");
    }
  });
});
