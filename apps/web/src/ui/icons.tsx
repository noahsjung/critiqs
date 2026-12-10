// The website's own small icons, drawn as the panel's are (packages/react/src/ui/icons.tsx):
// 16 px, a 1.5 px stroke in the text's color, round ends. Use the panel's where it has one.
const base = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Rows: the Projects page's list layout. */
export const RowsIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" /></svg>
);
/** Tiles: the Projects page's grid layout. */
export const TilesIcon = () => (
  <svg {...base} aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></svg>
);
/** A site of a project. */
export const GlobeIcon = () => (
  <svg {...base} aria-hidden="true"><circle cx="8" cy="8" r="5.75" /><path d="M2.5 8h11M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z" /></svg>
);
/** A link to copy. */
export const LinkIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.6.6" /><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.6-.6" /></svg>
);
/** Settings to manage, such as a project's sites. */
export const SettingsIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></svg>
);
/** Opens outside Critiqs, in a new tab. */
export const ExternalIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L8 8" /><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" /></svg>
);
/** A picture, such as a project's thumbnail. */
export const ImageIcon = () => (
  <svg {...base} aria-hidden="true"><rect x="2.25" y="3" width="11.5" height="10" rx="1.5" /><circle cx="6" cy="6.5" r="1.1" /><path d="M2.5 11.5l3.2-3 2.3 2.1 2.2-2.1 3.3 3" /></svg>
);
/** Code to install: a project's setup page. */
export const CodeIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" /></svg>
);
/** Delete an item, such as a project. */
export const TrashIcon = () => (
  <svg {...base} aria-hidden="true"><path d="M3 4.5h10M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1" /></svg>
);
