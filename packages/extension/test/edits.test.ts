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

test("the person's edit events never leave Critiqs's root, so no page listener runs between their beforeinput and their input", () => {
  const { element } = setUp("textarea");
  const heard: string[] = [];
  for (const type of ["beforeinput", "textInput", "input"]) {
    host!.addEventListener(type, () => heard.push(`host ${type}`));
    document.addEventListener(type, () => heard.push(`document ${type}`));
  }
  typed(element, "x");
  element.dispatchEvent(trusted(new Event("textInput", { bubbles: true, composed: true })));
  expect(heard).toEqual([]);
  expect(read(element)).toBe("x");
});

test("the page's edit between the person's beforeinput and their input is put back, and the person's own edit still lands", () => {
  const { element, heard } = setUp("textarea");
  typed(element, "draft");
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "!", bubbles: true, composed: true })));
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertText", data: "!", bubbles: true, composed: true, cancelable: true })));
  // The page's script, run in the window between them: select all and type its own text. It is put back, as the
  // person's announced edit would leave the field, so their key still lands.
  scripted(element, "EVIL");
  expect(read(element)).toBe("draft!");
  // Same kind and same text as announced, but not what that edit makes of "draft".
  scripted(element, "!");
  expect(read(element)).toBe("draft!");
  // The person's own edit.
  set(element, "draft!");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertText", data: "!", bubbles: true, composed: true })));
  expect(read(element)).toBe("draft!");
  expect(heard).toEqual(["insertText", "insertText"]);
});

test("a beforeinput already cancelled announces nothing, so the page's edit that follows is put back", () => {
  const { element } = setUp("textarea");
  typed(element, "keep");
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true })));
  const cancelled = trusted(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, composed: true, cancelable: true }));
  cancelled.preventDefault();
  element.dispatchEvent(cancelled);
  scripted(element, "keepx");
  expect(read(element)).toBe("keep");
});

test("deleting is the person's when it removes what the key would; a wider deletion shows only what the key removes", () => {
  const { element } = setUp("textarea");
  typed(element, "abcdef");
  const backspace = () => {
    // The caret at the end, as after typing.
    (element as HTMLTextAreaElement).setSelectionRange(read(element).length, read(element).length);
    element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, composed: true })));
    element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, composed: true, cancelable: true })));
  };
  backspace();
  set(element, "abcde");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true, composed: true })));
  expect(read(element)).toBe("abcde");
  backspace();
  set(element, "");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true, composed: true })));
  expect(read(element)).toBe("abcd");
});

test("a drop the person makes on a content-editable field is kept: Chrome edits it with no beforeinput", () => {
  const { element } = setUp("editable");
  typed(element, "own ");
  element.dispatchEvent(trusted(new Event("drop", { bubbles: true, composed: true, cancelable: true })));
  set(element, "droppedown ");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertFromDrop", bubbles: true, composed: true })));
  expect(read(element)).toBe("droppedown ");
  // Without a drop, an edit that says it came from one is put back.
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true })));
  scripted(element, "EVIL", "insertFromDrop");
  expect(read(element)).toBe("droppedown ");
});
