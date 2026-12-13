import { afterEach, describe, expect, test } from "bun:test";
import type { PanelSignIn } from "@critiqs/core";
import { act, type ReactNode } from "react";
import type { Auth, ReviewOpen } from "../src/backend.ts";
import type { PanelOptions } from "../src/shared.ts";
import { Account } from "../src/ui/parts.tsx";
import { SitesPage } from "../src/ui/Sites.tsx";
import { type ReviewHost, ReviewHostContext, ReviewPage } from "../src/ui/ReviewPage.tsx";
import { EXTENSION_GUIDE, extensionLink } from "../src/ui/Ways.tsx";
import { headerRules, readHostConfig, rewriteFor } from "../../../site-src/host-rules.ts";
import { reviewHeadersFor, reviewPageHeaders } from "../vite.config.ts";
import { failurePage } from "../../review-proxy/src/pages.ts";
import { button, click, fakeAuth, fakeBackend, reload, render, settle, text } from "./render.tsx";

// The review page's smaller promises: what someone signed out is told, Copy
// and Share, the address bar, the narrow layout, the notice for a page that
// only partly loads, and the headers the website's host sends.

const frameWindows = new WeakMap<HTMLIFrameElement, { postMessage(): void }>();
Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
  configurable: true,
  get(this: HTMLIFrameElement) {
    if (!frameWindows.has(this)) frameWindows.set(this, { postMessage() {} });
    return frameWindows.get(this);
  },
});

const KEY = "e3wpz767dgupur6kns2ox725mg";
const FRAME = `http://v-${"abcdefghijklmnopqrstuvwxyz"}.review.localhost:5960`;
const ready = (): ReviewOpen => ({
  kind: "ready",
  entry: { origin: FRAME, path: "/products/42", leaseId: "lease-1", renewalSecret: "renewal-secret", expiresAt: Date.now() + 600_000, renewEveryMs: 300_000 },
  projectId: null,
  projectName: null,
  source: { kind: "site", origin: "https://shop.example.com" },
});

function fakeHost() {
  const mounted: { options: PanelOptions; updates: Partial<PanelOptions>[] }[] = [];
  const host: ReviewHost = {
    deployment: { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: "https://backend.convex.site", transport: "convex", signIn: null },
    session: { acceptPanelSignIn: () => undefined } as unknown as ReviewHost["session"],
    mountPanel: async () => (_container, options) => {
      const entry = { options, updates: [] as Partial<PanelOptions>[] };
      mounted.push(entry);
      return { ready: Promise.resolve(), update: (changes) => void entry.updates.push(changes), destroy: () => undefined };
    },
    signInClient: undefined as PanelSignIn | undefined,
    extensionUrl: "https://extension.example/critiqs",
    // The headers the website's host sends a review page (vite.config.ts), for these frames' domain.
    framePolicy: async () => "frame-ancestors 'none'; frame-src http://*.review.localhost:5960",
  };
  /** The review surface the panel has now: its first mount, with every update since. */
  const surface = () => {
    const last = mounted[0]!;
    return [last.options, ...last.updates].reduce<PanelOptions["review"]>((current, update) => update.review ?? current, undefined)!;
  };
  return { host, mounted, surface };
}

const page = (host: ReviewHost, node: ReactNode = <ReviewPage linkKey={KEY} />) => <ReviewHostContext.Provider value={host}>{node}</ReviewHostContext.Provider>;

async function openReview(host: ReviewHost) {
  const container = await render(page(host), { backend: fakeBackend({ openReviewLink: async () => ready() }), auth: fakeAuth(null) });
  await settle();
  await settle();
  return container;
}

const realReplace = window.history.replaceState;
const realMatchMedia = window.matchMedia;
const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  window.history.replaceState = realReplace;
  window.history.replaceState(null, "", "/");
  window.matchMedia = realMatchMedia;
  if (realClipboard !== undefined) Object.defineProperty(navigator, "clipboard", realClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
  localStorage.clear();
});

/** A clipboard that records what is written. */
function recordingClipboard(): string[] {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => void written.push(value) } });
  return written;
}

