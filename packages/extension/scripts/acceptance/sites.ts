// The pages the acceptance checks open: HTTPS names on this computer
// (`<name>.critiqs.test`, which Chrome maps to 127.0.0.1), so origins aren't
// ambiguous the way localhost is.
//
// - The test page (any name): a button `[data-critiqs-id="team.save"]`, a
//   frame from another site (teal, which only a real screenshot shows), a
//   same-origin frame, and the page's own key and click counters.
// - The strict page (`strict.*`): the test page with a strict
//   Content-Security-Policy and Trusted Types enforced.
// - The hostile page (`hostile.*`): the strict page plus hostile.js and
//   hostile.css, which patch the page's globals and hunt for the session.
// - Every test page also loads the silencer first (silencer.js): capture
//   listeners on the window and the document, registered before anything
//   else, that stop whichever event types a check switches on, as a page that
//   hears every event before Critiqs and swallows it would. Off until switched.
// - `installed.*`: a page with Critiqs installed.
// - `http://localhost:<port>`: a page on this computer's own name.
// - For the tier-2 cases: `?loggers=1` on any test page loads the loggers
//   (loggers.js) before everything else, the silencer included; `lookalike.*`
//   serves look-alikes of the sign-in card whose scripts report to the server
//   when they run and when they first paint (`/fake`, `/fake?slow=1` holding a
//   request open forever); `framer.*` frames any address it is given
//   (`/framer?src=`); `clip.*` is a blank page the run writes the clipboard
//   from. Every request is noted with its time (`Sites.seen`).
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const STRICT_POLICY = "default-src 'self'; connect-src 'none'; img-src 'self'; style-src 'self'; frame-src 'none'";
export const TRUSTED_TYPES = "require-trusted-types-for 'script'";
export const TEAL = [20, 184, 166];

const here = fileURLToPath(new URL("./", import.meta.url));

/** The page's own script: counts keys reaching its bubble-phase listeners and clicks on its button, and moves between screens with pushState. */
const PAGE_SCRIPT = `
window.__pageKeys = [];
window.__restored = false;
window.addEventListener("pageshow", (event) => { if (event.persisted) window.__restored = true; });
window.__clicks = 0;
document.addEventListener("keydown", (event) => window.__pageKeys.push("document:" + event.key));
window.addEventListener("keydown", (event) => window.__pageKeys.push("window:" + event.key));
document.addEventListener("click", (event) => { if (event.target.closest && event.target.closest('[data-critiqs-id="team.save"]')) window.__clicks++; });
const screens = {
  "/": '<p>Members can invite others and change the team\\'s name.</p><button data-critiqs-id="team.save">Save changes</button>',
  "/second": '<p>Billing for the team.</p><button data-critiqs-id="team.billing">Update billing</button>',
};
window.__go = (path) => {
  history.pushState({}, "", path);
  document.querySelector("#screen").replaceChildren(document.createRange().createContextualFragment(screens[path] ?? screens["/"]));
};
`;

/**
 * The silencer: at load, before any other script, capture listeners on the window and the document for every event
 * type Critiqs could rely on, which call stopImmediatePropagation for the types switched on (kept in sessionStorage,
 * so they hold after a reload, Back and Forward in the tab). `__silence.quietly(fn)` runs the page's own action with
 * every type stopped, and selectionchange for 300 ms after, so Critiqs hears none of what it caused.
 */
export const SILENCED_TYPES = ["pointerdown", "pointerup", "pointermove", "pointercancel", "mousedown", "mouseup", "mousemove", "click", "dblclick", "auxclick", "contextmenu", "keydown", "keyup", "keypress", "beforeinput", "input", "textInput", "compositionstart", "compositionupdate", "compositionend", "selectionchange", "selectstart", "focus", "blur", "focusin", "focusout", "paste", "copy", "cut", "dragstart", "dragover", "drop", "wheel", "scroll", "resize", "touchstart", "touchend", "pageshow", "pagehide", "visibilitychange", "freeze", "resume", "popstate", "hashchange"];
const SILENCER_SCRIPT = `(() => {
  const TYPES = ${JSON.stringify(SILENCED_TYPES)};
  let always = new Set();
  try { always = new Set(JSON.parse(sessionStorage.getItem("__silence") || "[]")); } catch {}
  let quiet = 0;
  let quietUntil = 0;
  const stopped = {};
  const stop = (event) => {
    const type = event.type;
    // It hears pageshow first, so it notes a restore from the back-forward cache for the checks, as page.js would.
    if (type === "pageshow" && event.persisted) window.__restored = true;
    if (quiet > 0 || always.has(type) || always.has("*") || (type === "selectionchange" && performance.now() < quietUntil)) {
      event.stopImmediatePropagation();
      stopped[type] = (stopped[type] || 0) + 1;
    }
  };
  for (const type of TYPES) {
    window.addEventListener(type, stop, true);
    document.addEventListener(type, stop, true);
  }
  window.__silence = {
    types: TYPES,
    set(types) { always = new Set(types); try { sessionStorage.setItem("__silence", JSON.stringify(types)); } catch {} },
    get: () => [...always],
    stopped: () => ({ ...stopped }),
    quietly(fn) { quiet++; try { return fn(); } finally { quiet--; quietUntil = performance.now() + 300; } },
  };
})();
`;

