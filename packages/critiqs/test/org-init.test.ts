import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand, runCli, USAGE } from "../bin/cli.mjs";
import { createTools } from "../bin/mcp.mjs";
import { beginSetup, formatOrganizationChoice, formatOrganizationPlan, resolveOrganization } from "../bin/setup.mjs";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const PROJECT = "js71q5kzssedhq0rp6myv7zdf58gbb1t";
const EXISTING = "k57a2b3c4d5e6f7g8h9j0k1m2n3p4q5r";
const noWait = async () => {};

function reactApp(name = "billing") {
  const root = mkdtempSync(join(tmpdir(), "critiqs-org-init-"));
  folders.push(root);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name }));
  writeFileSync(
    join(root, "src", "main.tsx"),
    'import { createRoot } from "react-dom/client";\nimport App from "./App";\n\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  );
  return root;
}

const mainSource = (root: string) => readFileSync(join(root, "src", "main.tsx"), "utf8");

interface FakeOrg {
  id: string;
  name: string;
  role: "admin" | "member";
  plan: string | null;
  home?: boolean;
  slug?: string;
  usage?: {
    plan: string;
    rows: { metric: string; period: string; used: number; max: number }[];
    unlimited?: { metric: string; period: string; used: number }[];
  } | null;
  usageError?: boolean;
  limitOnCreate?: boolean;
}

interface FakeProject {
  _id: string;
  name: string;
  reviewUrl: string | null;
  organization?: { id: string; name: string; role: "admin" | "member" };
}

/** A fake Critiqs Cloud backend with organizations, usage, and device sign-in. */
function orgCloud({
  orgs = [] as FakeOrg[],
  orgsAfterCreate = null as FakeOrg[] | null,
  mine = [] as FakeProject[],
  billing = false,
  website = "https://critiqs.app" as string | null,
  organizationsSupported = true,
  failOrgsMine = false,
} = {}) {
  const calls: { kind: string; path: string; args: any }[] = [];
  let createdCount = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.endsWith("/critiqs/config")) {
      return Response.json({
        signInUrl: "https://brazen-snail-591.convex.site",
        protocol: 5,
        deviceSignIn: true,
        ...(organizationsSupported ? { organizations: true, organizationMembers: true } : {}),
        ...(billing ? { billing: true } : {}),
        ...(website !== null ? { website } : {}),
      });
    }
    if (url.endsWith("/auth/device/start")) {
      return Response.json({
        deviceCode: "device-secret",
        userCode: "BCDF-GHJK",
        verificationUrl: "https://brazen-snail-591.convex.site/auth/device",
        expiresIn: 600,
        interval: 1,
        backend: body.backend,
        site: body.site,
      });
    }
    if (url.endsWith("/auth/device/token")) {
      return Response.json({
        accessToken: "access",
        expiresAt: Date.now() + 60_000,
        reviewer: { name: "Noah", email: "noah@example.com" },
        backend: "https://brazen-snail-591.convex.cloud",
        site: "https://brazen-snail-591.convex.site",
      });
    }
    if (url.endsWith("/api/query")) {
      calls.push({ kind: "query", path: body.path, args: body.args });
      if (body.path === "organizations:mine") {
        if (failOrgsMine) return Response.json({ status: "error", errorMessage: "Organizations unavailable" });
        const list = createdCount > 0 && orgsAfterCreate !== null ? orgsAfterCreate : orgs;
        return Response.json({
          status: "success",
          value: list.map(({ usage: _u, usageError: _e, limitOnCreate: _l, ...summary }) => summary),
        });
      }
      if (body.path === "organizations:usage") {
        const list = createdCount > 0 && orgsAfterCreate !== null ? orgsAfterCreate : orgs;
        const found = list.find((org) => org.id === body.args.organizationId);
        if (found?.usageError) return Response.json({ status: "error", errorMessage: "Usage unavailable" });
        return Response.json({ status: "success", value: found?.usage ?? null });
      }
      if (body.path === "projects:listMine") {
        return Response.json({ status: "success", value: { page: mine, isDone: true, continueCursor: "" } });
      }
      return Response.json({ status: "error", errorMessage: `Unexpected query ${body.path}` });
    }
    if (url.endsWith("/api/mutation")) {
      calls.push({ kind: "mutation", path: body.path, args: body.args });
      if (body.path === "users:sync") return Response.json({ status: "success", value: "Noah" });
      if (body.path === "projects:create") {
        const targetOrg = orgs.find((org) => org.id === body.args.organizationId);
        const projectsRow = targetOrg?.usage?.rows?.find((row) => row.metric === "projects");
        const isFull = targetOrg?.limitOnCreate || (projectsRow !== undefined && projectsRow.used >= projectsRow.max);
        if (isFull) {
          const planLabel = targetOrg?.plan ?? "Free";
          return Response.json({
            status: "error",
            errorData: {
              code: "limit",
              message: `Your organization has reached the ${planLabel} plan's limit of ${projectsRow?.max ?? 1} project. An admin of the organization can upgrade the plan.`,
            },
          });
        }
        createdCount++;
        return Response.json({ status: "success", value: PROJECT });
      }
      return Response.json({ status: "success", value: null });
    }
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const FREE_OPEN: FakeOrg = {
  id: "org_free_open",
  name: "Personal",
  role: "admin",
  plan: "Free",
  home: true,
  usage: { plan: "Free", rows: [{ metric: "projects", period: "total", used: 0, max: 1 }] },
};