describe("signed out", () => {
  test("a link that won't open signed out asks to sign in without claiming who it is for", async () => {
    const { host } = fakeHost();
    const container = await render(page(host), { backend: fakeBackend({ openReviewLink: async () => ({ kind: "sign-in" }) }), auth: fakeAuth(null) });
    await settle();
    expect(text(container)).not.toContain("is for the project's organization");
    expect(text(container)).toContain("Sign in to open this review link");
  });
});

describe("the Sites page", () => {
  test("hides the project name and create form from signed-in outsiders", async () => {
    const projectAsked: (string | null)[] = [];
    const backend = fakeBackend({
      reviewLinks: { version: 1, live: true, builds: false, allowCritiqs: false },
      useReviewLinks: () => ({ status: "error", code: "forbidden", message: "Only the project's owners can manage its review links." }),
      useProject: (projectId: string | null) => {
        projectAsked.push(projectId);
        return projectId === null
          ? { status: "loading" }
          : { status: "ready", data: { _id: "p1", name: "Secret Prototype", reviewUrl: "https://shop.example.com/" } };
      },
    } as never);
    const container = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    expect(projectAsked.every((id) => id === null)).toBe(true);
    expect(text(container)).not.toContain("Secret Prototype");
    expect(text(container)).toContain("Only the project's owners can manage its review links.");
  });
});

describe("the address bar and Share", () => {
  test("a frame path starting with // never reaches the bar or Share as one", async () => {
    const { host, surface } = fakeHost();
    const written = recordingClipboard();
    const container = await openReview(host);
    await act(async () => surface().onState!({ url: `${FRAME}//evil.example/x`, viewport: { width: 1000 } } as never));
    // Shown as the proxy writes it, `/.//…`: a path on the prototype, never an address of another site.
    const shown = container.querySelector(".review-source span")!.textContent!;
    expect(shown.startsWith("//")).toBe(false);
    expect(new URL(shown, "https://shop.example.com").host).toBe("shop.example.com");
    expect(window.location.hash.startsWith("#//")).toBe(false);
    await click(button(container, "Share"));
    await settle();
    expect(written.length).toBe(1);
    expect(written[0]!.includes("#//")).toBe(false);
  });
  test("the proxy's own pages leave the bar on the last page", async () => {
    const { host, surface } = fakeHost();
    const container = await openReview(host);
    await act(async () => surface().onState!({ url: `${FRAME}/about`, viewport: { width: 1000 } } as never));
    await act(async () => surface().onState!({ url: `${FRAME}/__critiqs/leave?to=x`, viewport: { width: 1000 } } as never));
    expect(container.querySelector(".review-source")!.textContent).toContain("/about");
  });
  test("a browser refusing to change the address doesn't break the page's state updates", async () => {
    const { host, surface } = fakeHost();
    const container = await openReview(host);
    window.history.replaceState = () => {
      throw new DOMException("Too many calls", "SecurityError");
    };
    await act(async () => surface().onState!({ url: `${FRAME}/checkout`, viewport: { width: 1000 } } as never));
    expect(container.querySelector(".review-source")!.textContent).toContain("/checkout");
  });
});

