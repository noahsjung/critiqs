import type { FrameworkAdapter } from "./types.d.mts";

export interface JsxAttribute {
  name: string;
  start: number;
  nameEnd: number;
  /** null for a bare attribute such as `<Critiqs projectId />`. */
  value: { kind: "string" | "expression" | "element"; start: number; end: number } | null;
}

export interface JsxElement {
  /** Index of `<`. */
  start: number;
  /** Index right after the tag name. */
  nameEnd: number;
  /** Index right after the opening element's `>`. */
  end: number;
  line: number;
  attributes: JsxAttribute[];
  /** Index right after the last spread prop such as `{...props}`, or null when there is none. */
  spreadEnd: number | null;
}

export type ProjectIdPlan =
  | { action: "insert" | "replace"; source: string; line: number }
  | { action: "unchanged" | "expression" | "spread"; line: number };

/** Any JSX element, with where its children close (`close` is null for `<X />`). */
export interface AnyJsxElement {
  name: string;
  start: number;
  openEnd: number;
  end: number;
  /** How many elements enclose it. */
  depth: number;
  close: { start: number; end: number } | null;
}

export declare const IGNORED_DIRECTORIES: ReadonlySet<string>;
export declare const ENV_FILES: string[];
export declare function findSourceFiles(root: string): string[];
export declare function scanSource(
  source: string,
  options?: { jsx?: boolean; tagName?: string | string[] },
): { elements: JsxElement[]; all: AnyJsxElement[]; comments: [number, number][]; literals: [number, number][] };
export declare function findCritiqsElements(source: string, options?: { jsx?: boolean }): JsxElement[];
export declare function planProjectId(source: string, element: JsxElement, projectId: string): ProjectIdPlan;
export declare function findCritiqsUsages(root: string): { file: string; source: string; element: JsxElement }[];
export declare function changedLines(before: string, after: string): string[];
export declare function configFile(root: string, name: string): string | null;
export declare function usesVite(root: string): boolean;
export declare function jsxAdapter(options: {
  id: "react" | "next";
  name: string;
  detect: (root: string) => boolean;
  build: (root: string) => "vite" | "next" | null;
}): FrameworkAdapter;
