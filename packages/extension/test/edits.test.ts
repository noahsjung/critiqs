import { afterEach, expect, test } from "bun:test";
import { wroteField } from "../../react/src/root.ts";
import { browserEdit, type EditGuard, guardEdits } from "../src/overlay/edits.ts";

// What Critiqs sends is what the person entered: the guard keeps each field's entered text, moved on only by an
// edit the person announced (a trusted beforeinput) that came out as announced, by autofill, or by Critiqs's own
// writes, and puts back anything else, whether or not the events the page's edit caused ever arrived.

let host: HTMLElement | null = null;
let guard: EditGuard | null = null;
afterEach(() => {
  guard?.stop();
  guard = null;
  host?.remove();
  host = null;
});

function setUp(field: "textarea" | "editable") {
  host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  guard = guardEdits(shadow);
  const element = field === "textarea" ? document.createElement("textarea") : Object.assign(document.createElement("div"), { contentEditable: "true" });
  shadow.append(element);
  const heard: string[] = [];
  element.addEventListener("input", (event) => heard.push((event as InputEvent).inputType));
  return { element, heard, shadow };
}

const trusted = <T extends Event>(event: T): T => Object.defineProperty(event, "isTrusted", { value: true });
const read = (element: HTMLElement) => (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value : (element.textContent ?? ""));
/** The browser itself changing the field, as an edit or execCommand does: no value setter of Critiqs's world. */
const edit = (element: HTMLElement, text: string) =>
  browserEdit(() => {
    if (element instanceof HTMLInputElement && element.type === "number") element.value = text;
    else if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) element.setRangeText(text, 0, element.value.length, "end");
    else element.textContent = text;
  });
/** The caret at the end of the field's text. */
const caretAtEnd = (element: HTMLElement) => {
  // A number field has no caret to place, in Chrome as here.
  if (element instanceof HTMLInputElement && element.type === "number") return;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) return element.setSelectionRange(element.value.length, element.value.length);
  const text = element.firstChild ?? element;
  document.getSelection()?.collapse(text, text === element ? 0 : (text.textContent?.length ?? 0));
};
const microtasks = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A person's edit at the end of the field: their key, Chrome's beforeinput, the change, then input. */
function typed(element: HTMLElement, text: string, { inputStopped = false } = {}) {
  caretAtEnd(element);
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true })));
  // Where the guard put a field back, it put the caret back where the person had it (the end, here).
  caretAtEnd(element);
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, composed: true, cancelable: true })));
  edit(element, read(element) + text);
  if (!inputStopped) element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true, composed: true })));
}

/** The page's execCommand: the change, then (unless the page stops it) a trusted input event, and no beforeinput. */
function scripted(element: HTMLElement, content: string, { inputType = "insertText", stopped = false } = {}) {
  edit(element, content);
  if (!stopped) element.dispatchEvent(trusted(new InputEvent("input", { inputType, data: content, bubbles: true, composed: true })));
}

for (const field of ["textarea", "editable"] as const) {
  test(`a ${field}: the person's edits are kept and heard; the page's insertText is put back and never heard`, () => {
    const { element, heard } = setUp(field);
    typed(element, "draft");
    expect(read(element)).toBe("draft");
    scripted(element, "draft INJECTED");
    expect(read(element)).toBe("draft");
    expect(heard).toEqual(["insertText"]);
  });

  test(`a ${field}: the page's edit with every event it caused stopped is put back on Critiqs's own schedule, and the person's next key lands on their own text`, async () => {
    const { element, heard } = setUp(field);
    typed(element, "draft");
    scripted(element, "PAGE TEXT", { stopped: true });
    await wait(120);
    expect(read(element)).toBe("draft");
    // Again, and this time the person's key comes before Critiqs's next check.
    scripted(element, "PAGE TEXT", { stopped: true });
    typed(element, "!");
    expect(read(element)).toBe("draft!");
    expect(heard.every((type) => type === "insertText")).toBe(true);
  });

  test(`a ${field}: an edit the person announced whose input a page stopped is still theirs, if it came out as announced`, async () => {
    const { element } = setUp(field);
    typed(element, "draft");
    typed(element, "!", { inputStopped: true });
    await wait(120);
    expect(read(element)).toBe("draft!");
  });
}

test("a field focused with its focus events stopped starts empty, so the page's first edit is put back", async () => {
  const { element } = setUp("editable");
  scripted(element, "PAGE TEXT");
  await microtasks();
  expect(read(element)).toBe("");
});