describe("where the panel shows", () => {
  const narrow = () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
  };
  const wide = () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never;
  };
  const askPanel = (surface: () => NonNullable<PanelOptions["review"]>, open: boolean) => act(async () => surface().panel.onOpenChange(open));

  test("a narrow screen: the frame takes the width; the panel is a sheet, opened and closed as the panel's toolbar asks", async () => {
    narrow();
    const { host, surface } = fakeHost();
    const container = await openReview(host);
    expect(container.querySelector<HTMLElement>(".review")!.style.right).toBe("0px");
    expect(surface().panel).toMatchObject({ layout: "sheet", open: false });
    await askPanel(surface, true);
    expect(surface().panel).toMatchObject({ layout: "sheet", open: true });
    await askPanel(surface, false);
    expect(surface().panel).toMatchObject({ layout: "sheet", open: false });
  });

  test("choosing Comment puts the sheet down, so the frame can be picked from", async () => {
    narrow();
    const { host, surface } = fakeHost();
    await openReview(host);
    await act(async () => surface().onModeChange("browse"));
    await askPanel(surface, true);
    expect(surface().panel).toMatchObject({ open: true });
    await act(async () => surface().onModeChange("comment"));
    expect(surface().panel).toMatchObject({ open: false });
  });

  test("a wide screen: the panel shows beside the frame; closed from the toolbar, the frame takes its width until it opens again", async () => {
    wide();
    const { host, surface } = fakeHost();
    const container = await openReview(host);
    const layout = container.querySelector<HTMLElement>(".review")!;
    const beside = layout.style.right;
    expect(beside).not.toBe("0px");
    expect(surface().panel).toMatchObject({ layout: "side", open: true });
    await askPanel(surface, false);
    expect(surface().panel).toMatchObject({ layout: "side", open: false });
    expect(layout.style.right).toBe("0px");
    await askPanel(surface, true);
    expect(surface().panel).toMatchObject({ layout: "side", open: true });
    expect(layout.style.right).toBe(beside);
  });
});

describe("Mockup mode", () => {
  const offer = async (surface: () => NonNullable<PanelOptions["review"]>, offered: boolean) => act(async () => surface().onMockupOffered!(offered));

  test("the toolbar's Mockup puts the panel in Mockup mode, with the frame as the copy's place; leaving from the panel returns to Comment", async () => {
    const { host, mounted, surface } = fakeHost();
    const container = await openReview(host);
    const place = mounted[0]!.options.mockups;
    expect(place?.kind).toBe("frame");
    expect(place?.kind === "frame" && place.frame()).toBe(container.querySelector("iframe.review-frame"));
    await offer(surface, true);
    await act(async () => surface().onModeChange("mockup"));
    expect(surface().mode).toBe("mockup");
    // The panel's M toggles it off to Comment.
    await act(async () => surface().onModeChange("comment"));
    expect(surface().mode).toBe("comment");
  });

  test("Mockup mode no longer offered, such as after signing out, returns to Comment", async () => {
    const { host, surface } = fakeHost();
    await openReview(host);
    await offer(surface, true);
    await act(async () => surface().onModeChange("mockup"));
    await offer(surface, false);
    expect(surface().mode).toBe("comment");
  });

  test("on a narrow screen the sheet holds the mockups, and choosing Mockup puts it down", async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
    const { host, surface } = fakeHost();
    await openReview(host);
    await offer(surface, true);
    await act(async () => surface().panel.onOpenChange(true));
    expect(surface().panel).toMatchObject({ open: true });
    await act(async () => surface().onModeChange("mockup"));
    expect(surface().panel).toMatchObject({ open: false });
    await act(async () => surface().panel.onOpenChange(true));
    expect(surface().panel).toMatchObject({ open: true });
  });
});

describe("a link to another site", () => {
  const left = { tag: "critiqs:review-frame", v: 1, kind: "left", url: "https://iana.org", signIn: false };
  test("says so plainly, opens it in a new tab with no referrer, or takes the frame back to the site's last page", async () => {
    const { host, surface } = fakeHost();
    const container = await openReview(host);
    const frame = container.querySelector("iframe")!;
    await act(async () => surface().onState!({ url: `${FRAME}/checkout`, viewport: { width: 1000 } } as never));
    await act(async () => window.dispatchEvent(new MessageEvent("message", { data: left, origin: FRAME, source: frame.contentWindow })));
    const strip = [...container.querySelectorAll<HTMLElement>(".review-strip")].find((element) => text(element).includes("iana.org"))!;
    expect(text(strip)).toContain("This link goes to iana.org, a different site, so it can't open here.");
    // A quiet notice, not an error.
    expect(strip.classList.contains("problem")).toBe(false);
    expect(strip.getAttribute("role")).toBe("status");
    const open = strip.querySelector<HTMLAnchorElement>('a[href="https://iana.org"]')!;
    expect(text(open)).toBe("Open iana.org in a new tab");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")?.split(" ")).toContain("noreferrer");
    await click(button(strip, "Back to shop.example.com"));
    expect(frame.getAttribute("src")).toBe(`${FRAME}/checkout`);
    expect(text(container)).not.toContain("iana.org");
  });

  test("on a shared build, Back goes back to the prototype", async () => {
    const { host } = fakeHost();
    const container = await render(page(host), {
      backend: fakeBackend({ openReviewLink: async () => ({ ...ready(), source: { kind: "share", origin: "https://build.example.com", expiresAt: Date.now() + 86_400_000 } }) }),
      auth: fakeAuth(null),
    });
    await settle();
    await settle();
    const frame = container.querySelector("iframe")!;
    await act(async () => window.dispatchEvent(new MessageEvent("message", { data: left, origin: FRAME, source: frame.contentWindow })));
    await click(button(container, "Back to the prototype"));
    expect(frame.getAttribute("src")).toBe(`${FRAME}/products/42`);
  });
});