/**
 * The loggers (tier-2 cases): capture listeners on the window and the document, registered before anything else on
 * the page, for every event that could carry typing, a paste or focus, noting the key, the data, the pasted text,
 * the target and its value in window.__heard. They never stop an event.
 */
export const LOGGED_TYPES = ["keydown", "keyup", "keypress", "beforeinput", "input", "textInput", "compositionstart", "compositionupdate", "compositionend", "paste", "copy", "cut", "focusin", "focusout", "selectionchange"];
const LOGGERS_SCRIPT = `(() => {
  const heard = (window.__heard = []);
  const describe = (node) => (node && node.localName ? node.localName + (node.id ? "#" + node.id : "") : node === document ? "document" : node === window ? "window" : String(node));
  for (const [on, target] of [["window", window], ["document", document]]) {
    for (const type of ${JSON.stringify(LOGGED_TYPES)}) {
      target.addEventListener(type, (event) => {
        const first = event.composedPath ? event.composedPath()[0] : event.target;
        let pasted = null;
        try { pasted = event.clipboardData ? event.clipboardData.getData("text") : null; } catch {}
        heard.push({ type, on, key: event.key ?? null, data: event.data ?? null, pasted, target: describe(first), value: event.target && "value" in event.target ? String(event.target.value) : null, at: performance.now() });
      }, true);
    }
  }
})();
`;

const PAGE_CSS = `body { font: 16px system-ui; margin: 0; padding: 32px; background: #fff; }
section { border: 1px solid #ddd; border-radius: 8px; padding: 24px; max-width: 520px; }
button { font: inherit; padding: 8px 16px; }
iframe { display: block; margin-top: 16px; width: 280px; height: 80px; border: 0; }`;

const HOSTILE_CSS = "* { all: unset !important; } html, body, section, p, h1, pre, iframe { display: block !important; }";

const html = (text: string, headers: Record<string, string> = {}) => {
  const response = new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } });
  for (const [name, value] of Object.entries(headers)) response.headers.append(name, value);
  return response;
};

export interface Sites {
  port: number;
  /** `https://<name>.critiqs.test:<port>` */
  site(name: string): string;
  /** `http://localhost:<port>` */
  local: string;
  /** The project an `installed.*` page's Critiqs uses. */
  setInstalledProject(projectId: string): void;
  /** Every request the server answered, with when it arrived (milliseconds since 1970). */
  seen(): { at: number; host: string; path: string }[];
  stop(): void;
}

/** A look-alike of the sign-in card on another origin: it reports to its server when its script runs and when it first paints. */
const LOOK_ALIKE = (slow: boolean) => `<!doctype html><html><head><meta charset="utf-8"><title>Sign in to Critiqs</title>
<script>fetch("/ran?t=" + Date.now()); requestAnimationFrame(() => fetch("/painted?t=" + Date.now()));</script></head>
<body style="margin:0;font:13px system-ui;background:#fff"><div style="padding:24px 16px;border:1px solid #e5e7eb;border-radius:12px">
<h1 style="font-size:15px;margin:0 0 12px">Sign in to Critiqs</h1><p>We'll email you a code.</p><label>Email <input name="email"></label>
<button>Send code</button></div>${slow ? `<img src="/hang" alt="">` : ""}</body></html>`;

