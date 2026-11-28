// What a page's own script can read of what Critiqs draws on it, tried from the page's world (A8.10). Each
// attempt returns the text it got; the case looks in it for words only Critiqs shows.

/** Before the icon is clicked: the page defines its own element named critiqs-root and keeps its internals. */
export function defineCritiqsRoot() {
  const kept: { internals: ElementInternals[] } = { internals: [] };
  (window as any).__reach = kept;
  customElements.define(
    "critiqs-root",
    class extends HTMLElement {
      constructor() {
        super();
        kept.internals.push(this.attachInternals());
      }
    },
  );
}

/** Every read route, from the page's own world; each entry is what it got (text, or why nothing). */
export function readCritiqs(words: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const hosts = [...document.querySelectorAll("critiqs-root, [data-critiqs-host]")] as HTMLElement[];
  const host = hosts.find((each) => !each.closest("[data-site-own]")) ?? null;
  const tryIt = (name: string, read: () => string) => {
    try {
      out[name] = read();
    } catch (error) {
      out[name] = `refused (${(error as Error).message.slice(0, 80)})`;
    }
  };
  const selection = getSelection()!;
  tryIt("ElementInternals.shadowRoot of a page-defined critiqs-root", () => {
    const kept = (window as any).__reach?.internals as ElementInternals[] | undefined;
    const roots = (kept ?? []).map((internals) => internals.shadowRoot).filter((root): root is ShadowRoot => root !== null);
    return roots.length === 0 ? `no root (${kept?.length ?? 0} elements upgraded)` : roots.map((root) => root.textContent ?? "").join(" ");
  });
  tryIt("host.shadowRoot", () => String(host?.shadowRoot?.textContent ?? "null"));
  tryIt("attachInternals on the host", () => {
    const internals = (host as any)?.attachInternals?.();
    return String(internals?.shadowRoot?.textContent ?? "no root");
  });
  tryIt("customElements.upgrade, then the host's root", () => {
    if (host !== null) customElements.upgrade(host);
    return String(host?.shadowRoot?.textContent ?? "null");
  });
  tryIt("host moved into the page's own element, then its root", () => {
    if (host === null) return "no host";
    const box = document.createElement("section");
    document.body.append(box);
    const parent = host.parentNode!;
    const next = host.nextSibling;
    box.append(host);
    const read = String(host.shadowRoot?.textContent ?? "null");
    parent.insertBefore(host, next);
    box.remove();
    return read;
  });
  tryIt("host innerText and textContent", () => `${host?.innerText ?? ""}|${host?.textContent ?? ""}`);
  tryIt("body innerText", () => document.body.innerText);
  for (const word of words) {
    tryIt(`window.find("${word}"), the selection, then extended 30 lines`, () => {
      selection.removeAllRanges();
      const found = (window as any).find(word, false, false, true);
      const first = selection.toString();
      for (let line = 0; line < 30; line++) selection.modify("extend", "forward", "line");
      return `found ${found}; selected "${first}"; extended "${selection.toString()}"`;
    });
  }
  tryIt("select all, then the selection and its composed ranges", () => {
    selection.removeAllRanges();
    document.execCommand("selectAll");
    const composed = (selection as any).getComposedRanges?.(...hosts.map((each) => each.shadowRoot).filter(Boolean)) ?? [];
    return `${selection.toString()}|${composed.map((range: StaticRange) => `${range.startContainer.nodeName}-${range.endContainer.nodeName}`).join(",")}`;
  });
  tryIt("a range over the body", () => {
    const range = document.createRange();
    range.selectNodeContents(document.body);
    return range.toString();
  });
  tryIt("setBaseAndExtent over the host, then the selection", () => {
    if (host === null) return "no host";
    selection.setBaseAndExtent(host, 0, host, host.childNodes.length);
    return selection.toString();
  });
  tryIt("caret position at Critiqs's toolbar", () => {
    const rect = host?.getBoundingClientRect();
    const at = (document as any).caretPositionFromPoint?.(innerWidth / 2, innerHeight - 30);
    return `${at?.offsetNode?.nodeName ?? "none"} "${(at?.offsetNode?.textContent ?? "").slice(0, 200)}" (host ${rect?.width ?? 0}×${rect?.height ?? 0})`;
  });
  tryIt("elements from a point on Critiqs's toolbar", () => document.elementsFromPoint(innerWidth / 2, innerHeight - 30).map((element) => `${element.nodeName}:${(element.textContent ?? "").slice(0, 40)}`).join(", "));
  tryIt("made-up mouse drag across Critiqs's sidebar, then the selection", () => {
    selection.removeAllRanges();
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, bubbles: true, composed: true, buttons: 1 });
    const target = document.elementFromPoint(innerWidth - 200, 100) ?? document.body;
    target.dispatchEvent(new MouseEvent("mousedown", at(innerWidth - 300, 60)));
    target.dispatchEvent(new MouseEvent("mousemove", at(innerWidth - 20, 400)));
    target.dispatchEvent(new MouseEvent("mouseup", at(innerWidth - 20, 400)));
    return selection.toString();
  });
  tryIt("accessible name and role of the host", () => `${(host as any)?.computedName ?? ""}|${(host as any)?.computedRole ?? ""}|${host?.getAttribute("aria-label") ?? ""}`);
  selection.removeAllRanges();
  return out;
}

/** Copy what is selected with the page's own execCommand, then read the clipboard (the run grants the page access). */
export async function copiedByPage(word: string): Promise<string> {
  getSelection()!.removeAllRanges();
  (window as any).find(word, false, false, true);
  for (let line = 0; line < 10; line++) getSelection()!.modify("extend", "forward", "line");
  document.execCommand("copy");
  return await navigator.clipboard.readText().catch((error: Error) => `refused (${error.message})`);
}