const FREE_FULL: FakeOrg = {
  id: "org_free_full",
  name: "Noah's organization",
  role: "admin",
  plan: "Free",
  home: true,
  usage: { plan: "Free", rows: [{ metric: "projects", period: "total", used: 1, max: 1 }] },
};

const FOUNDER_UNLIMITED: FakeOrg = {
  id: "org_founder",
  name: "Acme Corp",
  role: "admin",
  plan: "Founder",
  home: false,
  usage: { plan: "Founder", rows: [], unlimited: [{ metric: "projects", period: "total", used: 3 }] },
};

const PLUS_PARTIAL: FakeOrg = {
  id: "org_plus",
  name: "Design Studio",
  role: "member",
  plan: "Plus",
  home: false,
  usage: { plan: "Plus", rows: [{ metric: "projects", period: "total", used: 2, max: 10 }] },
};

test("CLI parses --org, documents it in --help, and rejects invalid combinations", async () => {
  expect(parseCommand(["init", "--org", "Acme Corp"])).toMatchObject({ command: "init", org: "Acme Corp" });
  expect(parseCommand(["init", "--org=org_founder"])).toMatchObject({ command: "init", org: "org_founder" });
  expect(parseCommand(["init", "--org"])).toEqual({ error: "--org needs a value." });
  expect(parseCommand(["init", "--org", "   "])).toEqual({ error: "--org needs an organization name or ID." });
  expect(USAGE).toContain("--org <name-or-id>");

  const out: string[] = [];
  const code = await runCli(["init", PROJECT, "--org", "Acme Corp"], { cwd: reactApp(), print: (line) => void out.push(line) });
  expect(code).toBe(2);
  expect(out.join("\n")).toContain("--org");
});

test("formats plan and project slot status across Free, Plus, unlimited, unknown, and no-plan orgs", () => {
  expect(formatOrganizationPlan({ id: "1", name: "A", role: "admin", plan: "Free", home: true, projects: { used: 0, max: 1 } })).toBe("Free (0/1 used)");
  expect(formatOrganizationPlan({ id: "2", name: "B", role: "admin", plan: "Free", home: true, projects: { used: 1, max: 1 } })).toBe("Free (1/1 — full)");
  expect(formatOrganizationPlan({ id: "3", name: "C", role: "admin", plan: "Plus", home: false, projects: { used: 2, max: 10 } })).toBe("Plus (2/10 used)");
  expect(formatOrganizationPlan({ id: "4", name: "D", role: "admin", plan: "Founder", home: false, projects: { used: 4, max: null } })).toBe("Founder (unlimited)");
  expect(formatOrganizationPlan({ id: "5", name: "E", role: "admin", plan: "Pro", home: false, projects: null })).toBe("Pro");
  expect(formatOrganizationPlan({ id: "6", name: "F", role: "admin", plan: null, home: true, projects: null })).toBeNull();
  expect(formatOrganizationChoice({ id: "6", name: "Self-Hosted", role: "admin", plan: null, home: true, projects: null })).toBe("Self-Hosted");
});

