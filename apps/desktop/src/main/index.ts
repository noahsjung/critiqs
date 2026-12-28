import { app } from "electron";
import { createDefaultExtensionHandlers, startDesktopMain, type DesktopMainOptions } from "./bootstrap.ts";

export { createDefaultExtensionHandlers, startDesktopMain, type DesktopMainOptions };

void startDesktopMain({ extensionHandlers: createDefaultExtensionHandlers() }).catch((error: unknown) => {
  console.error("Failed to start Critiqs Desktop:", error);
  app.exit(1);
});