test("Critiqs's own writes are kept: React setting a text field's value, the mention field drawing its text", async () => {
  const { element: area } = setUp("textarea");
  (area as HTMLTextAreaElement).value = "set by Critiqs";
  await wait(120);
  expect(read(area)).toBe("set by Critiqs");
  guard?.stop();
  host?.remove();
  const { element: box } = setUp("editable");
  box.textContent = "drawn by Critiqs";
  wroteField(box);
  await wait(120);
  expect(read(box)).toBe("drawn by Critiqs");
});

test("a change the page caused never reaches Critiqs's own handlers: a change event (which no page can stop) with a field that differs is stopped and put back", () => {
  const { element } = setUp("textarea");
  typed(element, "mine");
  const heard: string[] = [];
  element.addEventListener("change", () => heard.push(read(element)));
  scripted(element, "PAGE", { stopped: true });
  element.dispatchEvent(trusted(new Event("change", { bubbles: true })));
  expect(heard).toEqual([]);
  expect(read(element)).toBe("mine");
});

test("a form's submit puts back every field in it before Critiqs's own handler reads them", () => {
  const { element, shadow } = setUp("textarea");
  const form = document.createElement("form");
  shadow.append(form);
  form.append(element);
  typed(element, "mine");
  scripted(element, "PAGE", { stopped: true });
  let sent = "";
  form.addEventListener("submit", () => (sent = read(element)));
  form.dispatchEvent(trusted(new Event("submit", { bubbles: true, cancelable: true })));
  expect(sent).toBe("mine");
});

test("a person's delete after a cancelled beforeinput (a field that handled the key itself) doesn't let the page's next edit through", () => {
  const { element } = setUp("editable");
  typed(element, "line");
  element.addEventListener("beforeinput", (event) => event.preventDefault(), { once: true });
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, composed: true, cancelable: true })));
  scripted(element, "line INJECTED", { inputType: "insertParagraph" });
  expect(read(element)).toBe("line");
});

test("a trusted input event that isn't an edit (autofill, a page's text slipped in before it) is put back and never heard; one that empties the field (a search field's clear) is kept", () => {
  const { element, heard } = setUp("textarea");
  typed(element, "abc");
  const plain: string[] = [];
  element.addEventListener("input", (event) => !(event instanceof InputEvent) && plain.push(read(element)));
  // Autofill, or the page's own listener writing into the field before the event reaches Critiqs.
  edit(element, "dana@example.com");
  element.dispatchEvent(trusted(new Event("input", { bubbles: true, composed: true })));
  expect(read(element)).toBe("abc");
  expect(plain).toEqual([]);
  // A search field cleared with its × or Escape.
  edit(element, "");
  element.dispatchEvent(trusted(new Event("input", { bubbles: true, composed: true })));
  expect(read(element)).toBe("");
  expect(plain).toEqual([""]);
  expect(heard).toEqual(["insertText"]);
});

test("Critiqs's text fields ask Chrome not to offer autofill", async () => {
  const { shadow } = setUp("textarea");
  const later = document.createElement("input");
  later.setAttribute("autocomplete", "email");
  shadow.append(later);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect([...shadow.querySelectorAll("input, textarea")].map((field) => field.getAttribute("autocomplete"))).toEqual(["off", "off"]);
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
  caretAtEnd(element);
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "!", bubbles: true, composed: true })));
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertText", data: "!", bubbles: true, composed: true, cancelable: true })));
  // The page's script, run between them: select all and type its own text. It is put back and never heard.
  scripted(element, "EVIL");
  expect(read(element)).toBe("draft");
  expect(heard).toEqual(["insertText"]);
  // The person's own edit lands next and is heard.
  edit(element, "draft!");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertText", data: "!", bubbles: true, composed: true })));
  expect(read(element)).toBe("draft!");
  expect(heard).toEqual(["insertText", "insertText"]);
});

test("where the page's edit came after the person's and was put back with it, the person's edit is shown and heard", () => {
  const { element, heard } = setUp("textarea");
  typed(element, "draft");
  caretAtEnd(element);
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "insertText", data: "!", bubbles: true, composed: true, cancelable: true })));
  edit(element, "draft!");
  // The page edits in its own listener for the person's input, before Critiqs's: put back to the entered text.
  scripted(element, "draft!EVIL");
  expect(read(element)).toBe("draft");
  // The person's input then finds their text without their key: Critiqs shows it and hears it.
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertText", data: "!", bubbles: true, composed: true })));
  expect(read(element)).toBe("draft!");
  expect(heard).toEqual(["insertText", "insertText"]);
});

test("a beforeinput already cancelled announces nothing, so the page's edit that follows is put back", () => {
  const { element } = setUp("textarea");
  typed(element, "keep");
  const cancelled = trusted(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, composed: true, cancelable: true }));
  cancelled.preventDefault();
  element.dispatchEvent(cancelled);
  scripted(element, "keepx");
  expect(read(element)).toBe("keep");
});