test("1 organization auto-selects without prompting, syncs invites first, and prints the org name", async () => {
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({ orgs: [FOUNDER_UNLIMITED] });
  const prompts: string[] = [];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code).toBe(0);
  expect(prompts).toEqual([]);
  // users:sync must run before organizations:mine so pending invites are accepted first.
  const paths = calls.map((call) => call.path);
  expect(paths.indexOf("users:sync")).toBeGreaterThanOrEqual(0);
  expect(paths.indexOf("users:sync")).toBeLessThan(paths.indexOf("organizations:mine"));
  expect(calls.find((call) => call.path === "projects:create")?.args).toEqual({
    name: "billing",
    reviewUrl: null,
    organizationId: "org_founder",
  });
  const text = output.join("\n");
  expect(text).toContain('Creating the project in "Acme Corp"');
  expect(text).toContain(`Created "billing" (${PROJECT}) in "Acme Corp" on Critiqs Cloud.`);
  expect(mainSource(root)).toContain(`projectId="${PROJECT}"`);
});

test("0 organizations (brand-new user) creates immediately and reports the newly created home org", async () => {
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({
    orgs: [],
    orgsAfterCreate: [{ ...FREE_OPEN, name: "Noah's organization" }],
  });
  const output: string[] = [];
  const code = await runCli(["init", "--remote", "--json"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(0);
  expect(calls.find((call) => call.path === "projects:create")?.args).toEqual({ name: "billing", reviewUrl: null });
  const json = JSON.parse(output.join("\n"));
  expect(json).toMatchObject({
    ok: true,
    projectId: PROJECT,
    organization: { id: "org_free_open", name: "Noah's organization" },
  });
});

test("2+ organizations in interactive mode shows plan and slot status, re-prompts on bad input, and creates in chosen org", async () => {
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_FULL, PLUS_PARTIAL, FOUNDER_UNLIMITED] });
  const prompts: string[] = [];
  const answers = ["9", "2"];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return answers.shift() ?? "";
    },
  });
  expect(code).toBe(0);
  expect(prompts).toHaveLength(2);
  // Open-slot orgs appear first (alphabetical: Acme Corp, Design Studio), full org last.
  expect(prompts[0]).toContain("1. Acme Corp — Founder (unlimited)");
  expect(prompts[0]).toContain("2. Design Studio — Plus (2/10 used)");
  expect(prompts[0]).toContain("3. Noah's organization — Free (1/1 — full)");
  expect(prompts[1]).toContain("Enter a number from 1 to 3");
  expect(calls.find((call) => call.path === "projects:create")?.args).toEqual({
    name: "billing",
    reviewUrl: null,
    organizationId: "org_plus",
  });
  expect(output.join("\n")).toContain('Created "billing"');
  expect(output.join("\n")).toContain('in "Design Studio"');
});

test("interactive picker cancels cleanly on blank Enter without creating a project", async () => {
  const root = reactApp();
  const original = mainSource(root);
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_OPEN, FOUNDER_UNLIMITED] });
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async () => "",
  });
  expect(code).toBe(1);
  expect(calls.some((call) => call.path === "projects:create")).toBe(false);
  expect(mainSource(root)).toBe(original);
  expect(output.join("\n")).toContain("No organization was chosen, so nothing was created");
});

test("interactive picker shows org IDs when two organizations share a name", async () => {
  const root = reactApp();
  const orgA: FakeOrg = { ...FOUNDER_UNLIMITED, id: "org_dup_1", name: "Acme" };
  const orgB: FakeOrg = { ...FREE_OPEN, id: "org_dup_2", name: "Acme", home: false };
  const { calls, fetchFn } = orgCloud({ orgs: [orgA, orgB] });
  const prompts: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: () => {},
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "2";
    },
  });
  expect(code).toBe(0);
  expect(prompts[0]).toContain("1. Acme (org_dup_1) — Founder (unlimited)");
  expect(prompts[0]).toContain("2. Acme (org_dup_2) — Free (0/1 used)");
  expect(calls.find((call) => call.path === "projects:create")?.args.organizationId).toBe("org_dup_2");
});