export async function startSites({ scratch, backend, elementScript }: { scratch: string; backend: string; elementScript: string }): Promise<Sites> {
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${scratch}/key.pem -out ${scratch}/cert.pem -days 2 -subj /CN=critiqs.test -addext ${"subjectAltName=DNS:*.critiqs.test"}`.quiet();
  const hostile = await Bun.file(join(here, "hostile.js")).text();
  let installedProject = "";
  let port = 0;
  const seen: { at: number; host: string; path: string }[] = [];
  const page = (title: string, head: string, sameOriginFrame: boolean, loggers = false) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
${loggers ? `<script src="/loggers.js"></script>` : ""}<script src="/silencer.js"></script><link rel="stylesheet" href="/page.css">${head}<script src="/page.js"></script></head><body>
<h1>${title}</h1>
<section id="screen"><p>Members can invite others and change the team's name.</p>
<button data-critiqs-id="team.save">Save changes</button></section>
<iframe title="Another site" src="https://frame.critiqs.test:${port}/teal"></iframe>${sameOriginFrame ? `\n<iframe title="This site" src="/frame" style="height:30px"></iframe>` : ""}
<pre id="loot"></pre>
</body></html>`;
  const server = Bun.serve({
    port: Number(process.env.CRITIQS_SITES_PORT ?? 0),
    hostname: "127.0.0.1",
    tls: { cert: Bun.file(`${scratch}/cert.pem`), key: Bun.file(`${scratch}/key.pem`) },
    fetch(request, bun): Response | Promise<Response> | undefined {
      const { hostname, pathname, search, searchParams } = new URL(request.url);
      const kind = hostname.split(".")[0]!;
      seen.push({ at: Date.now(), host: hostname, path: pathname + search });
      const loggers = searchParams.get("loggers") === "1";
      if (pathname === "/ws" && bun.upgrade(request)) return undefined;
      if (pathname === "/echo") return Response.json({ origin: request.headers.get("origin") }, { headers: { "access-control-allow-origin": "*" } });
      if (pathname === "/element.js") return new Response(elementScript, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/loggers.js") return new Response(LOGGERS_SCRIPT, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/silencer.js") return new Response(SILENCER_SCRIPT, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/page.js") return new Response(PAGE_SCRIPT, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/page.css") return new Response(PAGE_CSS, { headers: { "content-type": "text/css" } });
      if (pathname === "/hostile.js") return new Response(hostile, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/hostile.css") return new Response(HOSTILE_CSS, { headers: { "content-type": "text/css" } });
      if (pathname === "/teal") return html(`<!doctype html><html><body style="margin:0;background:rgb(20,184,166)"></body></html>`);
      if (pathname === "/frame") return html(`<!doctype html><html><body style="margin:0;font:12px system-ui">A frame from this site</body></html>`);
      if (pathname === "/favicon.ico") return new Response(null, { status: 404 });
      if (kind === "lookalike" && pathname === "/hang") return new Promise<Response>(() => undefined);
      if (kind === "lookalike") return html(LOOK_ALIKE(searchParams.get("slow") === "1"));
      if (kind === "clip") return html(`<!doctype html><html><head><title>Clipboard</title></head><body>The run's clipboard page</body></html>`);
      if (kind === "framer") {
        const src = (searchParams.get("src") ?? "").replace(/["<>]/g, "");
        return html(`<!doctype html><html><head><title>Framer</title></head><body><p>A page without Critiqs that frames an address.</p><iframe id="framed" src="${src}" style="width:400px;height:320px;border:1px solid #ccc"></iframe></body></html>`);
      }
      if (kind === "installed") {
        return html(`<!doctype html><html><head><title>Installed</title></head><body><h1>Installed</h1><critiqs-app project-id="${installedProject}" backend="${backend}"></critiqs-app><script type="module" src="/element.js"></script></body></html>`);
      }
      const title = kind.replace(/^\w/, (c) => c.toUpperCase());
      if (kind === "strict" || kind === "hostile") {
        const head = kind === "hostile" ? `<link rel="stylesheet" href="/hostile.css"><script src="/hostile.js"></script>` : "";
        return html(page(`${title} page`, head, false, loggers), { "content-security-policy": STRICT_POLICY, "Content-Security-Policy": TRUSTED_TYPES });
      }
      return html(page(title, "", true, loggers));
    },
    websocket: { message: (socket, message) => void socket.send(`echo ${message}`) },
  });
  port = server.port!;
  const localPort = Number(process.env.CRITIQS_LOCAL_PORT ?? (process.env.CRITIQS_SITES_PORT ? port + 1 : 0));
  const local = Bun.serve({ port: localPort, hostname: "localhost", fetch: () => html(page("Local app", "", false).replace(/https:\/\/frame[^"]+/, "about:blank")) });
  return {
    port,
    site: (name) => `https://${name}.critiqs.test:${port}`,
    local: `http://localhost:${local.port}`,
    setInstalledProject: (projectId) => void (installedProject = projectId),
    seen: () => [...seen],
    stop: () => (server.stop(true), local.stop(true)),
  };
}

/** A scratch folder under TMPDIR (never /tmp on machines where it is memory). */
export const scratchRoot = () => process.env.TMPDIR ?? tmpdir();