describe("a page that only partly loads", () => {
  test("one quiet notice, with the extension as the way to see all of it", async () => {
    const { host } = fakeHost();
    const container = await openReview(host);
    const frame = container.querySelector("iframe")!;
    const message = { tag: "critiqs:review-frame", v: 1, kind: "unsupported", feature: "load" };
    for (let index = 0; index < 3; index++) await act(async () => window.dispatchEvent(new MessageEvent("message", { data: message, origin: FRAME, source: frame.contentWindow })));
    expect(text(container)).toContain("Part of this page couldn't load through the review link");
    expect(container.querySelectorAll(".review-strip").length).toBe(1);
    expect(container.querySelector('a[href="https://extension.example/critiqs"]')).not.toBeNull();
  });
});

test("without a store listing, Get the extension goes to how to build and load it, as onboarding and thread pages say", () => {
  for (const unset of [undefined, null, "", "  "]) expect(extensionLink(unset)).toBe(EXTENSION_GUIDE);
  expect(extensionLink(" https://chromewebstore.google.com/detail/critiqs ")).toBe("https://chromewebstore.google.com/detail/critiqs");
});

describe("the website's host sends the review pages' headers", () => {
  // The app is served from the landing site's host, on its origin: site/vercel.json is the one host file.
  const host = readHostConfig();
  test("the dev server covers /r/, /review-links/ and /sites/, nothing else", () => {
    for (const path of [`/r/${KEY}`, "/review-links/p1", "/sites/p1"]) expect(reviewHeadersFor(path, undefined)).toEqual(reviewPageHeaders(undefined));
    for (const path of ["/start", "/t/abc", "/setup/p1"]) expect(reviewHeadersFor(path, undefined)).toBeNull();
  });
  for (const path of [`/r/${KEY}`, "/review-links/p1", "/sites/p1"]) {
    test(`site/vercel.json serves ${path} from the app with the same headers, frames from the review proxy only, each set by one rule`, () => {
      expect(rewriteFor(host, path)).toBe("/app");
      const sent = headerRules(host, path);
      const frames = /frame-src ([^;]+)/.exec(sent.get("content-security-policy")?.value ?? "")?.[1];
      expect(frames).toMatch(/^https:\/\/\*\.[a-z0-9.-]+$/);
      for (const [key, value] of Object.entries(reviewPageHeaders(frames))) expect(sent.get(key.toLowerCase())?.value).toBe(value);
      // Two rules setting one header would leave which one the host sends to its own order.
      expect([...sent].filter(([, { sources }]) => sources.length > 1).map(([key]) => key)).toEqual([]);
    });
  }
  test("the rest of the site keeps its own referrer rule", () => {
    for (const path of ["/", "/start", "/t/abc", "/docs/install", "/r", "/review-linksx/p1", "/sites", "/sitesx/p1"]) {
      expect(headerRules(host, path).get("referrer-policy")?.value).toBe("strict-origin-when-cross-origin");
      expect(headerRules(host, path).has("content-security-policy")).toBe(false);
    }
  });
});