test("--org matches by ID, optional slug, and case-insensitive name, and rejects missing or ambiguous matches", async () => {
  const withSlug = [
    { id: "org_1", name: "Acme Corp", slug: "acme-corp", role: "admin" as const, plan: "Founder", home: false, projects: { used: 0, max: null } },
    { id: "org_2", name: "Beta Team", slug: "beta", role: "member" as const, plan: "Free", home: true, projects: { used: 0, max: 1 } },
  ];
  expect(resolveOrganization(withSlug, "org_2")).toMatchObject({ status: "matched", organization: { id: "org_2" } });
  expect(resolveOrganization(withSlug, "ACME-CORP")).toMatchObject({ status: "matched", organization: { id: "org_1" } });
  expect(resolveOrganization(withSlug, "  beta team  ")).toMatchObject({ status: "matched", organization: { id: "org_2" } });
  expect(resolveOrganization(withSlug, "missing")).toEqual({ status: "not-found" });

  // End-to-end case-insensitive name match in non-interactive mode.
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] });
  const out: string[] = [];
  const ok = await runCli(["init", "--remote", "--org", "acme corp"], {
    cwd: root,
    print: (line) => void out.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(ok).toBe(0);
  expect(calls.find((call) => call.path === "projects:create")?.args.organizationId).toBe("org_founder");
  expect(out.join("\n")).toContain('in "Acme Corp"');

  // Not found lists available orgs with IDs, names, and plan/slot status.
  const notFoundOut: string[] = [];
  const notFoundCloud = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] });
  const notFound = await runCli(["init", "--remote", "--org", "Unknown Org"], {
    cwd: reactApp(),
    print: (line) => void notFoundOut.push(line),
    fetchFn: notFoundCloud.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(notFound).toBe(1);
  expect(notFoundCloud.calls.some((call) => call.path === "projects:create")).toBe(false);
  const notFoundText = notFoundOut.join("\n");
  expect(notFoundText).toContain('No organization matches "Unknown Org"');
  expect(notFoundText).toContain("Acme Corp (org_founder) — Founder (unlimited)");
  expect(notFoundText).toContain("Noah's organization (org_free_full) — Free (1/1 — full)");
  expect(notFoundText).toContain("npx critiqs init --org org_founder");

  // Ambiguous name lists matching orgs with IDs so the user can disambiguate.
  const dupA: FakeOrg = { ...FOUNDER_UNLIMITED, id: "org_a", name: "Acme" };
  const dupB: FakeOrg = { ...FREE_OPEN, id: "org_b", name: "acme", home: false };
  const ambigOut: string[] = [];
  const ambigCloud = orgCloud({ orgs: [dupA, dupB] });
  const ambig = await runCli(["init", "--remote", "--org", "ACME"], {
    cwd: reactApp(),
    print: (line) => void ambigOut.push(line),
    fetchFn: ambigCloud.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(ambig).toBe(1);
  expect(ambigCloud.calls.some((call) => call.path === "projects:create")).toBe(false);
  const ambigText = ambigOut.join("\n");
  expect(ambigText).toContain('"ACME" matches 2 organizations');
  expect(ambigText).toContain("Acme (org_a) — Founder (unlimited)");
  expect(ambigText).toContain("acme (org_b) — Free (0/1 used)");
  expect(ambigText).toContain("npx critiqs init --org org_a");
});

test("non-interactive mode with 2+ orgs and no --org fails clearly instead of defaulting to home org", async () => {
  const root = reactApp();
  const original = mainSource(root);
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] });
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(1);
  expect(calls.some((call) => call.path === "projects:create")).toBe(false);
  expect(mainSource(root)).toBe(original);
  const text = output.join("\n");
  expect(text).toContain("You belong to 2 organizations. Pass --org <name-or-id>");
  expect(text).toContain("Acme Corp (org_founder) — Founder (unlimited)");
  expect(text).toContain("Noah's organization (org_free_full) — Free (1/1 — full)");
  expect(text).toContain("npx critiqs init --org org_founder");

  // --json mode is always non-interactive and reports the error as JSON.
  const jsonOut: string[] = [];
  const jsonCode = await runCli(["init", "--remote", "--json"], {
    cwd: reactApp(),
    print: (line) => void jsonOut.push(line),
    fetchFn: orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] }).fetchFn,
    sleep: noWait,
    ask: async () => "1",
  });
  expect(jsonCode).toBe(1);
  const parsed = JSON.parse(jsonOut.join("\n"));
  expect(parsed.ok).toBe(false);
  expect(parsed.error).toContain("You belong to 2 organizations");
});

