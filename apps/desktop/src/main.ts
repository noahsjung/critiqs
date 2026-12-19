export * from "./index.ts";
export {
  createDefaultExtensionHandlers,
  startDesktopMain,
  type DesktopMainOptions,
} from "./main/bootstrap.ts";
export { DesktopExtensionHost } from "./main/extensions.ts";