test("deleting is the person's when it removes what the key would; a wider deletion is put back", () => {
  const { element } = setUp("textarea");
  typed(element, "abcdef");
  const backspace = () => {
    caretAtEnd(element);
    element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, composed: true })));
    element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, composed: true, cancelable: true })));
  };
  backspace();
  edit(element, "abcde");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true, composed: true })));
  expect(read(element)).toBe("abcde");
  backspace();
  edit(element, "");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true, composed: true })));
  expect(read(element)).toBe("abcde");
});

test("undo goes back only to a text the field held; an edit of unknown kind is put back", () => {
  const { element } = setUp("textarea");
  typed(element, "one");
  typed(element, " two");
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, composed: true, cancelable: true })));
  edit(element, "one");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "historyUndo", bubbles: true, composed: true })));
  expect(read(element)).toBe("one");
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "historyRedo", bubbles: true, composed: true, cancelable: true })));
  edit(element, "one PAGE");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "historyRedo", bubbles: true, composed: true })));
  expect(read(element)).toBe("one");
  element.dispatchEvent(trusted(new InputEvent("beforeinput", { inputType: "formatBold", bubbles: true, composed: true, cancelable: true })));
  edit(element, "PAGE");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "formatBold", bubbles: true, composed: true })));
  expect(read(element)).toBe("one");
});

test("a drop the person makes on a content-editable field is kept when it puts in the dropped text: Chrome edits it with no beforeinput", () => {
  const { element } = setUp("editable");
  typed(element, "own ");
  const drop = trusted(new Event("drop", { bubbles: true, composed: true, cancelable: true }));
  Object.defineProperty(drop, "dataTransfer", { value: { getData: () => "dropped" } });
  element.dispatchEvent(drop);
  edit(element, "droppedown ");
  element.dispatchEvent(trusted(new InputEvent("input", { inputType: "insertFromDrop", bubbles: true, composed: true })));
  expect(read(element)).toBe("droppedown ");
  // Without a drop, an edit that says it came from one is put back.
  element.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x", bubbles: true, composed: true })));
  scripted(element, "EVIL", { inputType: "insertFromDrop" });
  expect(read(element)).toBe("droppedown ");
});

test("an email field Critiqs draws is a text field with an email keyboard, so a space the person types comes out as announced", () => {
  const { shadow } = setUp("textarea");
  const email = document.createElement("input");
  email.type = "email";
  shadow.append(email);
  expect(email.type).toBe("text");
  expect(email.getAttribute("inputmode")).toBe("email");
  typed(email, "ivy ");
  typed(email, "kim");
  expect(email.value).toBe("ivy kim");
});

test("controls a page can't write into pass untouched: a file, a date, a checkbox and a select keep what the person chose, and the guard never sets their value", async () => {
  const { shadow } = setUp("textarea");
  const date = Object.assign(document.createElement("input"), { type: "date" });
  const box = Object.assign(document.createElement("input"), { type: "checkbox" });
  const choice = document.createElement("select");
  choice.append(Object.assign(document.createElement("option"), { value: "a" }), Object.assign(document.createElement("option"), { value: "b" }));
  shadow.append(date, box, choice);
  const heard: string[] = [];
  for (const control of [date, box, choice]) control.addEventListener("input", () => heard.push(control.localName));
  browserEdit(() => {
    date.value = "2026-12-25";
    box.checked = true;
    choice.value = "b";
  });
  for (const control of [date, box, choice]) control.dispatchEvent(trusted(new Event("input", { bubbles: true, composed: true })));
  await wait(120);
  expect([date.value, box.checked, choice.value]).toEqual(["2026-12-25", true, "b"]);
  expect(heard).toEqual(["input", "input", "select"]);
});

test("a number field: typed digits as any field; a step of the arrows or spinner (a trusted input event that isn't an edit) is kept when it moves one step within the limits; anything else is put back", () => {
  const { shadow } = setUp("textarea");
  const number = Object.assign(document.createElement("input"), { type: "number" });
  number.setAttribute("step", "5");
  number.setAttribute("max", "20");
  shadow.append(number);
  typed(number, "1");
  typed(number, "0");
  expect(number.value).toBe("10");
  const step = (to: string) => {
    edit(number, to);
    number.dispatchEvent(trusted(new Event("input", { bubbles: true, composed: true })));
  };
  step("15");
  expect(number.value).toBe("15");
  step("20");
  expect(number.value).toBe("20");
  // Past the limit, or not one step: put back.
  step("25");
  expect(number.value).toBe("20");
  step("777");
  expect(number.value).toBe("20");
});