test("Free project limit recovery: interactive mode switches to another org with open slots", async () => {
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] });
  const prompts: string[] = [];
  // First picks #2 (Noah's organization — Free 1/1 full), then picks #1 (Acme Corp — Founder unlimited) on recovery.
  const answers = ["2", "1"];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return answers.shift() ?? "";
    },
  });
  expect(code).toBe(0);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('"Noah\'s organization" has reached its Free plan project limit (1/1 — full).');
  expect(prompts[1]).toContain("Switch to an organization with open project slots?");
  expect(prompts[1]).toContain("1. Acme Corp — Founder (unlimited)");
  expect(prompts[1]).not.toContain("Noah's organization — Free");
  const createCalls = calls.filter((call) => call.path === "projects:create");
  expect(createCalls.map((call) => call.args.organizationId)).toEqual(["org_free_full", "org_founder"]);
  expect(output.join("\n")).toContain('Created "billing"');
  expect(output.join("\n")).toContain('in "Acme Corp"');
});

test("Free project limit recovery: interactive mode when no orgs have open slots prints honest next step", async () => {
  const root = reactApp();
  const { calls, fetchFn } = orgCloud({ orgs: [FREE_FULL], billing: false });
  const prompts: string[] = [];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: root,
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code).toBe(1);
  expect(prompts).toEqual([]);
  expect(calls.filter((call) => call.path === "projects:create")).toHaveLength(1);
  const text = output.join("\n");
  expect(text).toContain('"Noah\'s organization" has reached its Free plan project limit (1/1 — full).');
  expect(text).toContain("https://critiqs.app/projects");
  expect(text).toContain("Self-serve plan upgrades aren't live yet.");
  expect(text).not.toContain("Plan and billing");
});

test("Free project limit recovery: interactive mode when 2+ orgs are all full notes none have room", async () => {
  const secondFull: FakeOrg = { ...FREE_FULL, id: "org_free_2", name: "Side Project", home: false };
  const { fetchFn } = orgCloud({ orgs: [FREE_FULL, secondFull], billing: false });
  const prompts: string[] = [];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code).toBe(1);
  // Only the initial org picker ran; no recovery prompt when no other org has room.
  expect(prompts).toHaveLength(1);
  const text = output.join("\n");
  expect(text).toContain("None of your other organizations have open project slots.");
  expect(text).toContain("https://critiqs.app/projects");
  expect(text).toContain("Self-serve plan upgrades aren't live yet.");
});

test("Free project limit recovery: non-interactive mode lists open-slot orgs with --org hint and honest next step", async () => {
  const { fetchFn } = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED, PLUS_PARTIAL], billing: false });
  const output: string[] = [];
  const code = await runCli(["init", "--remote", "--org", "Noah's organization"], {
    cwd: reactApp(),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(1);
  const text = output.join("\n");
  expect(text).toContain('"Noah\'s organization" has reached its Free plan project limit (1/1 — full). No project was created.');
  expect(text).toContain("Organizations with open project slots:");
  expect(text).toContain("Acme Corp (org_founder) — Founder (unlimited)");
  expect(text).toContain("Design Studio (org_plus) — Plus (2/10 used)");
  expect(text).toContain("Retry with: npx critiqs init --org org_founder");
  expect(text).toContain("https://critiqs.app/projects");
  expect(text).toContain("Self-serve plan upgrades aren't live yet.");
});

test("Free project limit copy mentions Plan and billing only when deployment enables billing", async () => {
  const { fetchFn } = orgCloud({ orgs: [FREE_FULL], billing: true });
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(1);
  const text = output.join("\n");
  expect(text).toContain("Plan and billing");
  expect(text).not.toContain("aren't live yet");
});

