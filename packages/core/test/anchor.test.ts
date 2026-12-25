import { beforeEach, describe, expect, test } from "bun:test";
import { buildPurposeIndex, describeTarget, locateTarget } from "../src/anchor.ts";

function render(html: string): HTMLElement {
  document.body.innerHTML = `<main id="app">${html}</main>`;
  return document.getElementById("app")!;
}

const userList = `
  <ul>
    <li data-critiqs-record="user:alex"><span data-critiqs-id="user.department"><b>Sales</b></span></li>
    <li data-critiqs-record="user:sam"><span data-critiqs-id="user.department">Support</span></li>
  </ul>`;

describe("describeTarget", () => {
  beforeEach(() => render(userList));

  test("targets the nearest element with a purpose ID and its record", () => {
    const root = document.getElementById("app")!;
    const bold = root.querySelector("b")!;
    const { target, element } = describeTarget(bold, root);
    expect(element.getAttribute("data-critiqs-id")).toBe("user.department");
    expect(target.purposeId).toBe("user.department");
    expect(target.recordKey).toBe("user:alex");
    expect(target.clues).toEqual({ tagName: "span", role: null, label: "Sales", path: "ul:1/li:1/span:1" });
  });
});

describe("locateTarget", () => {
  test("finds shared feedback on every compatible record", () => {
    const root = render(userList);
    const target = { purposeId: "user.department", recordKey: "user:alex", clues: anyClues };
    const result = locateTarget(target, "shared", root);
    expect(result.status).toBe("found");
    expect(result.status === "found" && result.elements.length).toBe(2);
  });

  test("places record-specific feedback only on its own record", () => {
    const root = render(userList);
    const target = { purposeId: "user.department", recordKey: "user:sam", clues: anyClues };
    const result = locateTarget(target, "record", root);
    expect(result.status === "found" && result.elements[0]?.textContent).toBe("Support");
  });

  test("never moves record-specific feedback to a different record", () => {
    const root = render(`<div data-critiqs-record="user:sam"><span data-critiqs-id="user.department">Support</span></div>`);
    const target = { purposeId: "user.department", recordKey: "user:alex", clues: anyClues };
    expect(locateTarget(target, "record", root)).toEqual({ status: "wrong-record" });
  });

  test("reports duplicate record matches instead of guessing", () => {
    const root = render(`
      <div data-critiqs-record="user:alex"><span data-critiqs-id="user.department">A</span></div>
      <div data-critiqs-record="user:alex"><span data-critiqs-id="user.department">B</span></div>`);
    const target = { purposeId: "user.department", recordKey: "user:alex", clues: anyClues };
    expect(locateTarget(target, "record", root)).toEqual({ status: "ambiguous", candidates: 2 });
  });

  test("reports a removed target as not found", () => {
    const root = render(`<p>Nothing here</p>`);
    const target = { purposeId: "user.department", recordKey: null, clues: anyClues };
    expect(locateTarget(target, "shared", root)).toEqual({ status: "not-found" });
  });

  test("falls back to clues only when they all still agree", () => {
    const root = render(`<section><button>Save</button><button>Cancel</button></section>`);
    const { target } = describeTarget(root.querySelectorAll("button")[1]!, root);
    expect(target.purposeId).toBeNull();
    expect(locateTarget(target, "shared", root).status).toBe("found");

    root.querySelectorAll("button")[1]!.textContent = "Discard";
    expect(locateTarget(target, "shared", root)).toEqual({ status: "not-found" });
  });

  test("matches purpose IDs containing selector syntax", () => {
    const root = render(`<span data-critiqs-id='odd"id'>x</span>`);
    const target = { purposeId: 'odd"id', recordKey: null, clues: anyClues };
    expect(locateTarget(target, "shared", root).status).toBe("found");
  });

  test("purposeIndex preserves duplicate IDs, visibility, scope, and record matching", () => {
    const root = render(`
      <div data-critiqs-record="r1"><span data-critiqs-id="dup">First</span></div>
      <div data-critiqs-record="r1" hidden><span data-critiqs-id="dup">Hidden</span></div>
      <div data-critiqs-record="r2"><span data-critiqs-id="dup">Second</span></div>
      <div data-critiqs-record="r3"><span data-critiqs-id="amb">A</span><span data-critiqs-id="amb">B</span></div>
      <span data-critiqs-id='odd"id'>Special</span>
    `);
    const index = buildPurposeIndex(root);
    const isVisible = (element: Element) => element.closest("[hidden]") === null;

    const shared = locateTarget({ purposeId: "dup", recordKey: "r1", clues: anyClues }, "shared", root, isVisible, index);
    expect(shared.status).toBe("found");
    expect(shared.status === "found" ? shared.elements.map((el) => el.textContent) : []).toEqual(["First", "Second"]);

    const record = locateTarget({ purposeId: "dup", recordKey: "r2", clues: anyClues }, "record", root, isVisible, index);
    expect(record.status).toBe("found");
    expect(record.status === "found" ? record.elements[0]?.textContent : null).toBe("Second");

    expect(locateTarget({ purposeId: "dup", recordKey: "r9", clues: anyClues }, "record", root, isVisible, index)).toEqual({
      status: "wrong-record",
    });
    expect(locateTarget({ purposeId: "amb", recordKey: "r3", clues: anyClues }, "record", root, isVisible, index)).toEqual({
      status: "ambiguous",
      candidates: 2,
    });
    expect(locateTarget({ purposeId: "missing", recordKey: null, clues: anyClues }, "shared", root, isVisible, index)).toEqual({
      status: "not-found",
    });
    expect(locateTarget({ purposeId: 'odd"id', recordKey: null, clues: anyClues }, "shared", root, isVisible, index).status).toBe("found");
  });
});

