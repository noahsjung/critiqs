import { expect, test } from "bun:test";
import { api } from "../convex/_generated/api";
import { anchor, reviewer, setup } from "./harness";

// The workspace's Convex functions, on top of the shared contract
// (`defineWorkspaceContract`): what the website calls, with its arguments.

const refusal = (error: { data?: unknown }) => error.data;

test("projects:workspace and projects:activity answer the website, and a malformed project ID answers as a missing project", async () => {
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const projectId = await dana.mutation(api.projects.create, { name: "Pilot", reviewAccess: "anyone" });
  await dana.mutation(api.threads.create, { projectId, anchor, body: "Spacing", tags: [], capture: { status: "failed", failureReason: "x" } });

  expect(await t.query(api.projects.workspace, {})).toEqual({ projects: [], complete: true });
  const workspace = await dana.query(api.projects.workspace, {});
  expect(workspace.complete).toBe(true);
  expect(workspace.projects.map((project) => [project._id, project.name, typeof project.lastActivityAt])).toEqual([[projectId, "Pilot", "number"]]);

  expect(await dana.query(api.projects.activity, { projectId })).toEqual({ open: 1, unread: 0, partial: false });
  expect(await t.withIdentity(reviewer("Lee")).query(api.projects.activity, { projectId })).toEqual({ open: 1, unread: 1, partial: false });

  const missing = { code: "not-found", message: "This project does not exist." };
  expect(await dana.query(api.projects.activity, { projectId: "not-a-project-id" }).catch(refusal)).toEqual(missing);
  // A well-formed ID from another table is no project either.
  const userId = await t.run(async (ctx) => (await ctx.db.query("users").first())!._id);
  expect(await dana.query(api.projects.activity, { projectId: userId }).catch(refusal)).toEqual(missing);
});
