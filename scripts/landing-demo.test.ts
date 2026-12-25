import { describe, expect, mock, test } from "bun:test";
import type { BunPlugin } from "bun";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fillContact } from "../apps/web/scripts/site-contact.ts";
import { exportJson, exportMarkdown, exportThread, type FeedbackCollection } from "../packages/core/src/export.ts";
import { buildDemo, LEFT_OUT } from "../site-src/build-demo.mjs";
import { createDemoThreadCreator, exitCommentMode } from "../site-src/demo/mode.ts";
import { DEMO_PROJECT_ID, DEMO_STORAGE_KEY } from "../site-src/demo/seed.ts";
import { createMemoryBlobStore, DemoStore } from "../site-src/demo/store.ts";

const ROOT = join(import.meta.dir, "..");

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.get(key) ?? null;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key) {
      map.delete(key);
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

describe("landing demo store", () => {
  test("seeds the exact 4 threads with expected anchors, authors, tags, @claude mention, and via agent label", () => {
    const store = new DemoStore({ storage: memoryStorage(), blobs: createMemoryBlobStore(), pageUrl: "https://critiqs.app/", now: () => 1_760_010_000_000 });
    expect(store.isDirty()).toBe(false);

    const summaries = store.getThreads(DEMO_PROJECT_ID);
    expect(summaries.map((t) => t._id)).toEqual(["demo-thread-1", "demo-thread-2", "demo-thread-3", "demo-thread-4"]);
    expect(summaries.map((t) => t.anchor.target.purposeId)).toEqual([
      "demo.hero-install",
      "demo.agent-handoff",
      "demo.mockup-mode",
      "demo.self-hosted",
    ]);
    expect(summaries.map((t) => t.status)).toEqual(["open", "open", "open", "resolved"]);

    const t1 = store.getThread("demo-thread-1");
    expect(t1.tags).toEqual(["User feedback"]);
    expect(t1.messages.map((m) => m.author.name)).toEqual(["Priya", "Daniel"]);
    expect(t1.messages[0]!.body).toContain("Press C (or click Comment) and click any element to pin your own note.");

    const t2 = store.getThread("demo-thread-2");
    expect(t2.tags).toEqual(["UX copy change", "wording"]);
    expect(t2.messages[0]!.agentMentions).toEqual([{ _id: "demo-agent-claude", handle: "claude", name: "Claude Code" }]);
    expect(t2.messages[1]!.via).toBe("agent");
    expect(t2.messages[1]!.author.name).toBe("Daniel");
    expect(t2.messages[2]!.body).toContain("Export in the sidebar");

    const t3 = store.getThread("demo-thread-3");
    expect(t3.tags).toEqual(["Design change request", "design"]);
    expect(t3.messages[0]!.body).toContain("Holding O (Hold to compare)");
    expect(t3.messages[1]!.body).toContain("Plain commenting and threads never need AI.");
    expect(t3.messages[1]!.body).not.toContain("Click Mockup mode");

    const t4 = store.getThread("demo-thread-4");
    expect(t4.status).toBe("resolved");
    expect(t4.statusChangedByName).toBe("Priya");
    expect(t4.tags).toEqual(["User feedback"]);
  });

  test("supports creating comments, replying with @claude, reacting, resolving/reopening, searching, and exporting locally with zero fetch calls", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error("Network call should never happen in landing demo");
    }) as typeof fetch;

    try {
      const storage = memoryStorage();
      const blobs = createMemoryBlobStore();
      let tick = 1_760_020_000_000;
      const store = new DemoStore({ storage, blobs, pageUrl: "http://127.0.0.1:6560/", now: () => ++tick });

      // Reading threads does not mark demo dirty.
      store.markRead({ threadId: "demo-thread-1", seenThrough: tick });
      expect(store.isDirty()).toBe(false);
      store.markUnread("demo-thread-1");
      expect(store.isDirty()).toBe(false);

      // Upload capture & create thread as You.
      const blobId = await store.uploadImage(DEMO_PROJECT_ID, new Blob(["png"], { type: "image/png" }));
      const newThreadId = store.createThread({
        projectId: DEMO_PROJECT_ID,
        anchor: {
          screen: "/",
          viewState: {},
          target: {
            purposeId: null,
            recordKey: null,
            clues: { tagName: "h2", role: null, label: "Review without the screenshot back-and-forth", path: "main:1/section:2/div:1/div:1/h2:1" },
          },
          scope: "shared",
          evidence: {
            url: "http://127.0.0.1:6560/",
            viewport: { width: 1280, height: 800 },
            marker: null,
            capturedAt: tick,
            revision: "critiqs-0.7.0",
            userAgent: null,
            persona: null,
          },
        },
        body: "Looks crisp! @claude check contrast #polish",
        tags: ["Design change request"],
        capture: { status: "captured", fileId: blobId },
        mentions: [],
      });
      expect(store.isDirty()).toBe(true);
      expect(await store.loadCapture(newThreadId)).not.toBeNull();

      const created = store.getThread(newThreadId);
      expect(created.messages[0]!.author.name).toBe("You");
      expect(created.messages[0]!.isMine).toBe(true);
      expect(created.messages[0]!.agentMentions).toEqual([{ _id: "demo-agent-claude", handle: "claude", name: "Claude Code" }]);
      expect(created.tags).toEqual(["Design change request", "polish"]);

      // Reply to Thread 2, react, edit own message, resolve & reopen.
      const replyId = store.reply({ threadId: "demo-thread-2", body: "Verified @claude handoff", revision: "critiqs-0.7.0", mentions: [] });
      store.toggleReaction({ messageId: replyId, emoji: "👍" });
      store.editMessage({ messageId: replyId, body: "Verified @claude handoff again", mentions: [] });
      expect(() => store.editMessage({ messageId: "demo-msg-1a", body: "Not mine", mentions: [] })).toThrow();

      store.setStatus({ threadId: "demo-thread-1", status: "resolved" });
      expect(store.getThread("demo-thread-1").status).toBe("resolved");
      store.setStatus({ threadId: "demo-thread-1", status: "open" });
      expect(store.getThread("demo-thread-1").status).toBe("open");

      // Search locally.
      const search = store.search({ projectId: DEMO_PROJECT_ID, question: "#wording", scope: { status: "open", screen: null } });
      expect(search.mode).toBe("basic");
      expect(search.results.map((r) => r.threadId)).toEqual(["demo-thread-2"]);

      // Export locally as Markdown and JSON.
      const exported = store.exportThreads(DEMO_PROJECT_ID, ["demo-thread-2", newThreadId]);
      const collection: FeedbackCollection = {
        title: "Demo export",
        projectName: exported.projectName,
        exportedAt: tick,
        threads: exported.threads.map((t) => exportThread(t, (mid) => `http://127.0.0.1:6560/${mid ?? t._id}`)),
      };
      const md = exportMarkdown(collection);
      const json = JSON.parse(exportJson(collection)) as { schemaVersion: number; threads: { messages: { via?: string }[] }[] };
      expect(md).toContain("via coding agent");
      expect(json.schemaVersion).toBe(1);
      expect(json.threads.length).toBe(2);
      expect(json.threads[0]!.messages[1]!.via).toBe("agent");

      // Reload persistence on same storage, isolation on separate storage.
      const reloaded = new DemoStore({ storage, blobs, pageUrl: "http://127.0.0.1:6560/" });
      expect(reloaded.isDirty()).toBe(true);
      expect(reloaded.getThreads(DEMO_PROJECT_ID).some((t) => t._id === newThreadId)).toBe(true);
      expect(reloaded.getThread("demo-thread-2").messages.at(-1)?.body).toBe("Verified @claude handoff again");

      const otherVisitor = new DemoStore({ storage: memoryStorage(), blobs: createMemoryBlobStore(), pageUrl: "http://127.0.0.1:6560/" });
      expect(otherVisitor.isDirty()).toBe(false);
      expect(otherVisitor.getThreads(DEMO_PROJECT_ID).length).toBe(4);

      // Reset wipes visitor changes and restores exact 4 seed threads.
      await reloaded.reset();
      expect(reloaded.isDirty()).toBe(false);
      expect(reloaded.getThreads(DEMO_PROJECT_ID).map((t) => t._id)).toEqual([
        "demo-thread-1",
        "demo-thread-2",
        "demo-thread-3",
        "demo-thread-4",
      ]);
      expect(await reloaded.loadCapture(newThreadId)).toBeNull();
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("falls back cleanly when localStorage has corrupt JSON or an old schema version", () => {
    const storage = memoryStorage();
    storage.setItem(DEMO_STORAGE_KEY, "{not valid json");
    const fromCorrupt = new DemoStore({ storage });
    expect(fromCorrupt.isDirty()).toBe(false);
    expect(fromCorrupt.getThreads(DEMO_PROJECT_ID).length).toBe(4);

    storage.setItem(DEMO_STORAGE_KEY, JSON.stringify({ version: 999, threads: [] }));
    const fromStaleSchema = new DemoStore({ storage });
    expect(fromStaleSchema.isDirty()).toBe(false);
    expect(fromStaleSchema.getThreads(DEMO_PROJECT_ID).length).toBe(4);
  });
  test("createDemoThreadCreator triggers onThreadCreated asynchronously after createThread and exitCommentMode leaves Comment mode", async () => {
    const store = new DemoStore({ storage: memoryStorage(), blobs: createMemoryBlobStore(), pageUrl: "https://critiqs.app/", now: () => 1_760_030_000_000 });
    const events: string[] = [];
    const createThread = createDemoThreadCreator(store, (threadId) => events.push(`created:${threadId}`));

    const createdId = await createThread({
      projectId: DEMO_PROJECT_ID,
      anchor: {
        screen: "/",
        viewState: {},
        target: { purposeId: null, recordKey: null, clues: { tagName: "h2", role: null, label: "Heading", path: "main:1/h2:1" } },
        scope: "shared",
        evidence: {
          url: "https://critiqs.app/",
          viewport: { width: 390, height: 844 },
          marker: null,
          capturedAt: 1_760_030_000_000,
          revision: "critiqs-0.7.0",
          userAgent: null,
          persona: null,
        },
      },
      body: "Post-comment mode exit test",
      tags: [],
      capture: { status: "captured", fileId: "demo-blob-1" },
      mentions: [],
    });

    // Deferred off the synchronous return path so App.tsx runs cancelComment() + select() first.
    expect(events).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual([`created:${createdId}`]);

    // 1. Visible toolbar in Comment mode -> clicks Browse mode button once.
    let browseClicks = 0;
    let pressed = "false";
    const fakeBrowseButton = {
      getAttribute: (name: string) => (name === "aria-pressed" ? pressed : null),
      click: () => {
        browseClicks++;
        pressed = "true";
      },
    };
    const shadowWithToolbar = {
      activeElement: null,
      querySelector: (selector: string) => (selector === 'button[aria-label="Browse mode"]' ? fakeBrowseButton : null),
    } as unknown as ShadowRoot;

    expect(exitCommentMode(shadowWithToolbar, {} as Window)).toBe(true);
    expect(browseClicks).toBe(1);
    // Already in Browse mode -> idempotent no-op click.
    expect(exitCommentMode(shadowWithToolbar, {} as Window)).toBe(true);
    expect(browseClicks).toBe(1);

    // 2. Collapsed toolbar fallback (no Browse button and `.mode-hint` hidden while composer closes):
    // dispatches "v" on window without blurring the newly focused ThreadWindow.
    let blurred = false;
    const dispatched: string[] = [];
    class FakeKeyEvent {
      key: string;
      constructor(_type: string, init?: { key?: string }) {
        this.key = init?.key ?? "";
      }
    }
    const fakeWin = {
      KeyboardEvent: FakeKeyEvent,
      dispatchEvent: (event: FakeKeyEvent) => {
        dispatched.push(event.key);
        return true;
      },
    } as unknown as Window;
    const shadowCollapsedNoHint = {
      activeElement: { blur: () => { blurred = true; } },
      querySelector: () => null,
    } as unknown as ShadowRoot;

    expect(exitCommentMode(shadowCollapsedNoHint, fakeWin)).toBe(true);
    expect(blurred).toBe(false);
    expect(dispatched).toEqual(["v"]);
  });
});

describe("landing page HTML and demo bundle", () => {
  test("site/index.html has icon-only copy buttons, 4 demo anchors, analytics scripts, and preserves contact placeholders", () => {
    const html = readFileSync(join(ROOT, "site/index.html"), "utf8");

    // Quieter icon-only copy controls (2 instances: hero + bottom CTA).
    const copyMatches = [...html.matchAll(/data-copy="npx critiqs init"/g)];
    expect(copyMatches.length).toBe(2);
    expect(html).not.toContain(">Copy command<");
    expect([...html.matchAll(/aria-label="Copy npx critiqs init command"/g)].length).toBe(2);
    expect([...html.matchAll(/title="Copy command"/g)].length).toBe(2);

    // 4 concrete seed anchors.
    for (const id of ["demo.hero-install", "demo.agent-handoff", "demo.mockup-mode", "demo.self-hosted"]) {
      expect(html).toContain(`data-critiqs-id="${id}"`);
    }

    // Demo bundle and existing analytics scripts preserved.
    expect(html).toContain('<script type="module" src="/demo.js"></script>');
    expect(html).toContain('<script src="/analytics.js"></script>');
    expect(html).toContain('<script src="/_vercel/insights/script.js" defer></script>');

    // fillContact still replaces CRITIQS_CONTACT_EMAIL cleanly.
    expect(html).toContain("CRITIQS_CONTACT_EMAIL");
    const filled = fillContact(html, { email: "support@critiqs.app", address: "123 Example St" });
    expect(filled).not.toContain("CRITIQS_CONTACT_EMAIL");
    expect(filled).toContain("mailto:support@critiqs.app");
  });

  test("site/demo.js matches site-src/demo and typechecks cleanly", () => {
    const checkBuild = Bun.spawnSync(["bun", "site-src/build-demo.mjs", "--check"], { cwd: ROOT });
    expect(checkBuild.exitCode).toBe(0);

    const checkTypes = Bun.spawnSync([join(ROOT, "node_modules/.bin/tsc"), "-p", "site-src/demo/tsconfig.json"], { cwd: ROOT });
    expect(checkTypes.exitCode).toBe(0);
  });
});

describe("features left out of the demo bundle", () => {
  const SRC = join(ROOT, "packages/react/src");

  /** Changes package sources as the build reads them, as a refactor would. */
  function edit(edits: { file: string; change: (source: string) => string }[]): BunPlugin {
    return {
      name: "edit-sources",
      setup(build) {
        build.onLoad({ filter: /packages\/react\/src\/.*\.tsx?$/ }, async (args) => {
          const matching = edits.filter((entry) => entry.file === args.path);
          if (matching.length === 0) return undefined;
          const before = await Bun.file(args.path).text();
          const after = matching.reduce((source, entry) => entry.change(source), before);
          if (after === before) throw new Error(`The test changed nothing in ${args.path}.`);
          return { contents: after, loader: args.path.endsWith("x") ? "tsx" : "ts" };
        });
      },
    };
  }

  const failure = (edits: Parameters<typeof edit>[0]) =>
    buildDemo({ plugins: [edit(edits)] }).then(
      () => "built",
      (error: Error) => [error.message, ...((error as AggregateError).errors ?? []).map(String)].join("\n"),
    );

  test("the bundle has none of their code", async () => {
    const { files } = await buildDemo();
    const ui = (name: string) => `packages/react/src/ui/${name}.tsx`;
    expect(files).toContain(ui("ThreadView"));
    for (const name of ["TagsAiDialog", "AiConnectionForm", "WebhookSettings", "TicketSettings", "YourAiDialog", "YourTrackersDialog", "BulkTickets"]) {
      expect(files).not.toContain(ui(name));
    }
    expect(files.filter((file) => file.startsWith("packages/react/src/ui/mockup/"))).toEqual([]);
  });

  test("the demo keeps every one of them closed", async () => {
    // site-src has no React of its own; the demo shares packages/react's.
    mock.module("react", () => require(Bun.resolveSync("react", join(ROOT, "packages/react"))));
    const { createDemoTransport, DEMO_DEPLOYMENT } = await import("../site-src/demo/transport.tsx");
    const store = new DemoStore({ storage: memoryStorage(), blobs: createMemoryBlobStore() });
    const transport = createDemoTransport(store);
    const values: Record<string, unknown> = {
      "deployment.mockups": DEMO_DEPLOYMENT.mockups,
      "deployment.organizationMembers": DEMO_DEPLOYMENT.organizationMembers,
      "deployment.personalAi": DEMO_DEPLOYMENT.personalAi,
      "deployment.billing": DEMO_DEPLOYMENT.billing,
      "deployment.tickets": DEMO_DEPLOYMENT.tickets,
      "transport.mockups": transport.mockups,
      "transport.billing": transport.billing,
      "transport.tickets": transport.tickets,
      "project.isOwner": store.getProject(DEMO_PROJECT_ID).isOwner,
    };
    for (const { from, closedBy } of LEFT_OUT) {
      for (const name of closedBy.split(" and ")) {
        expect({ from, name, known: name in values, on: Boolean(values[name]) }).toEqual({ from, name, known: true, on: false });
      }
    }
  });

  test("the build fails when an import they replace moves", async () => {
    const message = await failure(
      LEFT_OUT.map(({ importer, from }) => ({
        file: join(SRC, importer),
        change: (source: string) => source.replace(`"${from}"`, `"${dirname(from)}/./${from.split("/").at(-1)}"`),
      })),
    );
    expect(message).toContain("The landing demo no longer leaves out:");
    for (const name of LEFT_OUT.flatMap(({ leave }) => leave)) expect(message).toContain(`  ${name}, from `);
  });

  test("the build fails when a name they replace or keep is renamed", async () => {
    const names = LEFT_OUT.flatMap(({ importer, from, leave, keep }) => [...leave, ...keep].map((name) => ({ importer, from, name })));
    const messages = await Promise.all(
      names.map(({ importer, from, name }) => {
        // Everywhere but in a file's name, in both the file that has it and the one that imports it.
        const change = (source: string) => source.replace(new RegExp(`\\b${name}\\b(?!\\.tsx?")`, "g"), `${name}Renamed`);
        return failure([{ file: join(SRC, importer), change }, { file: join(SRC, dirname(importer), from), change }]);
      }),
    );
    for (const [index, { name }] of names.entries()) expect(messages[index]).toMatch(new RegExp(`No matching export .* "${name}(Renamed)?"`));
  });

  test("the build fails when the importer no longer uses one", async () => {
    const message = await failure([{ file: join(SRC, "App.tsx"), change: (source) => source.replace("<BillingDialog ", "<Toasts ") }]);
    expect(message).toContain('BillingDialog, from "./ui/BillingDialog.tsx" in packages/react/src/App.tsx');
    expect(message).not.toContain("TagsAiDialog");
  });
});
