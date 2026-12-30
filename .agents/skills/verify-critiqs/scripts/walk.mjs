// Browser walks for one verify-critiqs instance. Run through walk.sh, which sets Node 24 and the tools path.
//   walk.sh --data DIR --feature onboarding|comment|access|project-invites|workspace|all --out DIR
// Each step saves a screenshot to OUT and a line to OUT/results.json: { step, ok, file, shown }.
// Exit code 1 when any step fails. Steps assert on visible text, never on rendered elements themselves.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FEATURES = ["onboarding", "comment", "access", "project-invites", "workspace"];
const usage = "usage: walk.sh --data DIR --feature onboarding|comment|access|project-invites|workspace|all --out DIR";
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i += 2) {
  const [flag, value] = [argv[i], argv[i + 1]];
  if (!["--data", "--feature", "--out"].includes(flag) || value === undefined) {
    console.error(`${flag} ${value === undefined ? "needs a value" : "is not an option"}\n${usage}`);
    process.exit(2);
  }
  args[flag.slice(2)] = value;
}
const { data: DATA, feature: FEATURE = "all", out: OUT } = args;
if (!DATA || !OUT || !(FEATURE === "all" || FEATURES.includes(FEATURE))) {
  console.error(usage);
  process.exit(2);
}
// stack.sh writes NAME=value lines with shell quoting; it only quotes values with spaces or symbols.
const env = Object.fromEntries(readFileSync(join(DATA, "stack.env"), "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
if (Object.values(env).some((value) => /[\\'"$ ]/.test(value))) throw new Error(`keep the data folder path free of spaces and quotes: ${DATA}`);
const WEB = `http://127.0.0.1:${env.WEB_PORT}`;
const PILOT = `http://127.0.0.1:${env.PILOT_PORT}`;
const BACKEND = join(env.CHECKOUT, "packages/backend");
const { chromium } = await import(join(process.env.VERIFY_CRITIQS_TOOLS, "node_modules/playwright-core/index.mjs"));
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = Date.now().toString(36);
const results = [];
let shotNumber = 0;
const convexData = (table) =>
  execFileSync("bunx", ["convex", "data", table, "--format", "jsonl", "--limit", "200"], { cwd: BACKEND, encoding: "utf8", env: process.env })
    .split("\n").filter(Boolean).map((line) => JSON.parse(line));
const has = async (locator) => (await locator.count().catch(() => 0)) > 0;

/** Visible text, including the widget's shadow root. */
const textOf = (page) =>
  page.evaluate(() => {
    const parts = [document.body.innerText];
    const walk = (node) => {
      for (const el of node.querySelectorAll("*")) if (el.shadowRoot) {
        for (const child of el.shadowRoot.children) if (child.tagName !== "STYLE" && child.innerText) parts.push(child.innerText);
        walk(el.shadowRoot);
      }
    };
    walk(document);
    return parts.join("\n").replace(/\s+/g, " ").trim();
  });

async function shot(page, name) {
  await sleep(600);
  const file = `${String(++shotNumber).padStart(2, "0")}-${name}.png`;
  await page.screenshot({ path: join(OUT, file), fullPage: false });
  return file;
}

async function step(name, page, body) {
  try {
    const shown = await body();
    results.push({ step: name, ok: true, file: page ? await shot(page, name) : null, shown });
    console.log(`ok   ${name}: ${JSON.stringify(shown).slice(0, 200)}`);
    return shown;
  } catch (error) {
    results.push({ step: name, ok: false, file: page && !page.isClosed() ? await shot(page, `${name}-failed`).catch(() => null) : null, shown: String(error.message ?? error).slice(0, 400) });
    console.log(`FAIL ${name}: ${error.message ?? error}`);
    throw error;
  }
}

/** Finishes the backend's sign-in window: email, the development code shown on screen, a name, then allow. */
async function signInWindow(pop, email, name) {
  await pop.waitForLoadState("load").catch(() => {});
  const done = new Set();
  for (let i = 0; i < 60 && !pop.isClosed(); i++) {
    await sleep(500);
    if (pop.isClosed()) break;
    const text = await textOf(pop).catch(() => "");
    if (!done.has("email") && (await has(pop.locator("input[name=email]:visible")))) {
      done.add("email");
      await pop.locator("input[name=email]").fill(email);
      await pop.getByRole("button", { name: /Send code/ }).click().catch(() => {});
    } else if (!done.has("code") && (await has(pop.locator("input[name=code]:visible")))) {
      const code = (text.match(/Development code:\s*(\d{6})/) ?? [])[1];
      if (!code) continue;
      done.add("code");
      await pop.locator("input[name=code]").fill(code);
      await pop.locator("input[name=code]").press("Enter").catch(() => {});
    } else if (!done.has("name") && (await has(pop.locator("input[name=name]:visible")))) {
      done.add("name");
      await pop.locator("input[name=name]").fill(name);
      await pop.locator("input[name=name]").press("Enter").catch(() => {});
    } else {
      const allow = pop.getByRole("button", { name: /^(Allow this site|Allow|Continue|Approve)/ });
      if (await has(allow)) await allow.first().click().catch(() => {});
    }
  }
  if (!pop.isClosed()) throw new Error(`sign-in window stayed open: ${(await textOf(pop).catch(() => "")).slice(0, 200)}`);
}

async function signInThrough(context, click, email, name) {
  const popup = context.waitForEvent("page", { timeout: 15_000 });
  await click();
  const window = await popup;
  try {
    await signInWindow(window, email, name);
  } finally {
    // Keep the development sign-in code out of the saved recording.
    if (window.video()) {
      if (!window.isClosed()) await window.close();
      await window.video().delete();
    }
  }
}

async function onboarding(context) {
  const page = await context.newPage();
  const email = `owner-${run}@walk.example`;
  await step("onboarding-address", page, async () => {
    await page.goto(`${WEB}/start`);
    await page.getByText("What should your team review?").waitFor({ timeout: 30_000 });
    await page.getByLabel("Prototype link").fill(`https://prototype-${run}.example`);
    return { heading: "What should your team review?" };
  });
  await step("onboarding-sign-in", page, async () => {
    // Continue opens the sign-in window itself; "Sign in with email" shows only when that window was blocked.
    const popup = context.waitForEvent("page", { timeout: 15_000 }).catch(() => null);
    await page.getByRole("button", { name: "Continue" }).click();
    let pop = await popup;
    if (!pop) {
      const again = context.waitForEvent("page", { timeout: 15_000 });
      await page.getByRole("button", { name: "Sign in with email" }).click();
      pop = await again;
    }
    await signInWindow(pop, email, "Walk Owner");
    await page.getByText("Who will add Critiqs to it?").waitFor({ timeout: 30_000 });
    return { signedInAs: email };
  });
  return step("onboarding-project-created", page, async () => {
    await page.getByRole("button", { name: /I will/ }).click();
    await page.getByText("Add Critiqs to your prototype").waitFor({ timeout: 30_000 });
    const projectId = (await textOf(page)).match(/npx critiqs init (\w+)/)?.[1];
    if (!projectId) throw new Error("the setup screen shows no `npx critiqs init <project ID>` command");
    const project = convexData("projects").find((row) => row._id === projectId);
    if (!project) throw new Error(`the command names project ${projectId}, which isn't saved`);
    if (!JSON.stringify(project).includes(`prototype-${run}.example`)) throw new Error(`project ${projectId} doesn't carry this run's address`);
    return { command: `npx critiqs init ${projectId}`, projectSaved: projectId };
  });
}

async function comment(context) {
  const page = await context.newPage();
  const widget = page.locator("critiq-root, critiqs-root");
  const email = `reviewer-${run}@walk.example`;
  await step("widget-sign-in", page, async () => {
    await page.goto(PILOT);
    await widget.locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await signInThrough(context, () => widget.getByRole("button", { name: "Sign in" }).first().click(), email, "Walk Reviewer");
    await widget.getByRole("button", { name: /Signed in as/ }).waitFor({ timeout: 30_000 });
    return { signedInAs: email };
  });
  await step("widget-project-created", page, async () => {
    await widget.getByRole("button", { name: "Set up Critiqs" }).first().click();
    await widget.getByLabel("Project name").fill(`Walk ${run}`);
    await widget.getByRole("button", { name: "Use this page" }).click().catch(() => {});
    await widget.getByRole("button", { name: "Create project" }).click();
    await widget.getByText("Project created").waitFor({ timeout: 30_000 });
    await widget.getByRole("button", { name: "Start commenting" }).click().catch(() => {});
    return { project: `Walk ${run}` };
  });
  const words = `Walk comment ${run}: this heading should be shorter.`;
  await step("widget-comment-posted", page, async () => {
    if (!(await has(widget.locator(".mode-hint")))) await widget.getByRole("button", { name: "Comment mode" }).click();
    const target = page.locator("h1, h2").first();
    const box = await target.boundingBox();
    if (!box) throw new Error("the sample app shows no heading to comment on");
    await page.mouse.move(box.x + 4, box.y + 4, { steps: 4 });
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.type(words, { delay: 3 });
    await widget.getByRole("button", { name: "Comment", exact: true }).click();
    await widget.locator(".thread-window").waitFor({ timeout: 30_000 });
    if (!(await textOf(page)).includes(words)) throw new Error("the thread window doesn't show the comment");
    return { comment: words };
  });
  const web = await context.newPage();
  return step("thread-page", web, async () => {
    // A comment's words are in `messages`; the thread page's key is on its `threads` row.
    const message = convexData("messages").find((row) => row.body === words);
    if (!message) throw new Error("the comment wasn't saved as a message");
    const thread = convexData("threads").find((row) => row._id === message.threadId);
    if (!thread?.pageKey) throw new Error(`thread ${message.threadId} has no page key`);
    await web.goto(`${WEB}/t/${thread.pageKey}`);
    for (let i = 0; i < 40 && !(await textOf(web)).includes(words); i++) {
      const signIn = web.getByRole("button", { name: /Sign in/ });
      if (await has(signIn)) await signInThrough(context, () => signIn.first().click(), email, "Walk Reviewer").catch(() => {});
      await sleep(500);
    }
    if (!(await textOf(web)).includes(words)) throw new Error(`thread page /t/${thread.pageKey} doesn't show the comment`);
    return { url: `/t/${thread.pageKey}` };
  });
}

/**
 * Who has access in the project panel, with three people in their own browsers: the owner sets up a project on
 * the sample app and adds a second person, who signs in there and becomes a member; the owner allows only
 * people added there, so a third person is refused; the owner removes the second person, who is refused too.
 * Each person opens the project as a browser that had it open before: the owner's remembered project.
 */
async function access(context) {
  const browser = context.browser();
  const owner = { email: `owner-${run}@walk.example`, name: "Olive Owner" };
  const second = { email: `second-${run}@walk.example`, name: "Sasha Second" };
  const third = { email: `third-${run}@walk.example`, name: "Theo Third" };
  const page = await context.newPage();
  const widgetOf = (tab) => tab.locator("critiq-root, critiqs-root");
  const cardOf = (tab) => widgetOf(tab).locator('section[aria-label="Who has access"]');
  const card = cardOf(page);
  const lines = async (tab) =>
    cardOf(tab).locator("ul.people > li .who").allInnerTexts().then((all) => all.map((line) => line.replace(/\s+/g, " ").trim()));
  const openProjectPanel = async (tab) => {
    const widget = widgetOf(tab);
    await widget.getByRole("button", { name: "Browse mode" }).click();
    if (!(await has(widget.locator('aside[aria-label="Critiqs project"]')))) await widget.getByRole("button", { name: /^Project/ }).click();
    await cardOf(tab).waitFor({ timeout: 30_000 });
  };
  const until = async (what, check, ms = 30_000) => {
    for (const started = Date.now(); Date.now() - started < ms; await sleep(300)) if (await check().catch(() => false)) return;
    throw new Error(`timed out waiting for ${what}`);
  };
  let projectId = null;
  let remembered = null;

  await step("access-owner-card", page, async () => {
    const widget = widgetOf(page);
    await page.goto(PILOT);
    await widget.locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await signInThrough(context, () => widget.getByRole("button", { name: "Sign in" }).first().click(), owner.email, owner.name);
    await widget.getByRole("button", { name: "Set up Critiqs" }).first().click();
    await widget.getByLabel("Project name").fill(`Access ${run}`);
    await widget.getByRole("button", { name: "Use this page" }).click().catch(() => {});
    await widget.getByRole("button", { name: "Create project" }).click();
    await widget.getByText("Project created").waitFor({ timeout: 30_000 });
    await widget.getByRole("button", { name: "Start commenting" }).click().catch(() => {});
    remembered = await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith("critiqs:project:")) ?? null);
    if (remembered === null) throw new Error("the sample app remembered no project after setup");
    projectId = JSON.parse(remembered[1]);
    await openProjectPanel(page);
    // The card shows the people it knows at once and the organization's members once they load.
    await card.getByLabel("Add people").waitFor({ timeout: 15_000 });
    return { projectId, people: await lines(page) };
  });

  if (FEATURE === "project-invites") {
    const email = "alexandra.long-address+project-review@design-partners.example";
    const config = await (await fetch(`http://127.0.0.1:${env.SITE_PORT}/critiqs/config`)).json();
    const resend = card.getByRole("button", { name: /resend/i });
    const readInvite = () => convexData("projectInvites").find((row) => row.projectId === projectId && row.email === email);
    let original;
    await step("project-invite", page, async () => {
      // The widget's Add people field creates organization invitations.
      const user = convexData("users").find((row) => row.email === owner.email);
      const [issuer, subject] = user.tokenIdentifier.split("|");
      if (issuer !== `http://127.0.0.1:${env.SITE_PORT}`) throw new Error("expected the local sign-in service");
      const identity = { issuer, subject, name: owner.name, email: owner.email, email_verified: true };
      execFileSync("bunx", ["convex", "run", "projects:invite", JSON.stringify({ projectId, email }), "--identity", JSON.stringify(identity)],
        { cwd: BACKEND, encoding: "utf8" });
      original = readInvite();
      if (!original) throw new Error("the project invite wasn't saved");
      if (config.projectInviteResend) await resend.waitFor({ timeout: 10000 });
      else if (await has(resend)) throw new Error("offered resend on an older server");
      return { email, resend: await has(resend) };
    });
    async function checkWidths(name, container, button) {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        for (const width of [1280, 768, 375, 320]) {
          await page.setViewportSize({ width, height: 860 });
          await button.scrollIntoViewIfNeeded();
          const overflow = await container.evaluate((el) => el.scrollWidth - el.clientWidth);
          const rect = await button.boundingBox();
          if (overflow > 0 || !rect || rect.x < 0 || rect.x + rect.width > width) throw new Error(`clipped invite at ${width}px`);
        }
        await step(`${name}-320-${colorScheme}`, page, async () => ({ widths: [320, 375, 768, 1280], overflow: 0 }));
      }
    }
    async function organizationDialog() {
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.emulateMedia({ colorScheme: "light" });
      const widget = widgetOf(page);
      const dialog = widget.getByRole("dialog", { name: "Organization", exact: true });
      const button = dialog.getByRole("button", { name: /resend/i });
      await step("project-invite-organization", page, async () => {
        await widget.getByRole("button", { name: /Signed in as/ }).click();
        await widget.getByText("Organization…", { exact: true }).click();
        await dialog.getByText("Members", { exact: true }).waitFor();
        if (config.projectInviteResend) await button.waitFor();
        else if (await has(button)) throw new Error("offered resend on an older server");
        return { resend: await has(button) };
      });
      if (config.projectInviteResend) await checkWidths("project-invite-organization", dialog, button);
    }
    if (!config.projectInviteResend) return organizationDialog();
    await step("project-invite-renewed", page, async () => {
      await resend.focus();
      await page.keyboard.press("Enter");
      await until("renewed deadline", async () => readInvite().expiresAt > original.expiresAt);
      await sleep(900);
      const confirmation = await card.locator('[role="status"]').allInnerTexts();
      if (!confirmation.length) throw new Error("resend confirmation disappeared on refresh");
      return { confirmation };
    });
    await checkWidths("project-invite", card, resend);
    return organizationDialog();
  }

  // Another person's browser that had this project open before.
  const personPage = async (person) => {
    const other = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await other.addInitScript(([key, value]) => localStorage.setItem(key, value), remembered);
    const tab = await other.newPage();
    const widget = widgetOf(tab);
    await tab.goto(PILOT);
    await widget.locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await signInThrough(other, () => widget.getByRole("button", { name: "Sign in" }).first().click(), person.email, person.name);
    await widget.getByRole("button", { name: /Signed in as/ }).waitFor({ timeout: 30_000 });
    return tab;
  };

  await step("access-owner-adds-second", page, async () => {
    const field = card.getByLabel("Add people");
    await field.fill(second.email);
    await field.press("Enter");
    await until("the Invited row", async () => (await lines(page)).includes(`${second.email} · Invited`));
    const invite = convexData("invites").find((row) => row.email === second.email);
    if (!invite) throw new Error("no invite saved for the second person");
    return { people: await lines(page), message: await card.locator('[role="status"], [role="alert"]').allInnerTexts(), field: await field.inputValue() };
  });

  const secondPage = await personPage(second);
  await step("access-second-is-member", secondPage, async () => {
    await openProjectPanel(secondPage);
    const membership = convexData("memberships").filter((row) => convexData("users").find((user) => user._id === row.userId)?.email === second.email);
    if (membership.length !== 1) throw new Error(`the second person has ${membership.length} memberships`);
    await until("the owner's list to show the second person as a member", async () => (await lines(page)).includes(second.name));
    return { secondSees: await lines(secondPage), secondText: (await cardOf(secondPage).innerText()).replace(/\s+/g, " "), ownerSees: await lines(page) };
  });
  await step("access-owner-sees-member", page, async () => ({ ownerSees: await lines(page) }));
  // The narrowest sidebar, with a member to remove.
  await step("access-narrowest-sidebar", page, async () => {
    await page.evaluate(() => localStorage.setItem("critiqs:sidebar-width", "300"));
    await page.reload();
    await widgetOf(page).locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await openProjectPanel(page);
    await card.getByRole("button", { name: `Remove ${second.name}`, exact: true }).waitFor({ timeout: 15_000 });
    const width = await widgetOf(page).locator('aside[aria-label="Critiqs project"]').evaluate((aside) => Math.round(aside.getBoundingClientRect().width));
    const overflow = await card.evaluate((section) => section.scrollWidth - section.clientWidth);
    if (overflow > 0) throw new Error(`the card overflows its width by ${overflow}px`);
    return { sidebarWidth: width, overflow, people: await lines(page) };
  });

  await step("access-owner-only-people-added", page, async () => {
    // Back to the sidebar's usual width.
    await page.evaluate(() => localStorage.removeItem("critiqs:sidebar-width"));
    await page.reload();
    await widgetOf(page).locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await openProjectPanel(page);
    await card.getByRole("button", { name: /Who can comment/ }).waitFor({ timeout: 15_000 });
    await until("the default organization rule", async () => convexData("projects").find((row) => row._id === projectId)?.reviewAccess === "organization");
    await card.getByRole("button", { name: /Who can comment/ }).click();
    await widgetOf(page).getByRole("menuitemradio", { name: /Anyone who can reach the prototype/ }).click();
    await until("the anyone access rule", async () => convexData("projects").find((row) => row._id === projectId)?.reviewAccess === "anyone");
    await until("the sentence to switch to anyone", async () => (await card.innerText()).includes("Anyone who signs in while using this prototype"));
    await card.getByRole("button", { name: /Who can comment/ }).click();
    await widgetOf(page).getByRole("menuitemradio", { name: /Only people added here/ }).click();
    await until("the saved access rule", async () => convexData("projects").find((row) => row._id === projectId)?.reviewAccess === "organization");
    await until("the sentence to change", async () => (await card.innerText()).includes("Only people added here, the members of"));
    return { sentence: await card.locator(":scope > .note").first().innerText() };
  });

  const thirdPage = await personPage(third);
  await step("access-third-refused", thirdPage, async () => {
    await openProjectPanel(thirdPage).catch(() => {});
    const widget = widgetOf(thirdPage);
    await until("the refusal", async () => (await textOf(thirdPage)).includes("No access to this project"));
    return { shown: (await widget.locator(".empty").first().innerText()).replace(/\s+/g, " ") };
  });

  await step("access-owner-confirms-removal", page, async () => {
    await card.getByRole("button", { name: `Remove ${second.name}`, exact: true }).click();
    const confirm = card.getByRole("alertdialog");
    await confirm.waitFor();
    return { question: await confirm.innerText() };
  });
  await step("access-owner-removed-second", page, async () => {
    await card.getByRole("button", { name: /^Remove .* from / }).click();
    await until("the row to go", async () => !(await lines(page)).includes(second.name));
    return { ownerSees: await lines(page) };
  });

  await step("access-second-refused", secondPage, async () => {
    await secondPage.reload();
    await widgetOf(secondPage).locator("[role=toolbar]").first().waitFor({ timeout: 30_000 });
    await openProjectPanel(secondPage).catch(() => {});
    await until("the refusal", async () => (await textOf(secondPage)).includes("No access to this project"));
    return { shown: (await widgetOf(secondPage).locator(".empty").first().innerText()).replace(/\s+/g, " ") };
  });

}

/** Waits until the page's visible text (shadow roots included) has `words`. */
async function waitForText(page, words, timeout = 30_000) {
  for (let waited = 0; waited < timeout; waited += 500) {
    if ((await textOf(page).catch(() => "")).includes(words)) return;
    await sleep(500);
  }
  throw new Error(`the page never showed "${words}": ${(await textOf(page).catch(() => "")).slice(0, 200)}`);
}

async function workspace(context) {
  const page = await context.newPage();
  const email = `workspace-${run}@walk.example`;
  await step("workspace-sign-in", page, async () => {
    // /workspace, the page's first address, still opens Projects.
    await page.goto(`${WEB}/workspace`);
    await waitForText(page, "Sign in to see your projects and their comments.");
    await signInThrough(context, () => page.getByRole("button", { name: "Sign in with email" }).click(), email, "Walk Workspace");
    await waitForText(page, "No projects yet. Add your prototype's link to start.");
    return { signedInAs: email, shows: "No projects yet" };
  });
  await step("workspace-add-opens-setup", page, async () => {
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    await page.getByRole("dialog", { name: "Add a project" }).getByLabel("Prototype link").fill("https://example.com/");
    await page.getByRole("button", { name: "Add project", exact: true }).click();
    // Add project makes the project and opens its setup page, where Critiqs is installed; no review link is made.
    await page.waitForURL(/\/setup\/[^/]+$/, { timeout: 30_000 }).catch(async () => {
      throw new Error(`stayed on ${new URL(page.url()).pathname}: ${(await textOf(page)).slice(0, 200)}`);
    });
    return { url: "/setup/<project>" };
  });
  return step("workspace-project-row", page, async () => {
    await page.goto(`${WEB}/projects`);
    await waitForText(page, "No comments yet");
    const text = await textOf(page);
    for (const words of ["Projects", "example", "example.com", "No comments yet"]) if (!text.includes(words)) throw new Error(`the project row doesn't show "${words}": ${text.slice(0, 300)}`);
    // Open site opens the default site live, in a new tab with no referrer.
    const open = page.getByRole("link", { name: "Open example's site", exact: true });
    if ((await open.count()) !== 1) throw new Error("the row has no Open site link");
    const target = [await open.getAttribute("href"), await open.getAttribute("target"), await open.getAttribute("rel")];
    if (target[0] !== "https://example.com/" || target[1] !== "_blank" || target[2] !== "noopener noreferrer") throw new Error(`Open site goes elsewhere: ${target.join(" ")}`);
    // Critiqs isn't installed on example.com and the extension isn't known here: the setup dialog asks first.
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Comment on example.com" });
    await dialog.waitFor({ timeout: 10_000 });
    const actions = await dialog.locator("a").allTextContents();
    if (actions.join(", ") !== "Install on the site, Get the extension, Open site anyway") throw new Error(`the setup dialog offers: ${actions.join(", ")}`);
    await page.keyboard.press("Escape");
    // More holds, for an owner and in this order, Manage sites where the backend has live review links and
    // Change thumbnail… where it keeps custom thumbnails: never anything else, never empty.
    await page.getByRole("button", { name: "More actions for example" }).click();
    await page.getByRole("menuitem").first().waitFor({ timeout: 10_000 });
    const more = await page.getByRole("menuitem").allTextContents();
    if (!["Manage sites", "Change thumbnail…", "Manage sites, Change thumbnail…"].includes(more.join(", "))) throw new Error(`More offers: ${more.join(", ")}`);
    await page.keyboard.press("Escape");
    return { row: "example · example.com · No comments yet", openSite: target[0], dialog: actions, more };
  });
}

const browser = await chromium.launch({ executablePath: process.env.CRITIQS_CHROME, chromiumSandbox: false });
let failed = false;
try {
  for (const [name, walk] of [["onboarding", onboarding], ["comment", comment], ["access", access], ["workspace", workspace]]) {
    if (FEATURE === "project-invites" ? name !== "access" : FEATURE !== "all" && FEATURE !== name) continue;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      ...(FEATURE === "project-invites" ? { recordVideo: { dir: OUT, size: { width: 1280, height: 860 } } } : {}),
    });
    try {
      await walk(context);
    } catch {
      failed = true;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(OUT, "results.json"), JSON.stringify({ rev: env.REV_SHA, feature: FEATURE, results }, null, 2));
}
console.log(`${results.filter((r) => r.ok).length}/${results.length} steps passed; evidence in ${OUT}`);
process.exit(failed || results.length === 0 ? 1 : 0);