const anyClues = { tagName: "span", role: null, label: null, path: "" };

test("excluded candidates, such as hidden elements, are not located", () => {
  const root = render(`<div hidden><span data-critiqs-id="tab.permissions.role">Admin</span></div>`);
  const target = { purposeId: "tab.permissions.role", recordKey: null, clues: anyClues };
  expect(locateTarget(target, "shared", root, (element) => element.closest("[hidden]") === null)).toEqual({
    status: "not-found",
  });
});

describe("locating by clues after the page around a target changed", () => {
  const savedBefore = (html: string, select: (root: HTMLElement) => Element) => {
    const root = render(html);
    return describeTarget(select(root), root).target;
  };

  test("finds a stable purpose ID when an element added earlier in the page shifts its path", () => {
    // A tooltip region the app attached to the page before a dialog's container, after the comment was left.
    const target = savedBefore(`<div id="page"></div><div class="dialog"><article><h1 data-critiqs-id="question.3.heading">Question 3</h1></article></div>`, (root) => root.querySelector("h1")!);
    const root = render(`<div id="page"></div><div class="tooltips"></div><div class="dialog"><article><h1 data-critiqs-id="question.3.heading">Question 3</h1></article></div>`);
    const result = locateTarget(target, "shared", root);
    expect(result.status).toBe("found");
    expect(result.status === "found" && result.elements[0] === root.querySelector(".dialog h1")).toBe(true);
  });

  test("does not accept an element with the same clues under different tags", () => {
    const target = savedBefore(`<div><article><h1>Question 3</h1></article></div>`, (root) => root.querySelector("h1")!);
    const root = render(`<div><section><h1>Question 3</h1></section></div>`);
    expect(locateTarget(target, "shared", root)).toEqual({ status: "not-found" });
  });

  test("does not choose a shifted lookalike without stable identity", () => {
    const target = savedBefore(`<div><p>Save</p></div>`, (root) => root.querySelector("p")!);
    // One copy keeps the saved div's position, the other the paragraph's: each is as close as the other.
    const root = render(`<div><p>Other</p><p>Save</p></div><div><p>Save</p></div>`);
    expect(locateTarget(target, "shared", root).status).toBe("not-found");
  });

  test("does not jump to a surviving panel after the original heading is removed", () => {
    const root = render(`<div id="original"><article><h1>Question 3</h1></article></div><div><article><h1>Question 3</h1></article></div>`);
    const { target } = describeTarget(root.querySelector("#original h1")!, root);
    root.querySelector("#original h1")!.remove();
    expect(locateTarget(target, "shared", root)).toEqual({ status: "not-found" });
  });

  test("does not rank an unrelated panel above a target whose heading and panel both shifted", () => {
    const root = render(`<div id="original"><article><h1>Question 3</h1></article></div><div><article><h1>Question 3</h1></article></div>`);
    const { target } = describeTarget(root.querySelector("#original h1")!, root);
    root.querySelector("#original article")!.insertAdjacentHTML("afterbegin", "<h1>Intro</h1>");
    root.insertAdjacentHTML("afterbegin", "<div></div>");
    expect(locateTarget(target, "shared", root)).toEqual({ status: "not-found" });
  });
});

