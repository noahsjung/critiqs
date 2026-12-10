export declare const USAGE: string;
export interface CommandOptions {
  command: "init" | "doctor" | "mcp" | "sign-in" | "sign-out" | null;
  projectId: string | null;
  /** Optional `--project <id>` flag value. */
  project: string | null;
  dir: string;
  dryRun: boolean;
  /** "cloud", "own-convex", "self-hosted:sqlite", "self-hosted:postgres", or a backend URL. */
  target: string | null;
  name: string | null;
  org: string | null;
  reviewUrl: string | null;
  help: boolean;
  entry: string | null;
  mount: string | null;
  signIn: "remote" | "browser" | null;
  newProject: boolean;
  json: boolean;
  /** The .env file to set an environment-backed project ID in, relative to `dir`. */
  envFile: string | null;
}
export declare function parseCommand(argv: string[]): CommandOptions | { error: string };
export declare function runCli(
  argv: string[],
  options?: {
    cwd?: string;
    print?: (message: string) => void;
    /** Stand-ins for `init`, `sign-in`, and `sign-out`. */
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    ask?: ((question: string, options?: { hidden?: boolean }) => Promise<string>) | null;
  },
): Promise<number>;
