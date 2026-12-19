import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopApp } from "./DesktopApp.tsx";
import { DESKTOP_STYLES } from "./styles.ts";

const STYLE_ID = "critiqs-desktop-styles";
if (document.getElementById(STYLE_ID) === null) {
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = DESKTOP_STYLES;
  document.head.appendChild(style);
}

const rootElement = document.getElementById("root");
if (rootElement !== null) {
  createRoot(rootElement).render(
    <StrictMode>
      <DesktopApp />
    </StrictMode>,
  );
}
