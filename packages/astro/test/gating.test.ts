import { expect, mock, test } from "bun:test";
import type { CritiqsOptions, HostContext } from "critiqs";
import * as SharedRouter from "../../critiqs/src/router.ts";

mock.module("critiqs/router", () => SharedRouter);

let loads = 0;
const calls: (["mount" | "update", CritiqsOptions] | ["setContext", HostContext])[] = [];

mock.module("critiqs", () => {
  loads++;
  return {
    mountCritiqs(options: CritiqsOptions) {
      calls.push(["mount", options]);
      return {
        update: (next: CritiqsOptions) => calls.push(["update", next]),
        setContext: (context: HostContext) => calls.push(["setContext", context]),
        destroy: () => {},
      };
    },
  };
});

const { startCritiqs } = await import("../src/client.ts");
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test("with requireProjectId and no project ID, does not import critiqs until an ID arrives", async () => {
  startCritiqs({ projectId: undefined, requireProjectId: true });
  startCritiqs({ projectId: "   ", requireProjectId: true });
  await settle();
  expect(loads).toBe(0);
  expect(calls).toEqual([]);

  startCritiqs({ projectId: "p1", requireProjectId: true });
  await settle();
  expect(loads).toBe(1);
  expect(calls[0]).toEqual(["mount", { projectId: "p1", requireProjectId: true, getContext: undefined, restoreContext: undefined }]);
});
