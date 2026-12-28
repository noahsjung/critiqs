// Pure, Node-free starter template metadata and file rendering for Critiqs Desktop.
import { isValidHttpUrl, type StarterTemplateId, type StarterTemplateInfo } from "./client.ts";

/** Pinned Critiqs package version matching this workspace release (never "latest"). */
export const DEFAULT_CRITIQS_VERSION = "0.8.0";

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_SLUG_LENGTH = 64;
const FALLBACK_SLUG = "critiqs-prototype";

export interface StarterTemplateFile {
  relativePath: string;
  content: string;
}

export interface RenderStarterTemplateInput {
  templateId: StarterTemplateId;
  projectName: string;
  projectId: string;
  backendUrl?: string | null;
  critiqsVersion?: string;
}

export const STARTER_TEMPLATES: readonly StarterTemplateInfo[] = [
  {
    id: "react-vite",
    name: "React + Vite",
    tagline: "Minimal React and Vite prototype wired to Critiqs via VITE_CRITIQS_PROJECT_ID.",
    frameworkLabel: "React · Vite",
    defaultDevCommand: "npm run dev",
    requiresInstall: true,
    filesSummary: [
      "package.json",
      "index.html",
      "vite.config.ts",
      "tsconfig.json",
      "src/main.tsx",
      "src/App.tsx",
      "src/styles.css",
      "src/vite-env.d.ts",
      ".env.local",
      ".env.example",
      ".gitignore",
    ],
  },
  {
    id: "nextjs-app",
    name: "Next.js App Router",
    tagline: "Minimal Next.js App Router prototype wired to Critiqs via NEXT_PUBLIC_CRITIQS_PROJECT_ID.",
    frameworkLabel: "Next.js · App Router",
    defaultDevCommand: "npm run dev",
    requiresInstall: true,
    filesSummary: [
      "package.json",
      "next.config.mjs",
      "tsconfig.json",
      "app/layout.tsx",
      "app/page.tsx",
      "app/globals.css",
      ".env.local",
      ".env.example",
      ".gitignore",
    ],
  },
  {
    id: "plain-html",
    name: "Plain HTML",
    tagline: "Zero-build HTML, CSS, and JavaScript page with the pinned Critiqs script tag.",
    frameworkLabel: "HTML · CSS · JS",
    defaultDevCommand: "Built-in static server",
    requiresInstall: false,
    filesSummary: ["index.html", "styles.css", "app.js"],
  },
];

/** Returns fresh copies of all starter template metadata entries. */
export function listStarterTemplates(): StarterTemplateInfo[] {
  return STARTER_TEMPLATES.map((template) => ({
    ...template,
    filesSummary: [...template.filesSummary],
  }));
}

/** Converts a display project name into a safe lowercase npm package and folder slug. */
export function slugifyProjectName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (normalized === "") return FALLBACK_SLUG;
  const trimmed = normalized.slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, "");
  return trimmed === "" ? FALLBACK_SLUG : trimmed;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function validateCritiqsVersion(version: string): string {
  if (!EXACT_VERSION_PATTERN.test(version)) {
    throw new Error(
      `Invalid Critiqs version "${version}". Use an exact semantic version like "${DEFAULT_CRITIQS_VERSION}", never "latest".`,
    );
  }
  return version;
}

function normalizeBackendUrl(backendUrl?: string | null): string | null {
  if (backendUrl == null) return null;
  const trimmed = backendUrl.trim();
  if (trimmed === "") return null;
  if (!isValidHttpUrl(trimmed)) {
    throw new Error(`Invalid backend URL "${trimmed}". Use an http:// or https:// URL.`);
  }
  return trimmed;
}

function assertSingleLineValue(value: string, label: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`${label} cannot contain line breaks or null bytes.`);
  }
  return value;
}

function renderCritiqsJsx(expression: string, backendUrl: string | null, indent: string): string {
  if (backendUrl === null) {
    return `${indent}<Critiqs projectId={${expression}} requireProjectId />`;
  }
  return [
    `${indent}<Critiqs`,
    `${indent}  projectId={${expression}}`,
    `${indent}  backend={${JSON.stringify(backendUrl)}}`,
    `${indent}  requireProjectId`,
    `${indent}/>`,
  ].join("\n");
}

