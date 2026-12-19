import { type SiteRow as SharedSiteRow } from "@critiqs/workspace-ui";
import type { ReviewLinkSummary } from "./backend.ts";

/** One of a project's sites, as its Sites page lists it. */
export type SiteRow = SharedSiteRow<ReviewLinkSummary>;

export { existingSite, siteRows } from "@critiqs/workspace-ui";
