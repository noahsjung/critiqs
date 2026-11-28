import { afterEach, expect, test } from "bun:test";
import { guardEdits } from "../src/overlay/edits.ts";

// Edits no person made, put back: the page's script editing a field in
// Critiqs's root with execCommand fires a trusted input event with no
// beforeinput before it, which a person's own edits always have.

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function setUp(field: "textarea" | "editable") {
  host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  guardEdits(shadow);
  const element = field === "textarea" ? document.createElement("textarea") : Object.assign(document.createElement("div"), { contentEditable: "true" });
  shadow.append(element);
  const heard: string[] = [];
  element.addEventListener("input", (event) => heard.push((event as InputEvent).inputType));
  return { element, heard };
}

const trusted = <T extends Event>(event: T): T => Object.defineProperty(event, "isTrusted", { value: true });
const set = (element: HTMLElement, text: string) => (element instanceof HTMLTextAreaElement ? (element.value = text) : (element.innerHTML = text));
const read = (element: HTMLElement) => (element instanceof HTMLTextAreaElement ? element.value : element.innerHTML);

/** A person's edit: their key, Chrome's beforeinput, the change, then input. */
function typed(element: HTMLElement, text: string, inputType = "insertText") {
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true })));
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType, data: text, bubbles: true, composed: true, cancelable: true })));
  set(element, read(element) + text);
  element.dispatchEvent(trusted(new InputEvent("input", { inputType, data: text, bubbles: true, composed: true })));
}

/** The page's execCommand: the change, then a trusted input event, and no beforeinput. */
function scripted(element: HTMLElement, content: string, inputType = "insertText") {
  set(element, content);
  element.dispatchEvent(trusted(new InputEvent("input", { inputType, data: content, bubbles: true, composed: true })));
}

for (const field of ["textarea", "editable"] as const) {
  test(`a ${field}: the person's edits are kept and heard; the page's insertText is put back and never heard`, () => {
    const { element, heard } = setUp(field);
    element.dispatchEvent(trusted(new FocusEvent("focusin", { bubbles: true, composed: true })));
    typed(element, "draft");
    expect(read(element)).toBe("draft");
    scripted(element, "draft INJECTED");
    expect(read(element)).toBe("draft");
    expect(heard).toEqual(["insertText"]);
  });

  test(`a ${field}: the page's select-all and delete is put back`, () => {
    const { element, heard } = setUp(field);
    typed(element, "keep me");
    scripted(element, "", "deleteContentBackward");
    expect(read(element)).toBe("keep me");
    expect(heard).toEqual(["insertText"]);
  });
}

test("a person's delete after a cancelled beforeinput (a field that handled the key itself) doesn't let the page's next edit through", () => {
  const { element } = setUp("editable");
  typed(element, "line");
  // The field cancels Enter's beforeinput and adds the line itself; no input event follows.
  element.addEventListener("beforeinput", (event) => event.preventDefault(), { once: true });
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, composed: true, cancelable: true })));
  scripted(element, "line INJECTED", "insertParagraph");
  expect(read(element)).toBe("line");
});

test("Chrome's autofill (a plain input event, not an edit) is kept", () => {
  const { element } = setUp("textarea");
  set(element, "dana@example.com");
  element.dispatchEvent(trusted(new Event("input", { bubbles: true, composed: true })));
  expect(read(element)).toBe("dana@example.com");
});
