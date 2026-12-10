import type { Written } from "./app.mjs";
import type { CommandOptions } from "./cli.d.mts";
import type { FrameworkAdapter } from "./frameworks/types.d.mts";
import type { Fetch, Stage } from "./setup.d.mts";

export declare const SELF_HOSTED_PROJECT_ID_PATTERN: RegExp;
export declare const CLOUD_PROJECTS_NOTE: string;
export declare const SELF_HOSTED_PROJECTS_NOTE: string;

export declare function generateSelfHostedProjectId(): string;
export declare function isSelfHostedProjectId(id: string): boolean;
export declare function parseSelfHostedTarget(target: string | null): "sqlite" | "postgres" | null;
export declare function chooseHosting(io: { ask(question: string, options?: { hidden?: boolean }): Promise<string> }): Promise<"cloud" | "self-hosted:sqlite" | "self-hosted:postgres" | "own-convex">;
export declare function defaultSelfHostedBasePath(root: string, adapter: FrameworkAdapter): string;

export interface ServerScaffoldPlan {
  file: string;
  source: string;
  basePath: string;
  wiredInRouter: boolean;
  mountHint: string | null;
  needsAuthConfig: boolean;
  serverImport: string;
  needsDirectCritiqsInstall: boolean;
}

export interface ServerScaffoldResult {
  ok: true;
  action: "created" | "existing";
  file: string;
  basePath: string;
  wiredInRouter: boolean;
  mountHint: string | null;
  needsAuthConfig: boolean;
  needsDirectCritiqsInstall: boolean;
  message: string;
}

export declare function planServerScaffold(args: {
  root: string;
  adapter: FrameworkAdapter;
  database: "sqlite" | "postgres";
  basePath: string;
  projectId: string;
  projectName: string;
  envVar: string | null;
  reviewUrl?: string | null;
  usageFile?: string | null;
}): ServerScaffoldPlan;

export interface SelfHostedSetupResult {
  connected?: false;
  selfHosted: true;
  database: "sqlite" | "postgres" | null;
  projectId: string;
  projectName: string;
  backendUrl: string;
  written: Written;
  scaffold: ServerScaffoldResult | null;
  serverStatus: "found" | "missing" | "restricted" | null;
  reviewAddress: string | null;
  reused: boolean;
}

export interface SelfHostedConnectedResult {
  connected: { projectId: string; backendUrl: string; env?: { name: string; file: string | null } };
  backendUrl: string;
  selfHosted: true;
  database: "sqlite" | "postgres" | null;
}

export declare function setupSelfHosted(args: {
  root: string;
  cwd?: string;
  database?: "sqlite" | "postgres";
  backendUrl?: string | null;
  projectId?: string | null;
  name?: string;
  reviewUrl?: string;
  env?: Record<string, string | undefined>;
  entry?: string | null;
  mount?: string | null;
  newProject?: boolean;
  envFile?: string | null;
  dryRun?: boolean;
  fetchFn?: Fetch;
}): Promise<SelfHostedSetupResult | SelfHostedConnectedResult>;

export declare function selfHostedReadiness(result: {
  written: Written;
  scaffold: ServerScaffoldResult | null;
  database: "sqlite" | "postgres" | null;
  projectId: string;
  projectName: string;
  backendUrl: string;
  reviewAddress?: string | null;
  serverStatus?: "found" | "missing" | "restricted" | null;
}): Stage[];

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
