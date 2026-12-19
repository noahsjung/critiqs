import type { DesktopShellApi } from "../shared/ipc.ts";

declare global {
  interface Window {
    critiqsDesktop?: DesktopShellApi;
  }
}

export {};
