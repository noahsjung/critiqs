/**
 * The app's pages: onboarding, the developer's setup page for a send's or
 * project's ID, a thread page for its page key, a review link's page for its
 * key, a project's sites for its owners, and the signed-in person's
 * projects.
 */
export type Route =
  | { page: "start" }
  | { page: "projects" }
  /** A project's insights: its comments and mockups, for the people who see it on the Projects page. */
  | { page: "project"; projectId: string }
  /** One of a project's mockups, its page copy shown with its changes. Its own path, as it alone gets the mockup viewer's headers (`MOCKUP_PATH` in vite.config.ts). */
  | { page: "mockup"; projectId: string; mockupId: string }
  | { page: "setup"; id: string }
  | { page: "thread"; key: string }
  | { page: "review"; key: string }
  | { page: "sites"; projectId: string }
  /** Allow Critiqs: how a site behind a bot wall lets review links in; for a project's origin when both are named (`?project=<id>&origin=<origin>`). */
  | { page: "allow-critiqs"; projectId: string | null; origin: string | null };

/** A review link's key: 26 base32 characters. Anything else opens nothing, the same as an unknown key. */
export const REVIEW_KEY = /^[a-z2-7]{26}$/;

/**
 * The page for a path. /t#<key> (and legacy /t/<key>) is a thread page, /setup/<id> a setup page,
 * /r/<key> a review link, /sites/<project ID> a project's sites (also at
 * /review-links/<project ID>, its first address),
 * /allow-critiqs how to let review links past a firewall, /projects the
 * person's projects (also at /workspace, its first address),
 * /projects/<project ID> a project's insights and
 * /projects/<project ID>/mockups/<mockup ID> one of its mockups, and
 * anything else onboarding, at /start.
 */
export function routeOf(pathname: string, search = "", hash = ""): Route {
  if (/^\/(projects|workspace)\/?$/.test(pathname)) return { page: "projects" };
  if (/^\/allow-critiqs\/?$/.test(pathname)) {
    const params = new URLSearchParams(search);
    const projectId = params.get("project");
    const origin = params.get("origin");
    return { page: "allow-critiqs", projectId: projectId !== null && projectId !== "" ? projectId : null, origin: origin !== null && origin !== "" ? origin : null };
  }
  if (/^\/t\/?$/.test(pathname)) {
    const key = hash.startsWith("#") ? hash.slice(1) : hash;
    if (key !== "" && !key.includes("/")) return { page: "thread", key };
    return { page: "start" };
  }
  const thread = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (thread !== null) return { page: "thread", key: thread[1]! };
  const review = /^\/r\/([^/]+)\/?$/.exec(pathname);
  if (review !== null) return { page: "review", key: review[1]! };
  const setup = /^\/setup\/([^/]+)\/?$/.exec(pathname);
  const sites = /^\/(?:sites|review-links)\/([^/]+)\/?$/.exec(pathname);
  const project = /^\/projects\/([^/]+)\/?$/.exec(pathname);
  const mockup = /^\/projects\/([^/]+)\/mockups\/([^/]+)\/?$/.exec(pathname);
  if (mockup !== null) {
    try {
      return { page: "mockup", projectId: decodeURIComponent(mockup[1]!), mockupId: decodeURIComponent(mockup[2]!) };
    } catch {
      return { page: "start" };
    }
  }
  for (const [match, make] of [
    [setup, (id: string): Route => ({ page: "setup", id })],
    [sites, (projectId: string): Route => ({ page: "sites", projectId })],
    [project, (projectId: string): Route => ({ page: "project", projectId })],
  ] as const) {
    if (match === null) continue;
    try {
      return make(decodeURIComponent(match[1]!));
    } catch {
      return { page: "start" };
    }
  }
  return { page: "start" };
}
