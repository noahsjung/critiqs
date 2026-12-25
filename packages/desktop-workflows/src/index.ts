// Combined entrypoint for @critiqs/desktop-workflows.
// Consumers should prefer `@critiqs/desktop-workflows/node` in main processes
// and `@critiqs/desktop-workflows/ui` in renderer / browser bundles.
export * from "./client.ts";
export * from "./node.ts";
export * from "./browser.ts";
