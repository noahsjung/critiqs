import { afterEach, expect, onTestFinished, test } from "bun:test";
import { createApp, h, nextTick, reactive } from "vue";
import { BACKEND, mockBackend, PROJECT, until } from "../../../scripts/test/host-app.ts";
import { Critiqs, type CritiqsProps } from "../src/index.ts";

const requests = mockBackend();

afterEach(() => {
  document.body.innerHTML = "";
  requests.length = 0;
});

const critiqsRoot = () => document.querySelector("critiqs-root");

/** Lets a load the component started finish: `import("critiqs")` resolves here only after it has for the component. */
async function loaded() {
  await nextTick();
  await import("critiqs");
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Mounts <Critiqs> with reactive settings the test can change, as a parent component's state would. */
function render(initial: CritiqsProps) {
  const state = reactive({ ...initial });
  const container = document.createElement("div");
  document.body.append(container);
  const app = createApp({ render: () => h(Critiqs, { ...state }) });
  app.mount(container);
  return { state, container, unmount: () => app.unmount() };
}

test("adds Critiqs above the app, renders nothing in place, and removes it on unmount", async () => {
  const { container, unmount } = render({ projectId: PROJECT, backend: BACKEND });
  try {
    await until(() => critiqsRoot() !== null);
    expect(critiqsRoot()?.parentElement).toBe(document.body);
    expect(container.innerHTML).toBe("<!---->");
  } finally {
    unmount();
    await until(() => critiqsRoot() === null);
  }
});

test("with requireProjectId, Critiqs follows the project ID as it changes", async () => {
  const { state, unmount } = render({ backend: BACKEND, requireProjectId: true });
  onTestFinished(unmount);
  await loaded();
  expect(critiqsRoot()).toBeNull();
  expect(requests).toEqual([]);
  state.projectId = PROJECT;
  await until(() => critiqsRoot() !== null);
  state.projectId = "";
  await until(() => critiqsRoot() === null);
});

test("unmounting before Critiqs loads adds nothing", async () => {
  const { unmount } = render({ projectId: PROJECT, backend: BACKEND });
  unmount();
  await loaded();
  expect(critiqsRoot()).toBeNull();
});