function renderReactViteFiles(
  displayName: string,
  slug: string,
  projectId: string,
  backendUrl: string | null,
  version: string,
): StarterTemplateFile[] {
  const escapedTitle = escapeHtml(displayName);
  const projectNameLiteral = JSON.stringify(displayName);
  const pkg = {
    name: slug,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      dev: "vite",
      build: "vite build",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "critiqs-react": `^${version}`,
      react: "^19.3.1",
      "react-dom": "^19.3.1",
    },
    devDependencies: {
      "@types/react": "^19.3.3",
      "@types/react-dom": "^19.3.0",
      "@vitejs/plugin-react": "^6.3.0",
      typescript: "^5.8.0",
      vite: "^8.4.0",
    },
  };

  return [
    {
      relativePath: "package.json",
      content: `${JSON.stringify(pkg, null, 2)}\n`,
    },
    {
      relativePath: "index.html",
      content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedTitle}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
    },
    {
      relativePath: "vite.config.ts",
      content: `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
});
`,
    },
    {
      relativePath: "tsconfig.json",
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            lib: ["ES2023", "DOM", "DOM.Iterable"],
            module: "ESNext",
            moduleResolution: "Bundler",
            jsx: "react-jsx",
            strict: true,
            noUncheckedIndexedAccess: true,
            noEmit: true,
            skipLibCheck: true,
            isolatedModules: true,
            allowImportingTsExtensions: true,
          },
          include: ["src", "vite.config.ts"],
        },
        null,
        2,
      )}\n`,
    },
    {
      relativePath: "src/main.tsx",
      content: `import { Critiqs } from "critiqs-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const rootElement = document.getElementById("root");
if (rootElement !== null) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
${renderCritiqsJsx("import.meta.env.VITE_CRITIQS_PROJECT_ID", backendUrl, "      ")}
    </StrictMode>,
  );
}
`,
    },
    {
      relativePath: "src/App.tsx",
      content: `import { useState } from "react";

const PROJECT_NAME = ${projectNameLiteral};

type TabId = "overview" | "details" | "activity";

