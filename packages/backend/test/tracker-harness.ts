import { expect } from "bun:test";
import { type GithubStandIn, githubStandIn } from "@critiqs/server/github-standin";
import {
  JIRA_STANDIN_CLIENT_ID,
  JIRA_STANDIN_SECRET,
  type JiraStandIn,
  jiraStandIn,
} from "@critiqs/server/jira-standin";
import { api } from "../convex/_generated/api";
import { setup } from "./harness";
import { applyTestEnv } from "./review-harness";

export const TEST_TRACKER_ENCRYPTION_KEY = "operator-encryption-key-".padEnd(48, "x");
export const FAILED_CAPTURE = { status: "failed" as const, failureReason: "Blocked" };
export const TEST_GITHUB_WEBHOOK_SECRET = "github-webhook-secret";

type IdentityClient = ReturnType<ReturnType<typeof setup>["withIdentity"]>;

/**
 * State-isolated local HTTP server + stand-in Jira Cloud harness.
 * Each test file creates its own instance with `beforeAll`/`beforeEach`/`afterEach`/`afterAll`.
 */
export function createJiraStandInHarness(options: Parameters<typeof jiraStandIn>[0]) {
  let server: ReturnType<typeof Bun.serve> | null = null;
  let current: JiraStandIn | null = null;
  let restoreEnv: (() => void) | null = null;

  return {
    get jira(): JiraStandIn {
      if (current === null) throw new Error("Call reset() in beforeEach before accessing jira.");
      return current;
    },
    start() {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => current!.handle(request),
      });
    },
    stop() {
      server?.stop(true);
      server = null;
    },
    reset() {
      if (server === null) throw new Error("Call start() in beforeAll before reset().");
      const origin = `http://127.0.0.1:${server.port}`;
      current = jiraStandIn(options);
      restoreEnv?.();
      restoreEnv = applyTestEnv({
        CRITIQS_AI_ENCRYPTION_KEY: TEST_TRACKER_ENCRYPTION_KEY,
        CRITIQS_JIRA_API_URL: origin,
        CRITIQS_JIRA_AUTH_URL: origin,
        CRITIQS_JIRA_SITES_URL: origin,
        CONVEX_SITE_URL: "https://backend.example",
        CRITIQS_AUTH_ISSUER: "https://auth.example",
        CRITIQS_JIRA_CLIENT_ID: JIRA_STANDIN_CLIENT_ID,
        CRITIQS_JIRA_CLIENT_SECRET: JIRA_STANDIN_SECRET,
      });
      return current;
    },
    restore() {
      restoreEnv?.();
      restoreEnv = null;
    },
    /** Signs `who` in to Jira through the backend's window and the stand-in's consent page. */
    async connect(t: ReturnType<typeof setup>, who: IdentityClient, account = "557058:lee") {
      if (server === null || current === null) throw new Error("Jira harness is not started.");
      const started = await who.action(api.trackers.startSignIn, { tracker: "jira", site: "acme" });
      const start = await t.fetch("/trackers/jira/start", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ state: started.state, binding: started.binding }),
      });
      const cookie = (start.headers.get("Set-Cookie") ?? "").split(";")[0]!;
      const authorize = new URL(start.headers.get("Location")!);
      const accepted = await current.fetchFn(`http://127.0.0.1:${server.port}/authorize/allow`, {
        method: "POST",
        body: new URLSearchParams({
          redirect_uri: authorize.searchParams.get("redirect_uri")!,
          state: authorize.searchParams.get("state")!,
          account,
        }),
      });
      const back = new URL(accepted.headers.get("Location")!);
      expect(await (await t.fetch(`${back.pathname}${back.search}`, { headers: { Cookie: cookie } })).text()).toContain("Jira is connected");
    },
  };
}

/**
 * State-isolated local HTTP server + stand-in GitHub harness.
 */
export function createGithubStandInHarness(
  configure?: (github: GithubStandIn) => void,
  secret = TEST_GITHUB_WEBHOOK_SECRET,
) {
  let server: ReturnType<typeof Bun.serve> | null = null;
  let current: GithubStandIn | null = null;
  let restoreEnv: (() => void) | null = null;

  return {
    get github(): GithubStandIn {
      if (current === null) throw new Error("Call reset() in beforeEach before accessing github.");
      return current;
    },
    start() {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => current!.handle(request),
      });
    },
    stop() {
      server?.stop(true);
      server = null;
    },
    reset() {
      if (server === null) throw new Error("Call start() in beforeAll before reset().");
      const origin = `http://127.0.0.1:${server.port}`;
      current = githubStandIn(origin);
      configure?.(current);
      restoreEnv?.();
      restoreEnv = applyTestEnv({
        CRITIQS_AI_ENCRYPTION_KEY: TEST_TRACKER_ENCRYPTION_KEY,
        CRITIQS_GITHUB_API_URL: origin,
        CRITIQS_GITHUB_APP_URL: origin,
        CRITIQS_GITHUB_WEBHOOK_SECRET: secret,
        CONVEX_SITE_URL: "https://backend.example",
        CRITIQS_AUTH_ISSUER: "https://auth.example",
      });
      return current;
    },
    restore() {
      restoreEnv?.();
      restoreEnv = null;
    },
    deliverWebhook(t: ReturnType<typeof setup>, delivery: { body: string; headers: Record<string, string> }) {
      return t.fetch("/trackers/github/webhook", { method: "POST", headers: delivery.headers, body: delivery.body });
    },
  };
}
