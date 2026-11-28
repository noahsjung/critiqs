// The icon's popup on a page Chrome doesn't let extensions use, such as
// chrome:// pages, the Chrome Web Store, or the PDF viewer. The worker opens
// it only after Chrome refused to add Critiqs to the page; it needs no code
// beyond closing itself when the person presses Escape.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.close();
});