const TAB_COPY: Record<TabId, { heading: string; body: string }> = {
  overview: {
    heading: "Overview",
    body: "Switch tabs to preview different states and pin comments on any region.",
  },
  details: {
    heading: "Details",
    body: "Replace this panel with the layout, copy, or controls you want to review.",
  },
  activity: {
    heading: "Activity",
    body: "Track open iterations and compare decisions as the prototype evolves.",
  },
};

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [counter, setCounter] = useState(0);
  const current = TAB_COPY[activeTab];

  return (
    <main className="page">
      <header className="hero" data-critiqs-id="hero">
        <p className="eyebrow">Prototype</p>
        <h1>{PROJECT_NAME}</h1>
        <p className="subtitle">Interactive React + Vite starter wired to Critiqs.</p>
      </header>

      <nav className="tabs" aria-label="Views" data-critiqs-id="view-tabs">
        {(["overview", "details", "activity"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className="tab"
            aria-pressed={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            data-critiqs-id={\`tab-\${tab}\`}
          >
            {TAB_COPY[tab].heading}
          </button>
        ))}
      </nav>

      <section className="panel" data-critiqs-id="primary-panel">
        <h2>{current.heading}</h2>
        <p>{current.body}</p>
        <button
          type="button"
          className="action"
          data-critiqs-id="primary-action"
          onClick={() => setCounter((value) => value + 1)}
        >
          Sample action ({counter})
        </button>
      </section>
    </main>
  );
}
`,
    },
    {
      relativePath: "src/styles.css",
      content: `:root {
  --text: #1d1d1f;
  --muted: #6e6e73;
  --border: #e3e3e8;
  --surface: #f6f6f8;
  --panel: #ffffff;
  --accent: #2f5bd3;
  color: var(--text);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
}

body {
  margin: 0;
  background: var(--surface);
}

.page {
  max-width: 720px;
  padding: 40px 24px 96px;
}

.eyebrow {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

h1 {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 600;
}

h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}

.subtitle {
  margin: 0 0 24px;
  color: var(--muted);
}

.tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.tab {
  margin-bottom: -1px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--muted);
  font: inherit;
  cursor: pointer;
}

.tab[aria-pressed="true"] {
  border-bottom-color: var(--accent);
  color: var(--text);
  font-weight: 500;
}

.panel {
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}

.panel p {
  margin: 0 0 16px;
  color: var(--muted);
  line-height: 1.5;
}

.action {
  padding: 8px 14px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--accent);
  color: #ffffff;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
`,
    },
    {
      relativePath: "src/vite-env.d.ts",
      content: `/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CRITIQS_PROJECT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
`,
    },
    {
      relativePath: ".env.local",
      content: `VITE_CRITIQS_PROJECT_ID=${projectId}\n`,
    },
    {
      relativePath: ".env.example",
      content: "VITE_CRITIQS_PROJECT_ID=\n",
    },
    {
      relativePath: ".gitignore",
      content: "node_modules\ndist\n.env.local\n",
    },
  ];
}

function renderNextJsFiles(
  displayName: string,
  slug: string,
  projectId: string,
  backendUrl: string | null,
  version: string,
): StarterTemplateFile[] {
  const projectNameLiteral = JSON.stringify(displayName);
  const pkg = {
    name: slug,
    private: true,
    version: "0.0.0",
    scripts: {
      dev: "next dev",
      build: "next build",
      start: "next start",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "critiqs-react": `^${version}`,
      next: "^15.3.0",
      react: "^19.3.1",
      "react-dom": "^19.3.1",
    },
    devDependencies: {
      "@types/node": "^22.0.0",
      "@types/react": "^19.3.3",
      "@types/react-dom": "^19.3.0",
      typescript: "^5.8.0",
    },
  };

  return [
    {
      relativePath: "package.json",
      content: `${JSON.stringify(pkg, null, 2)}\n`,
    },
    {
      relativePath: "next.config.mjs",
      content: `/** @type {import("next").NextConfig} */
const nextConfig = {};

export default nextConfig;
`,
    },
    {
      relativePath: "tsconfig.json",
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            lib: ["ES2023", "DOM", "DOM.Iterable"],
            module: "ESNext",
            moduleResolution: "Bundler",
            jsx: "preserve",
            strict: true,
            noUncheckedIndexedAccess: true,
            noEmit: true,
            skipLibCheck: true,
            esModuleInterop: true,
            resolveJsonModule: true,
            isolatedModules: true,
            incremental: true,
            plugins: [{ name: "next" }],
          },
          include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
          exclude: ["node_modules"],
        },
        null,
        2,
      )}\n`,
    },
    {
      relativePath: "app/layout.tsx",
      content: `import { Critiqs } from "critiqs-react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: ${projectNameLiteral},
  description: "Next.js App Router prototype wired to Critiqs.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
${renderCritiqsJsx("process.env.NEXT_PUBLIC_CRITIQS_PROJECT_ID", backendUrl, "        ")}
      </body>
    </html>
  );
}
`,
    },
    {
      relativePath: "app/page.tsx",
      content: `"use client";

import { useState } from "react";

const PROJECT_NAME = ${projectNameLiteral};

type TabId = "overview" | "details" | "activity";

