/**
 * Copies `text`, returning whether it worked: the clipboard API, or where a
 * browser refuses it, a selected field and the copy command, which says
 * false when nothing was copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    try {
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

/**
 * Copies text the backend is still sending, in the click that asked for it:
 * where the browser takes a clipboard item whose text is still coming, the
 * click's permission covers the answer; elsewhere it is copied once it
 * arrives. Gives the text and whether it was copied; throws when `text` does.
 */
export async function copyPending(text: Promise<string>): Promise<{ text: string; copied: boolean }> {
  let copied = false;
  if (typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) })]);
      copied = true;
    } catch {
      // Copied below, once the text is here.
    }
  }
  const value = await text;
  if (!copied) copied = await copyText(value);
  return { text: value, copied };
}
