import { expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import type { ConvexReactClient } from "convex/react";
import type { Deployment } from "../src/deployment.ts";
import { convexTransport } from "../src/convex/transport.tsx";
import type { Session } from "../src/session.ts";

// The live panel asks once whether its project needs a new thumbnail: the
// workspace (`projects:workspace`) reports each project's, as the website reads it.
// Only a backend that reports thumbnails (`/critiqs/config`) is asked or sent one.

const deployment = { siteUrl: "https://example.convex.site", backendUrl: "https://example.convex.cloud", transport: "convex", thumbnails: true } as Deployment;
const session = { fetchAccessToken: async () => "token" } as unknown as Session;
const thumbnail = { url: "https://example.convex.site/capture?thumbnail=p1&at=5", capturedAt: 5 };

function backend(projects: unknown[]) {
  const asked: string[] = [];
  const client = {
    mutation: async (reference: unknown) => {
      asked.push(getFunctionName(reference as never));
      throw new Error("Nothing changes");
    },
    query: async (reference: unknown) => {
      asked.push(getFunctionName(reference as never));
      return { projects, complete: false };
    },
  } as unknown as ConvexReactClient;
  return { asked, client };
}

test("a project's thumbnail is read from the workspace: its own, null before the first, and a refusal when the workspace leaves it out", async () => {
  const { asked, client } = backend([{ _id: "p1", thumbnail }, { _id: "p2", thumbnail: null }]);
  const transport = convexTransport(client, deployment, session);
  expect(await transport.projectThumbnail!("p1")).toEqual(thumbnail);
  expect(await transport.projectThumbnail!("p2")).toBeNull();
  await expect(transport.projectThumbnail!("p3")).rejects.toThrow();
  expect(asked).toEqual(["projects:workspace", "projects:workspace", "projects:workspace"]);
});

test("a backend that doesn't report thumbnails is never asked for one or sent one", async () => {
  const { client } = backend([{ _id: "p1" }]);
  const older = convexTransport(client, { ...deployment, thumbnails: false }, session);
  expect(older.projectThumbnail).toBeUndefined();
  expect(older.setThumbnail).toBeUndefined();
  const unsaid = convexTransport(client, { ...deployment, thumbnails: undefined }, session);
  expect(unsaid.projectThumbnail).toBeUndefined();
  expect(unsaid.setThumbnail).toBeUndefined();
});

test("a workspace whose projects carry no thumbnail field means the backend keeps none, never that the project has none yet", async () => {
  const { asked, client } = backend([{ _id: "p1" }]);
  const transport = convexTransport(client, deployment, session);
  await expect(transport.projectThumbnail!("p1")).rejects.toThrow();
  expect(asked).toEqual(["projects:workspace"]);
});
