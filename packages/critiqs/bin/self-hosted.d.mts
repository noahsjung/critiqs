import type { CommandOptions } from "./cli.d.mts";
import type { Fetch } from "./setup.d.mts";

export declare const SELF_HOSTED_PROJECT_ID_PATTERN: RegExp;
export declare const CLOUD_PROJECTS_NOTE: string;
export declare const SELF_HOSTED_PROJECTS_NOTE: string;

export declare function parseSelfHostedTarget(target: string | null): "sqlite" | "postgres" | null;

export declare function maybeRunSelfHostedSetup(
  options: CommandOptions,
  context: {
    root: string;
    cwd: string;
    io: { ask(question: string, options?: { hidden?: boolean }): Promise<string> } | null;
    print: (message: string) => void;
    say: (message: string) => void;
    env?: Record<string, string | undefined>;
    fetchFn?: Fetch;
    printChecks: (checks: { status: string; name: string; detail: string }[], print: (message: string) => void) => void;
  },
): Promise<{ handled: true; code: number } | { handled: false; target: string | null }>;