const TAB_COPY: Record<TabId, { heading: string; body: string }> = {
  overview: {
    heading: "Overview",
    body: "Switch tabs to preview different states and pin comments on any region.",
  },
  details: {
    heading: "Details",
    body: "Replace this panel with the layout, copy, or controls you want to review.",
  },
  activity: {
    heading: "Activity",
    body: "Track open iterations and compare decisions as the prototype evolves.",
  },
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [counter, setCounter] = useState(0);
  const current = TAB_COPY[activeTab];

  return (
    <main className="page">
      <header className="hero" data-critiqs-id="hero">
        <p className="eyebrow">Prototype</p>
        <h1>{PROJECT_NAME}</h1>
        <p className="subtitle">Interactive Next.js App Router starter wired to Critiqs.</p>
      </header>

      <nav className="tabs" aria-label="Views" data-critiqs-id="view-tabs">
        {(["overview", "details", "activity"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className="tab"
            aria-pressed={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            data-critiqs-id={\`tab-\${tab}\`}
          >
            {TAB_COPY[tab].heading}
          </button>
        ))}
      </nav>

      <section className="panel" data-critiqs-id="primary-panel">
        <h2>{current.heading}</h2>
        <p>{current.body}</p>
        <button
          type="button"
          className="action"
          data-critiqs-id="primary-action"
          onClick={() => setCounter((value) => value + 1)}
        >
          Sample action ({counter})
        </button>
      </section>
    </main>
  );
}
`,
    },
    {
      relativePath: "app/globals.css",
      content: `:root {
  --text: #1d1d1f;
  --muted: #6e6e73;
  --border: #e3e3e8;
  --surface: #f6f6f8;
  --panel: #ffffff;
  --accent: #2f5bd3;
  color: var(--text);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
}

body {
  margin: 0;
  background: var(--surface);
}

.page {
  max-width: 720px;
  padding: 40px 24px 96px;
}

.eyebrow {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

h1 {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 600;
}

h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}

.subtitle {
  margin: 0 0 24px;
  color: var(--muted);
}

.tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.tab {
  margin-bottom: -1px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--muted);
  font: inherit;
  cursor: pointer;
}

.tab[aria-pressed="true"] {
  border-bottom-color: var(--accent);
  color: var(--text);
  font-weight: 500;
}

.panel {
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}

.panel p {
  margin: 0 0 16px;
  color: var(--muted);
  line-height: 1.5;
}

.action {
  padding: 8px 14px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--accent);
  color: #ffffff;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
`,
    },
    {
      relativePath: ".env.local",
      content: `NEXT_PUBLIC_CRITIQS_PROJECT_ID=${projectId}\n`,
    },
    {
      relativePath: ".env.example",
      content: "NEXT_PUBLIC_CRITIQS_PROJECT_ID=\n",
    },
    {
      relativePath: ".gitignore",
      content: "node_modules\n.next\n.env.local\n",
    },
  ];
}

function renderPlainHtmlFiles(
  displayName: string,
  projectId: string,
  backendUrl: string | null,
  version: string,
): StarterTemplateFile[] {
  const escapedTitle = escapeHtml(displayName);
  const escapedProjectId = escapeHtml(projectId);
  const backendAttr = backendUrl === null ? "" : `\n      data-backend="${escapeHtml(backendUrl)}"`;

  return [
    {
      relativePath: "index.html",
      content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedTitle}</title>
    <link rel="stylesheet" href="./styles.css" />
    <script
      src="https://cdn.jsdelivr.net/npm/critiqs@${version}/dist/critiqs.js"
      data-project-id="${escapedProjectId}"${backendAttr}
      async
    ></script>
  </head>
  <body>
    <main class="page">
      <header class="hero" data-critiqs-id="hero">
        <p class="eyebrow">Prototype</p>
        <h1>${escapedTitle}</h1>
        <p class="subtitle">Static HTML starter wired to Critiqs.</p>
      </header>

      <nav class="tabs" aria-label="Views" data-critiqs-id="view-tabs">
        <button type="button" class="tab" data-tab="overview" aria-pressed="true" data-critiqs-id="tab-overview">
          Overview
        </button>
        <button type="button" class="tab" data-tab="details" aria-pressed="false" data-critiqs-id="tab-details">
          Details
        </button>
        <button type="button" class="tab" data-tab="activity" aria-pressed="false" data-critiqs-id="tab-activity">
          Activity
        </button>
      </nav>

      <section class="panel" data-critiqs-id="primary-panel">
        <h2 id="panel-heading">Overview</h2>
        <p id="panel-body">Switch tabs to preview different states and pin comments on any region.</p>
        <button type="button" class="action" id="primary-action" data-critiqs-id="primary-action">
          Sample action (0)
        </button>
      </section>
    </main>
    <script src="./app.js" defer></script>
  </body>
</html>
`,
    },
    {
      relativePath: "styles.css",
      content: `:root {
  --text: #1d1d1f;
  --muted: #6e6e73;
  --border: #e3e3e8;
  --surface: #f6f6f8;
  --panel: #ffffff;
  --accent: #2f5bd3;
  color: var(--text);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
}

body {
  margin: 0;
  background: var(--surface);
}

.page {
  max-width: 720px;
  padding: 40px 24px 96px;
}

.eyebrow {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

h1 {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 600;
}

h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}

.subtitle {
  margin: 0 0 24px;
  color: var(--muted);
}

.tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.tab {
  margin-bottom: -1px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--muted);
  font: inherit;
  cursor: pointer;
}

.tab[aria-pressed="true"] {
  border-bottom-color: var(--accent);
  color: var(--text);
  font-weight: 500;
}

.panel {
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}

.panel p {
  margin: 0 0 16px;
  color: var(--muted);
  line-height: 1.5;
}

.action {
  padding: 8px 14px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--accent);
  color: #ffffff;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
`,
    },
    {
      relativePath: "app.js",
      content: `const TAB_COPY = {
  overview: {
    heading: "Overview",
    body: "Switch tabs to preview different states and pin comments on any region.",
  },
  details: {
    heading: "Details",
    body: "Replace this panel with the layout, copy, or controls you want to review.",
  },
  activity: {
    heading: "Activity",
    body: "Track open iterations and compare decisions as the prototype evolves.",
  },
};

let activeTab = "overview";
let counter = 0;

function reportContext() {
  if (typeof window.Critiqs?.setContext === "function") {
    window.Critiqs.setContext({
      screen: "home",
      viewState: { tab: activeTab },
    });
  }
}

function selectTab(nextTab) {
  const copy = TAB_COPY[nextTab];
  if (!copy) return;
  activeTab = nextTab;

  const heading = document.getElementById("panel-heading");
  const body = document.getElementById("panel-body");
  if (heading) heading.textContent = copy.heading;
  if (body) body.textContent = copy.body;

  for (const button of document.querySelectorAll("[data-tab]")) {
    button.setAttribute("aria-pressed", String(button.getAttribute("data-tab") === nextTab));
  }

  reportContext();
}

for (const button of document.querySelectorAll("[data-tab]")) {
  button.addEventListener("click", () => {
    selectTab(button.getAttribute("data-tab"));
  });
}

const actionButton = document.getElementById("primary-action");
if (actionButton) {
  actionButton.addEventListener("click", () => {
    counter += 1;
    actionButton.textContent = \`Sample action (\${counter})\`;
  });
}

document.addEventListener("critiqs:ready", reportContext);
reportContext();
`,
    },
  ];
}

/** Renders all starter files for the requested template, escaping HTML and JS values cleanly. */
export function renderStarterTemplateFiles(input: RenderStarterTemplateInput): StarterTemplateFile[] {
  const version = validateCritiqsVersion(input.critiqsVersion ?? DEFAULT_CRITIQS_VERSION);
  const backendUrl = normalizeBackendUrl(input.backendUrl);
  const projectId = assertSingleLineValue(input.projectId.trim(), "Project ID");
  const displayName = input.projectName.trim() || "Critiqs prototype";
  const slug = slugifyProjectName(displayName);

  switch (input.templateId) {
    case "react-vite":
      return renderReactViteFiles(displayName, slug, projectId, backendUrl, version);
    case "nextjs-app":
      return renderNextJsFiles(displayName, slug, projectId, backendUrl, version);
    case "plain-html":
      return renderPlainHtmlFiles(displayName, projectId, backendUrl, version);
    default: {
      const _exhaustive: never = input.templateId;
      throw new Error(`Unknown starter template "${String(_exhaustive)}".`);
    }
  }
}