describe("portal-safe live re-attachment", () => {
  test("re-attaches inside a portaled dialog when a toast shifts sibling indices under body", () => {
    document.body.innerHTML = `<div id="app"></div><div data-radix-popper-content-wrapper><div role="dialog"><button>Archive item</button></div></div>`;
    const { target } = describeTarget(document.body.querySelector('[role="dialog"] button')!, document.body);
    expect(target.purposeId).toBeNull();
    expect(target.clues.path).toBe("div:2/div:1/button:1");

    // A toast container mounts before the portal wrapper under <body>.
    document.body.innerHTML = `<div id="app"></div><div class="toaster"><div><button>Dismiss</button></div></div><div data-radix-popper-content-wrapper><div role="dialog"><button>Archive item</button></div></div>`;
    const result = locateTarget(target, "shared", document.body);
    const expected = document.body.querySelector('[role="dialog"] button')!;
    expect(result.status).toBe("found");
    expect(result.status === "found" && result.elements.length === 1 && result.elements[0] === expected).toBe(true);
  });

  test("re-attaches across menu, listbox, native popover, MUI, Floating UI, and Headless UI portals", () => {
    const cases = [
      `<div role="menu"><button role="menuitem">Duplicate</button></div>`,
      `<div role="listbox"><div role="option">Pro plan</div></div>`,
      `<div popover="auto"><button>Apply filter</button></div>`,
      `<div class="MuiPopover-root"><div><button>Share</button></div></div>`,
      `<div data-floating-ui-portal><div><button>Export CSV</button></div></div>`,
      `<div id="headlessui-portal-root"><div role="dialog"><button>Continue</button></div></div>`,
    ];
    for (const portalHtml of cases) {
      document.body.innerHTML = `<div id="app"></div>${portalHtml}`;
      const original = document.body.querySelector("button, [role='option']")!;
      const { target } = describeTarget(original, document.body);

      // Insert two extra siblings before the portal.
      document.body.innerHTML = `<div id="app"></div><div class="toast-a"></div><div class="toast-b"></div>${portalHtml}`;
      const expected = document.body.querySelector("button, [role='option']")!;
      const result = locateTarget(target, "shared", document.body);
      expect(result.status).toBe("found");
      expect(result.status === "found" && result.elements[0] === expected).toBe(true);
    }
  });

  test("reports ambiguous and never guesses when two portaled dialogs match the same clues", () => {
    document.body.innerHTML = `<div id="app"></div><div role="dialog"><button>Apply</button></div>`;
    const { target } = describeTarget(document.body.querySelector('[role="dialog"] button')!, document.body);

    document.body.innerHTML = `<div id="app"></div><div class="toast"></div><div role="dialog"><button>Apply</button></div><div role="dialog"><button>Apply</button></div>`;
    expect(locateTarget(target, "shared", document.body)).toEqual({ status: "ambiguous", candidates: 2 });
  });

  test("does not match when the tag hierarchy inside the portal changed", () => {
    document.body.innerHTML = `<div id="app"></div><div role="dialog"><section><button>Apply</button></section></div>`;
    const { target } = describeTarget(document.body.querySelector('[role="dialog"] button')!, document.body);

    document.body.innerHTML = `<div id="app"></div><div class="toast"></div><div role="dialog"><article><button>Apply</button></article></div>`;
    expect(locateTarget(target, "shared", document.body)).toEqual({ status: "not-found" });
  });

  test("re-attaches inside a plain position: fixed popover portaled under body after a toast shift", () => {
    document.body.innerHTML = `<div id="app"></div><div class="plain-popover" style="position: fixed"><button>Export CSV</button></div>`;
    const { target } = describeTarget(document.body.querySelector(".plain-popover button")!, document.body);
    expect(target.clues.portalDepth).toBe(1);

    document.body.innerHTML = `<div id="app"></div><div class="toast"></div><div class="plain-popover" style="position: fixed"><button>Export CSV</button></div>`;
    const expected = document.body.querySelector(".plain-popover button")!;
    const result = locateTarget(target, "shared", document.body);
    expect(result.status).toBe("found");
    expect(result.status === "found" && result.elements.length === 1 && result.elements[0] === expected).toBe(true);
  });

  test("never re-attaches a removed page-level target onto a lookalike inside a newly opened dialog", () => {
    document.body.innerHTML = `<div id="app"><div><button>Cancel</button></div></div>`;
    const { target } = describeTarget(document.body.querySelector("button")!, document.body);
    expect(target.clues.portalDepth).toBeUndefined();

    // Original page button is removed, and a dialog mounts with an identical inner structure & label.
    document.body.innerHTML = `<div id="app"><p>Empty</p></div><div role="dialog"><div><button>Cancel</button></div></div>`;
    expect(locateTarget(target, "shared", document.body)).toEqual({ status: "not-found" });
  });
});
