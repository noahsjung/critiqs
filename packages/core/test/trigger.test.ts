import { describe, expect, test } from "bun:test";
import { describeExactTarget } from "../src/anchor.ts";
import { findAnchorTrigger, inferTriggerSurface, isAllowedManualTrigger, isSafeAutoOpenTrigger } from "../src/trigger.ts";

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

describe("isSafeAutoOpenTrigger", () => {
  test("allows strict closed non-destructive ARIA, popovertarget, tab, and details triggers", () => {
    const root = mount(`
      <button id="exp" type="button" aria-expanded="false">Filters</button>
      <button id="exp-no-type" aria-expanded="false">Quick filters</button>
      <button id="menu" type="button" aria-haspopup="menu">Actions</button>
      <button id="listbox" type="button" aria-haspopup="listbox">Status</button>
      <button id="dialog" type="button" aria-haspopup="dialog">Info</button>
      <button id="has-true" type="button" aria-haspopup="true">More</button>
      <button id="pop" type="button" popovertarget="p1">Details</button>
      <div id="p1" popover="auto">Body</div>
      <button id="tab" type="button" role="tab" aria-selected="false">Billing</button>
      <details><summary id="sum">Advanced options</summary><p>Hidden</p></details>
    `);
    for (const id of ["exp", "exp-no-type", "menu", "listbox", "dialog", "has-true", "pop", "tab", "sum"]) {
      expect(isSafeAutoOpenTrigger(root.querySelector(`#${id}`)!)).toBe(true);
    }
  });

  test("rejects plain buttons without ARIA, already-open triggers, submits, links, inputs, and destructive labels", () => {
    const root = mount(`
      <button id="plain" type="button">More options</button>
      <button id="open-exp" type="button" aria-expanded="true">Filters</button>
      <button id="open-tab" type="button" role="tab" aria-selected="true">Billing</button>
      <details open><summary id="open-sum">Advanced</summary><p>Shown</p></details>
      <button id="hide-pop" type="button" popovertarget="p1" popovertargetaction="hide">Close</button>
      <button id="submit-explicit" type="submit" aria-expanded="false">Filters</button>
      <form>
        <button id="submit-implicit" aria-expanded="false">Filters</button>
        <button id="submit-invalid-type" type="foo" aria-expanded="false">Filters</button>
      </form>
      <a id="link" href="/settings" aria-expanded="false">Settings</a>
      <a href="/home"><button id="nested-in-link" type="button" aria-haspopup="menu">Menu</button></a>
      <label><input type="checkbox" /><span id="nested-in-label" role="button" aria-expanded="false">Options</span></label>
      <input id="input" type="text" aria-expanded="false" />
      <button id="del" type="button" aria-expanded="false">Delete account</button>
      <button id="rem" type="button" aria-haspopup="dialog">Remove member</button>
      <button id="save" type="button" aria-expanded="false">Save changes</button>
      <button id="pay" type="button" aria-haspopup="dialog">Pay now</button>
      <button id="send" type="button" aria-expanded="false">Send invite</button>
      <button id="disabled" type="button" aria-expanded="false" disabled>Filters</button>
    `);
    for (const id of [
      "plain",
      "open-exp",
      "open-tab",
      "open-sum",
      "hide-pop",
      "submit-explicit",
      "submit-implicit",
      "submit-invalid-type",
      "link",
      "nested-in-link",
      "nested-in-label",
      "input",
      "del",
      "rem",
      "save",
      "pay",
      "send",
      "disabled",
    ]) {
      expect(isSafeAutoOpenTrigger(root.querySelector(`#${id}`)!)).toBe(false);
    }
  });

  test("accepts open state only when allowOpenState is true (at capture time)", () => {
    const root = mount(`
      <button id="open-exp" type="button" aria-expanded="true">Filters</button>
      <button id="open-tab" type="button" role="tab" aria-selected="true">Billing</button>
      <details open><summary id="open-sum">Advanced</summary><p>Shown</p></details>
      <button id="open-del" type="button" aria-expanded="true">Delete</button>
    `);
    expect(isSafeAutoOpenTrigger(root.querySelector("#open-exp")!, { allowOpenState: true })).toBe(true);
    expect(isSafeAutoOpenTrigger(root.querySelector("#open-tab")!, { allowOpenState: true })).toBe(true);
    expect(isSafeAutoOpenTrigger(root.querySelector("#open-sum")!, { allowOpenState: true })).toBe(true);
    // Denylist still applies at capture time.
    expect(isSafeAutoOpenTrigger(root.querySelector("#open-del")!, { allowOpenState: true })).toBe(false);
  });

  test("isAllowedManualTrigger enforces the hard denylist and rejects already-open controls while allowing plain buttons", () => {
    const root = mount(`
      <button id="plain" type="button">More options</button>
      <button id="open-exp" type="button" aria-expanded="true">Filters</button>
      <form><button id="submit-invalid" type="foo">More options</button></form>
      <a href="/home"><button id="in-link" type="button">More options</button></a>
      <label><input type="checkbox" /><span id="in-label" role="button">More options</span></label>
      <button id="save" type="button">Save changes</button>
      <input id="input" type="text" value="Filter" />
    `);
    expect(isAllowedManualTrigger(root.querySelector("#plain")!)).toBe(true);
    for (const id of ["open-exp", "submit-invalid", "in-link", "in-label", "save", "input"]) {
      expect(isAllowedManualTrigger(root.querySelector(`#${id}`)!)).toBe(false);
    }
  });
});

