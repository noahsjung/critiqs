import { mock, onTestFinished } from "bun:test";
import * as frameworks from "../bin/frameworks/index.mjs";
import type { FrameworkAdapter } from "../bin/frameworks/types.d.mts";
import { runInit } from "../bin/init.mjs";
import { beginSetup } from "../bin/setup.mjs";

const originalFrameworks = Object.freeze({ ...frameworks });

export function useFrameworks(...adapters: FrameworkAdapter[]) {
  mock.module("../bin/frameworks/index.mjs", () => ({
    FRAMEWORKS: adapters,
    detectApp: (root: string) => adapters.find((adapter) => adapter.detect(root)) ?? null,
  }));
  onTestFinished(() => {
    mock.module("../bin/frameworks/index.mjs", () => originalFrameworks);
  });
}

export function initIn(env: Record<string, string>, root: string, ...args: string[]) {
  const lines: string[] = [];
  const code = runInit(["init", ...args], { cwd: root, print: (line) => void lines.push(line), env });
  return { code, output: lines.join("\n") };
}

export const init = (root: string, ...args: string[]) => initIn({}, root, ...args);

export async function begin(args: Parameters<typeof beginSetup>[0]) {
  const setup = await beginSetup(args);
  if (setup.connected !== undefined) throw new Error("Expected setup to sign in.");
  return setup;
}

export function projectHealth(projectId: string) {
  return (async (url: string) => {
    if (url.endsWith("/critiqs/config")) return Response.json({ signInUrl: "https://brazen-snail-591.convex.site", protocol: 5 });
    if (!url.includes("/critiqs/health")) return new Response("Not found", { status: 404 });
    const asked = new URL(url).searchParams.get("projectId");
    return Response.json({ protocol: 5, signIn: "email", email: true, mentionEmails: {}, ...(asked === null ? {} : { project: asked === projectId ? "found" : "missing" }) });
  }) as unknown as typeof fetch;
}