test("concurrent race to limit reports full slots accurately and still offers another open org", async () => {
  const racedOrg: FakeOrg = { ...FREE_OPEN, limitOnCreate: true };
  const { calls, fetchFn } = orgCloud({ orgs: [racedOrg, FOUNDER_UNLIMITED] });
  const prompts: string[] = [];
  const code = await runCli(["init", "--remote", "--org", "Personal"], {
    cwd: reactApp(),
    print: () => {},
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code).toBe(0);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("(1/1 — full)");
  expect(prompts[0]).not.toContain("0/1");
  expect(calls.filter((call) => call.path === "projects:create").map((call) => call.args.organizationId)).toEqual(["org_free_open", "org_founder"]);
});

test("project reuse respects the chosen organization and works even when that org is at its limit", async () => {
  // Project "billing" exists in Personal (full), NOT in Acme Corp.
  const personalProject: FakeProject = {
    _id: EXISTING,
    name: "billing",
    reviewUrl: null,
    organization: { id: "org_free_full", name: "Noah's organization", role: "admin" },
  };
  // Choosing Acme Corp creates a new project in Acme Corp instead of hijacking Personal's project.
  const createInAcme = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED], mine: [personalProject] });
  const root1 = reactApp("billing");
  const code1 = await runCli(["init", "--remote", "--org", "Acme Corp"], {
    cwd: root1,
    print: () => {},
    fetchFn: createInAcme.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code1).toBe(0);
  expect(createInAcme.calls.find((call) => call.path === "projects:create")?.args.organizationId).toBe("org_founder");
  expect(mainSource(root1)).toContain(`projectId="${PROJECT}"`);

  // Choosing Personal reuses the existing project without hitting the Free 1/1 limit.
  const reuseInPersonal = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED], mine: [personalProject] });
  const root2 = reactApp("billing");
  const out2: string[] = [];
  const code2 = await runCli(["init", "--remote", "--org", "Noah's organization"], {
    cwd: root2,
    print: (line) => void out2.push(line),
    fetchFn: reuseInPersonal.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code2).toBe(0);
  expect(reuseInPersonal.calls.some((call) => call.path === "projects:create")).toBe(false);
  expect(mainSource(root2)).toContain(`projectId="${EXISTING}"`);
  expect(out2.join("\n")).toContain('Reusing your project "billing"');
  expect(out2.join("\n")).toContain('in "Noah\'s organization"');
});

test("failed organization lookup never falls back to creating in the home org; failed usage still succeeds", async () => {
  const failed = orgCloud({ orgs: [FREE_OPEN], failOrgsMine: true });
  const setupFail = await beginSetup({ root: reactApp(), signIn: "remote", fetchFn: failed.fetchFn, sleep: noWait });
  if (setupFail.connected !== undefined) throw new Error("Expected sign-in");
  await expect(setupFail.finish()).rejects.toThrow("Couldn't load your organizations");
  expect(failed.calls.some((call) => call.path === "projects:create")).toBe(false);

  // Usage error falls back to plain plan name without failing setup.
  const noUsageOrg: FakeOrg = { ...FOUNDER_UNLIMITED, usageError: true };
  const fallback = orgCloud({ orgs: [noUsageOrg, FREE_OPEN] });
  const prompts: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: () => {},
    fetchFn: fallback.fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code).toBe(0);
  expect(prompts[0]).toContain("1. Acme Corp — Founder\n");
});

test("older backend without organization support rejects --org before sign-in", async () => {
  const { calls, fetchFn } = orgCloud({ organizationsSupported: false });
  await expect(beginSetup({ root: reactApp(), org: "Acme Corp", signIn: "remote", fetchFn, sleep: noWait })).rejects.toThrow(
    "doesn't support choosing an organization",
  );
  expect(calls).toEqual([]);
});

