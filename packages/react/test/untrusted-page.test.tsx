import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { attachHost } from "../src/connect.tsx";
import { CritiqsRootContext } from "../src/root.ts";
import { SidebarResizer, sidebarWidth } from "../src/ui/sidebar-width.tsx";
import { madeUp, real } from "./closed-shadow.ts";

// Where Critiqs runs inside a page it doesn't trust (the browser extension's
// closed root and trusted events only), the page's scripts can't end a drag
// it didn't start or see Critiqs's element before its root exists. Installs
// behave as before.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
let container: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  localStorage.clear();
});

test("a closed root is attached before Critiqs's element joins the page; an open one, as installed, after", () => {
  const seen: string[] = [];
  const parent = document.createElement("div");
  document.body.append(parent);
  const append = parent.appendChild.bind(parent);
  parent.appendChild = <T extends Node>(node: T): T => {
    seen.push(`appended with a root: ${(node as unknown as { __rooted?: boolean }).__rooted === true}`);
    return append(node);
  };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit) {
    (this as unknown as { __rooted?: boolean }).__rooted = true;
    return attach.call(this, init);
  };
  try {
    attachHost(parent, { mode: "closed" });
    attachHost(parent, { mode: "open" });
  } finally {
    Element.prototype.attachShadow = attach;
    parent.remove();
  }
  expect(seen).toEqual(["appended with a root: true", "appended with a root: false"]);
});

async function dragging(trustedEventsOnly: boolean) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <CritiqsRootContext.Provider value={{ shadow: null, trustedEventsOnly }}>
        <SidebarResizer />
      </CritiqsRootContext.Provider>,
    ),
  );
  const handle = container.querySelector<HTMLElement>(".sidebar-resize")!;
  await act(async () => void handle.dispatchEvent(real(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1, clientX: 600 }))));
  return handle;
}

test("with trusted events only, a pointerup the page makes up doesn't end a drag of the sidebar's edge; the person's does", async () => {
  const handle = await dragging(true);
  await act(async () => void window.dispatchEvent(madeUp(new PointerEvent("pointerup", { pointerId: 1 }))));
  expect(handle.classList.contains("dragging")).toBe(true);
  await act(async () => void window.dispatchEvent(real(new PointerEvent("pointerup", { pointerId: 1 }))));
  expect(handle.classList.contains("dragging")).toBe(false);
  expect(sidebarWidth()).toBeGreaterThan(0);
});

test("without trusted events only, any pointerup ends the drag, as installed", async () => {
  const handle = await dragging(false);
  await act(async () => void window.dispatchEvent(madeUp(new PointerEvent("pointerup", { pointerId: 1 }))));
  expect(handle.classList.contains("dragging")).toBe(false);
});

test("the extension's plain host is a marked div that a page can't define; an install keeps critiqs-root", async () => {
  const { isCritiqsHostElement } = await import("../src/constants.ts");
  const parent = document.createElement("div");
  document.body.append(parent);
  const plain = attachHost(parent, { mode: "closed", plain: true });
  const installed = attachHost(parent);
  expect(plain.host.localName).toBe("div");
  expect(plain.host.hasAttribute("data-critiqs-host")).toBe(true);
  expect(installed.host.localName).toBe("critiqs-root");
  expect([isCritiqsHostElement(plain.host), isCritiqsHostElement(installed.host), isCritiqsHostElement(parent)]).toEqual([true, true, false]);
  parent.remove();
});