describe("findAnchorTrigger and inferTriggerSurface", () => {
  test("captures aria-controls / aria-expanded='true' trigger and marks safeAutoOpen true", () => {
    const root = mount(`
      <main>
        <button id="btn" type="button" aria-expanded="true" aria-controls="filter-pop" aria-haspopup="dialog">Quick filters</button>
      </main>
      <div data-radix-popper-content-wrapper>
        <div id="filter-pop" role="dialog"><button type="button">Only unread</button></div>
      </div>
    `);
    const picked = root.querySelector("#filter-pop button")!;
    const trigger = findAnchorTrigger(picked, [], root);
    expect(trigger).not.toBeNull();
    expect(trigger!.safeAutoOpen).toBe(true);
    expect(trigger!.surface).toBe("popover");
    expect(trigger!.target.clues.label).toBe("Quick filters");
  });

  test("captures plain button trigger via recently mounted overlay popover with safeAutoOpen false", () => {
    const root = mount(`
      <main>
        <button id="plain-btn" type="button">More options</button>
      </main>
      <div class="plain-popover" style="position: fixed"><button type="button">Export PDF</button></div>
    `);
    const btn = root.querySelector("#plain-btn")!;
    const popover = root.querySelector(".plain-popover")!;
    const picked = popover.querySelector("button")!;
    const trigger = findAnchorTrigger(
      picked,
      [{ element: btn, target: describeExactTarget(btn, root), at: Date.now(), mounted: [popover] }],
      root,
    );
    expect(trigger).not.toBeNull();
    expect(trigger!.safeAutoOpen).toBe(false);
    expect(trigger!.surface).toBe("popover");
    expect(trigger!.target.clues.label).toBe("More options");
  });

  test("never guesses an unrelated recent click for an already-open dialog or in-flow list append", () => {
    const root = mount(`
      <main>
        <button id="add-item" type="button">Add item</button>
        <button id="load-more" type="button">Load more</button>
        <ul id="list"><li id="new-row"><button id="row-btn" type="button">Row action</button></li></ul>
      </main>
      <div id="always-open" role="dialog"><button id="dlg-btn" type="button">Apply</button></div>
    `);
    const addBtn = root.querySelector("#add-item")!;
    const loadMoreBtn = root.querySelector("#load-more")!;
    const dlgBtn = root.querySelector("#dlg-btn")!;
    const newRow = root.querySelector("#new-row")!;
    const rowBtn = root.querySelector("#row-btn")!;

    // Unrelated earlier click must NOT be attributed to an already-open dialog.
    expect(
      findAnchorTrigger(
        dlgBtn,
        [{ element: addBtn, target: describeExactTarget(addBtn, root), at: Date.now(), mounted: [] }],
        root,
      ),
    ).toBeNull();

    // Clicking "Load more" to mount a normal in-flow list item must NOT be captured as a popover trigger.
    expect(
      findAnchorTrigger(
        rowBtn,
        [{ element: loadMoreBtn, target: describeExactTarget(loadMoreBtn, root), at: Date.now(), mounted: [newRow] }],
        root,
      ),
    ).toBeNull();
  });

  test("describes the exact trigger button instead of climbing to an enclosing data-critiqs-id card", () => {
    const root = mount(`
      <main>
        <div data-critiqs-id="order-card" role="button">
          <span>Order 42</span>
          <button id="card-menu" type="button" aria-haspopup="menu" aria-expanded="true" aria-controls="order-menu">More</button>
        </div>
      </main>
      <div id="order-menu" role="menu"><button type="button">Duplicate</button></div>
    `);
    const picked = root.querySelector("#order-menu button")!;
    const trigger = findAnchorTrigger(picked, [], root);
    expect(trigger).not.toBeNull();
    expect(trigger!.target.purposeId).toBeNull();
    expect(trigger!.target.clues.tagName).toBe("button");
    expect(trigger!.target.clues.label).toBe("More");
    expect(trigger!.safeAutoOpen).toBe(true);
  });

  test("does not capture a trigger for ordinary page content outside ephemeral surfaces", () => {
    const root = mount(`
      <main id="app">
        <button id="nav" type="button">Home</button>
        <section><h1>Dashboard</h1></section>
      </main>
    `);
    const nav = root.querySelector("#nav")!;
    const heading = root.querySelector("h1")!;
    const trigger = findAnchorTrigger(
      heading,
      [{ element: nav, target: describeExactTarget(nav, root), at: Date.now(), mounted: [root.querySelector("#app")!] }],
      root,
    );
    expect(trigger).toBeNull();
  });

  test("infers modal, drawer, popover, and tab surfaces", () => {
    const root = mount(`
      <button id="b" type="button" aria-expanded="true">Open</button>
      <button id="t" type="button" role="tab" aria-selected="true">Billing</button>
      <div id="m" role="dialog" aria-modal="true"><p id="mp">Modal</p></div>
      <div id="d" role="dialog" class="side-drawer"><p id="dp">Drawer</p></div>
      <div id="p" role="menu"><button id="pp">Item</button></div>
      <div id="tp" role="tabpanel"><p id="tpp">Tab body</p></div>
    `);
    const b = root.querySelector("#b")!;
    const t = root.querySelector("#t")!;
    expect(inferTriggerSurface(root.querySelector("#mp")!, b, root.querySelector("#m")!)).toBe("modal");
    expect(inferTriggerSurface(root.querySelector("#dp")!, b, root.querySelector("#d")!)).toBe("drawer");
    expect(inferTriggerSurface(root.querySelector("#pp")!, b, root.querySelector("#p")!)).toBe("popover");
    expect(inferTriggerSurface(root.querySelector("#tpp")!, t, root.querySelector("#tp")!)).toBe("tab");
  });
});