test("MCP critiqs_setup_start accepts org and refuses ambiguous multi-org runs without org", async () => {
  const multi = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED] });
  const tools = createTools({ cwd: reactApp(), env: {}, open: () => {}, fetchFn: multi.fetchFn, sleep: noWait });
  await tools.call("critiqs_setup_start", { signIn: "remote" });
  const failed = await tools.call("critiqs_setup_finish", { waitSeconds: 5 });
  expect(failed.isError).toBe(true);
  expect(failed.content[0]!.text).toContain("You belong to 2 organizations");

  await tools.call("critiqs_setup_start", { signIn: "remote", org: "Acme Corp" });
  const done = await tools.call("critiqs_setup_finish", { waitSeconds: 5 });
  expect(done.isError).toBeUndefined();
  expect(done.content[0]!.text).toContain('in "Acme Corp"');
  expect((done as any).structuredContent.organization).toEqual({ id: "org_founder", name: "Acme Corp" });
  tools.close();
});

test("interactive limit recovery cancel prints open-slot --org hint and honest next step", async () => {
  const { fetchFn } = orgCloud({ orgs: [FREE_FULL, FOUNDER_UNLIMITED], billing: false });
  const output: string[] = [];
  const code = await runCli(["init", "--remote", "--org", "Noah's organization"], {
    cwd: reactApp(),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async () => "",
  });
  expect(code).toBe(1);
  const text = output.join("\n");
  expect(text).toContain("Retry with: npx critiqs init --org org_founder");
  expect(text).toContain("https://critiqs.app/projects");
  expect(text).toContain("Self-serve plan upgrades aren't live yet.");
});

test("member (non-admin) hitting project limit gets member-appropriate next step", async () => {
  const memberFull: FakeOrg = { ...FREE_FULL, role: "member", name: "Shared Free Org" };
  const { fetchFn } = orgCloud({ orgs: [memberFull], billing: false });
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(1);
  const text = output.join("\n");
  expect(text).toContain('ask an admin of "Shared Free Org" to free a slot');
  expect(text).toContain("https://critiqs.app/projects");
  expect(text).toContain("Self-serve plan upgrades aren't live yet.");
});

test("deployment without plans (plan: null) skips organizations:usage and creates in selected org", async () => {
  const selfOrgA: FakeOrg = { id: "org_sh_1", name: "Core Team", role: "admin", plan: null, home: true };
  const selfOrgB: FakeOrg = { id: "org_sh_2", name: "Mobile Team", role: "member", plan: null, home: false };
  const { calls, fetchFn } = orgCloud({ orgs: [selfOrgA, selfOrgB], website: null });
  const prompts: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: () => {},
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "2";
    },
  });
  expect(code).toBe(0);
  expect(calls.some((call) => call.path === "organizations:usage")).toBe(false);
  expect(prompts[0]).toContain("1. Core Team\n");
  expect(prompts[0]).toContain("2. Mobile Team\n");
  expect(calls.find((call) => call.path === "projects:create")?.args.organizationId).toBe("org_sh_2");
});

test("invited user with 1 full non-home Free org and no personal org recovers to a new personal org (non-interactive & interactive)", async () => {
  const invitedTeamFull: FakeOrg = { ...FREE_FULL, id: "org_team_full", name: "Team", role: "member", home: false };
  const newPersonal: FakeOrg = { ...FREE_OPEN, id: "org_personal_new", name: "Noah's organization", role: "admin", home: true };

  // Non-interactive without --org (Probe A): falls back to creating a new personal organization.
  const nonInteractive = orgCloud({
    orgs: [invitedTeamFull],
    orgsAfterCreate: [invitedTeamFull, newPersonal],
  });
  const out1: string[] = [];
  const code1 = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: (line) => void out1.push(line),
    fetchFn: nonInteractive.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code1).toBe(0);
  const createCalls1 = nonInteractive.calls.filter((call) => call.path === "projects:create");
  expect(createCalls1.map((call) => call.args.organizationId)).toEqual(["org_team_full", undefined]);
  const text1 = out1.join("\n");
  expect(text1).toContain('"Team" has reached its Free plan project limit (1/1 — full). Creating the project in a new personal organization instead…');
  expect(text1).toContain(`Created "billing" (${PROJECT}) in "Noah's organization" on Critiqs Cloud.`);

  // Non-interactive WITH explicit --org "Team": honors explicit --org and tells user how to create a new personal org.
  const explicitOrg = orgCloud({ orgs: [invitedTeamFull] });
  const out2: string[] = [];
  const code2 = await runCli(["init", "--remote", "--org", "Team"], {
    cwd: reactApp(),
    print: (line) => void out2.push(line),
    fetchFn: explicitOrg.fetchFn,
    sleep: noWait,
    ask: null,
  });
  expect(code2).toBe(1);
  expect(explicitOrg.calls.filter((call) => call.path === "projects:create")).toHaveLength(1);
  expect(out2.join("\n")).toContain("Run init without --org to create a new personal organization instead.");

  // Interactive without --org: prompts to switch to New personal organization.
  const interactive = orgCloud({
    orgs: [invitedTeamFull],
    orgsAfterCreate: [invitedTeamFull, newPersonal],
  });
  const prompts: string[] = [];
  const out3: string[] = [];
  const code3 = await runCli(["init", "--remote"], {
    cwd: reactApp(),
    print: (line) => void out3.push(line),
    fetchFn: interactive.fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "1";
    },
  });
  expect(code3).toBe(0);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("1. New personal organization — Free (0/1 used)");
  expect(interactive.calls.filter((call) => call.path === "projects:create").map((call) => call.args.organizationId)).toEqual([
    "org_team_full",
    undefined,
  ]);
  expect(out3.join("\n")).toContain('in "Noah\'s organization"');
});