describe("the review bar's Projects and the toolbar's account", () => {
  const wide = () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never;
  };
  const narrow = () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
  };
  async function openSignedIn(host: ReviewHost, auth: Auth = fakeAuth()) {
    const container = await render(page(host), { backend: fakeBackend({ openReviewLink: async () => ready() }), auth });
    await settle();
    await settle();
    return container;
  }
  const menuItems = (container: Element) => [...container.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => item.textContent?.trim());

  test("hiding Critiqs with its shortcut gives the frame the sidebar's width; showing it again puts the sidebar back", async () => {
    wide();
    const { host, surface } = fakeHost();
    const container = await openSignedIn(host);
    const layout = container.querySelector<HTMLElement>(".review")!;
    const beside = layout.style.right;
    expect(beside).not.toBe("0px");
    await act(async () => surface().onHiddenChange!(true));
    expect(layout.style.right).toBe("0px");
    expect(layout.classList.contains("panel-hidden")).toBe(true);
    // The bar stays.
    expect(container.querySelector(".review-bar")).not.toBeNull();
    await act(async () => surface().onHiddenChange!(false));
    expect(layout.style.right).toBe(beside);
    expect(layout.classList.contains("panel-hidden")).toBe(false);
  });

  test("on a narrow screen, hiding Critiqs puts its sheet down", async () => {
    narrow();
    const { host, surface } = fakeHost();
    await openSignedIn(host);
    await act(async () => surface().panel.onOpenChange(true));
    expect(surface().panel).toMatchObject({ layout: "sheet", open: true });
    await act(async () => surface().onHiddenChange!(true));
    expect(surface().panel).toMatchObject({ layout: "sheet", open: false });
  });

  test("the bar: the logo first, then Projects, a link to /projects in this tab, the site, the width and Share; on a narrow screen Projects is the arrow alone, named", async () => {
    wide();
    const { host } = fakeHost();
    const container = await openSignedIn(host);
    const back = container.querySelector<HTMLAnchorElement>(".review-bar a.review-back")!;
    expect(back.getAttribute("href")).toBe("/projects");
    expect(back.getAttribute("target")).toBeNull();
    expect(text(back)).toBe("Projects");
    expect([...container.querySelector(".review-bar")!.children].map((child) => child.className)).toEqual(["brand", "review-back", "review-source", "review-width", "btn small", "review-attribution"]);
    await act(async () => container.remove());
    narrow();
    const { host: narrowHost } = fakeHost();
    const phone = await reload(page(narrowHost), { backend: fakeBackend({ openReviewLink: async () => ready() }), auth: fakeAuth() });
    await settle();
    await settle();
    const arrow = phone.querySelector<HTMLAnchorElement>("a.review-back")!;
    expect(arrow.getAttribute("aria-label")).toBe("Projects");
    expect(text(arrow)).toBe("");
    expect(phone.querySelector(".review-bar")!.children[1]).toBe(arrow);
  });

  test("signed out, there is no Projects to go back to", async () => {
    const { host } = fakeHost();
    const container = await openReview(host);
    expect(container.querySelector("a.review-back") === null).toBe(true);
  });

  test("the bar has no account: the panel's toolbar has it, and its Sign out signs out and opens the link again", async () => {
    wide();
    const signedOut: string[] = [];
    const { host, surface } = fakeHost();
    const backend = fakeBackend({ openReviewLink: async () => ready() });
    const container = await render(page(host), { backend, auth: { ...fakeAuth(), signOut: async () => void signedOut.push("out") } });
    await settle();
    await settle();
    await act(async () => surface().onToolbarShown?.(true));
    expect(button(container, "Signed in as Sam Lee")).toBeUndefined();
    expect(container.querySelector(".review-bar .account-button") === null).toBe(true);
    await act(async () => surface().signOut());
    await settle();
    expect(signedOut).toEqual(["out"]);
    expect(backend.calls.filter((call) => call.name === "openReviewLink").length).toBe(2);
  });

  /** Runs the review proxy's own page for a site that blocked Critiqs as the frame would, posting what it posts to this page. */
  async function proxyBlockedPage(container: HTMLElement) {
    const frame = container.querySelector("iframe")!;
    const html = failurePage("blocked", [window.location.origin]);
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    const parent = { postMessage: (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: FRAME, source: frame.contentWindow })) };
    await act(async () => new Function("window", script)({ parent }));
  }

  test("while the panel's toolbar isn't up, as when the site blocked Critiqs, the bar offers the account and Sign out", async () => {
    wide();
    const signedOut: string[] = [];
    // The panel never shows: the blocked page has no page layer to answer it.
    const { host, surface } = fakeHost();
    const backend = fakeBackend({ openReviewLink: async () => ready() });
    const container = await render(page(host), { backend, auth: { ...fakeAuth(), signOut: async () => void signedOut.push("out") } });
    await settle();
    await settle();
    expect(container.querySelector(".review-bar .account-button")).toBeNull();
    await proxyBlockedPage(container);
    expect(text(container)).toContain("The prototype's site blocked Critiqs");
    await click(button(container.querySelector(".review-bar")!, "Signed in as Sam Lee"));
    await click(button(container, "Sign out"));
    await settle();
    expect(signedOut).toEqual(["out"]);
    expect(backend.calls.filter((call) => call.name === "openReviewLink").length).toBe(2);
    // Once the toolbar is up, the account is there and not on the bar.
    await settle();
    await act(async () => surface().onToolbarShown?.(true));
    expect(container.querySelector(".review-bar .account-button")).toBeNull();
  });

  test("signed out, a blocked site's bar offers Sign in", async () => {
    wide();
    const { host } = fakeHost();
    const container = await openReview(host);
    await proxyBlockedPage(container);
    await click(button(container.querySelector(".review-bar")!, "Sign in"));
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test("the website's top bar has the same account menu, without Project setup: there is no project there", async () => {
    const signedOut: string[] = [];
    const container = await render(<Account />, { auth: { ...fakeAuth(), signOut: async () => void signedOut.push("out") } });
    expect(text(container)).not.toContain("Sign out");
    await click(button(container, "Signed in as Sam Lee"));
    const menu = container.querySelector('[role="menu"]')!;
    expect([menu.querySelector(".identity .name")?.textContent, menu.querySelector(".identity .email")?.textContent]).toEqual(["Sam Lee", "sam@acme.com"]);
    expect(menuItems(container)).toEqual(["Sign out"]);
    await click(button(container, "Sign out"));
    expect(signedOut).toEqual(["out"]);
  });

  test("shared review views show a subtle Reviewed with Critiqs attribution link on ready and message states", async () => {
    wide();
    const { host } = fakeHost();
    const readyContainer = await openReview(host);
    const readyLink = readyContainer.querySelector<HTMLAnchorElement>(".review-bar a.review-attribution")!;
    expect(readyLink.textContent).toBe("Reviewed with Critiqs");
    expect(readyLink.getAttribute("href")).toBe("https://critiqs.app");
    expect(readyLink.getAttribute("target")).toBe("_blank");
    expect(readyLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(readyLink.getAttribute("aria-label")).toBe("Reviewed with Critiqs — learn more at critiqs.app");

    const { host: messageHost } = fakeHost();
    const messageContainer = await render(page(messageHost), {
      backend: fakeBackend({ openReviewLink: async () => ({ kind: "sign-in" }) }),
      auth: fakeAuth(null),
    });
    await settle();
    const messageLink = messageContainer.querySelector<HTMLAnchorElement>("footer.page-attribution a.review-attribution")!;
    expect(messageLink.textContent).toBe("Reviewed with Critiqs");
    expect(messageLink.getAttribute("href")).toBe("https://critiqs.app");
    expect(messageLink.getAttribute("target")).toBe("_blank");
    expect(messageLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(messageLink.getAttribute("aria-label")).toBe("Reviewed with Critiqs — learn more at critiqs.app");
  });
});