test("invited user with 2 non-home orgs and no personal org can choose New personal organization in the picker", async () => {
  const teamA: FakeOrg = { ...FOUNDER_UNLIMITED, id: "org_team_a", name: "Team A", home: false };
  const teamB: FakeOrg = { ...FREE_FULL, id: "org_team_b", name: "Team B", home: false };
  const newPersonal: FakeOrg = { ...FREE_OPEN, id: "org_personal_new", name: "Noah's organization", home: true };
  // Even if Team A has a project with the same name, choosing New personal organization must create a new project, not reuse Team A's.
  const teamProject: FakeProject = { _id: EXISTING, name: "billing", reviewUrl: null, organization: { id: "org_team_a", name: "Team A", role: "admin" } };
  const { calls, fetchFn } = orgCloud({
    orgs: [teamA, teamB],
    orgsAfterCreate: [teamA, teamB, newPersonal],
    mine: [teamProject],
  });
  const prompts: string[] = [];
  const output: string[] = [];
  const code = await runCli(["init", "--remote"], {
    cwd: reactApp("billing"),
    print: (line) => void output.push(line),
    fetchFn,
    sleep: noWait,
    ask: async (question) => {
      prompts.push(question);
      return "3";
    },
  });
  expect(code).toBe(0);
  expect(prompts[0]).toContain("1. Team A — Founder (unlimited)");
  expect(prompts[0]).toContain("2. Team B — Free (1/1 — full)");
  expect(prompts[0]).toContain("3. New personal organization — Free (0/1 used)");
  expect(calls.find((call) => call.path === "projects:create")?.args).toEqual({ name: "billing", reviewUrl: null });
  expect(output.join("\n")).toContain(`Created "billing" (${PROJECT}) in "Noah's organization" on Critiqs Cloud.`);
});

test("limit copy avoids contradictory upgrade text on backends without org support or website", async () => {
  const noWebsiteCloud = orgCloud({ orgs: [FREE_FULL], billing: false, website: null });
  const out: string[] = [];
  const code = await runCli(["init", "--remote", "--backend", "https://custom.convex.cloud"], {
    cwd: reactApp(),
    print: (line) => void out.push(line),
    fetchFn: (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/critiqs/config")) {
        return Response.json({ signInUrl: "https://custom.convex.site", protocol: 5, deviceSignIn: true, organizations: true, organizationMembers: true });
      }
      if (url.endsWith("/auth/device/token")) {
        return Response.json({
          accessToken: "access",
          expiresAt: Date.now() + 60_000,
          reviewer: { name: "Noah", email: "noah@example.com" },
          backend: "https://custom.convex.cloud",
          site: "https://custom.convex.site",
        });
      }
      return noWebsiteCloud.fetchFn(url, init);
    }) as unknown as typeof fetch,
    sleep: noWait,
    ask: null,
  });
  expect(code).toBe(1);
  const text = out.join("\n");
  expect(text).toContain("ask your deployment's operator about plan limits");
  expect(text).not.toContain("aren't live yet");
  expect(text).not.toContain("can upgrade the plan");
});
