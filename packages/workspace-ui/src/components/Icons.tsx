const base = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Rows: the Projects page's list layout. */
export const RowsIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
  </svg>
);

/** Tiles: the Projects page's grid layout. */
export const TilesIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
    <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
    <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
    <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
  </svg>
);

/** A site of a project. */
export const GlobeIcon = () => (
  <svg {...base} aria-hidden="true">
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.5 8h11M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z" />
  </svg>
);

/** Settings to manage, such as a project's sites. */
export const SettingsIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </svg>
);

/** A picture, such as a project's thumbnail. */
export const ImageIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="2.25" y="3" width="11.5" height="10" rx="1.5" />
    <circle cx="6" cy="6.5" r="1.1" />
    <path d="M2.5 11.5l3.2-3 2.3 2.1 2.2-2.1 3.3 3" />
  </svg>
);

/** Code to install: a project's setup page. */
export const CodeIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />
  </svg>
);

/** Delete an item, such as a project. */
export const TrashIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M3 4.5h10M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1" />
  </svg>
);

/** Copy text or a command. */
export const CopyIcon = ({ className = "icon i-copy" }: { className?: string }) => (
  <svg {...base} strokeWidth={1.4} className={className} aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5" />
  </svg>
);

/** Confirmation checkmark. */
export const CheckIcon = ({ className = "icon i-check" }: { className?: string }) => (
  <svg {...base} strokeWidth={1.8} className={className} aria-hidden="true">
    <path d="M3 8.5l3.5 3.5L13 4.5" />
  </svg>
);

/** A local folder. */
export const FolderIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.4 1.5H12.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
  </svg>
);

/** A terminal or dev-server command. */
export const TerminalIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
    <path d="M4.75 6.25L6.75 8l-2 1.75M8.25 10h3" />
  </svg>
);

/** Opens a destination in an external browser or window. */
export const ExternalLinkIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5" />
    <path d="M12.5 9v3a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V5A1.5 1.5 0 0 1 4 3.5h3" />
  </svg>
);

/** Highlights AI or automated assistance. */
export const SparklesIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M8 2.25l1.35 3.9L13.25 7.5l-3.9 1.35L8 12.75l-1.35-3.9-3.9-1.35 3.9-1.35z" />
    <path d="M12.75 11l.45 1.3 1.3.45-1.3.45-.45 1.3-.45-1.3-1.3-.45 1.3-.45z" />
  </svg>
);

/** Reloads a view or preview. */
export const RefreshIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M13.25 8a5.25 5.25 0 1 1-1.35-3.5L13.5 6" />
    <path d="M13.5 2.75V6h-3.25" />
  </svg>
);

/** Navigate back. */
export const ArrowLeftIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M13 8H3M7 4L3 8l4 4" />
  </svg>
);

/** Navigate forward. */
export const ArrowRightIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M3 8h10M9 4l4 4-4 4" />
  </svg>
);

/** Desktop viewport preset. */
export const MonitorIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="2" y="2.75" width="12" height="8" rx="1.5" />
    <path d="M6 13.25h4M8 10.75v2.5" />
  </svg>
);

/** Tablet viewport preset. */
export const TabletIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="3" y="2" width="10" height="12" rx="1.5" />
    <circle cx="8" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
  </svg>
);

/** Mobile viewport preset. */
export const SmartphoneIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="4.5" y="2" width="7" height="12" rx="1.5" />
    <circle cx="8" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
  </svg>
);

/** Toggle a sidebar panel. */
export const SidebarIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M10 3v10" />
  </svg>
);

/** Add a new item. */
export const PlusIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

/** Tools, diagnostics, or repair. */
export const WrenchIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M10.2 3.2a3 3 0 0 0-3.6 4.2L3 11a1.4 1.4 0 0 0 2 2l3.6-3.6a3 3 0 0 0 4.2-3.6l-1.9 1.9-2-2z" />
  </svg>
);

/** Secure or private access. */
export const LockIcon = () => (
  <svg {...base} aria-hidden="true">
    <rect x="3.25" y="7" width="9.5" height="6.5" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

/** Protection or trust status. */
export const ShieldIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M8 2.25l5 1.8v3.7c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6v-3.7z" />
  </svg>
);

/** Expand a dropdown menu or section. */
export const ChevronDownIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M4 6l4 4 4-4" />
  </svg>
);

/** Overflow menu button (ellipsis). */
export const MoreIcon = () => (
  <svg {...base} aria-hidden="true">
    <circle cx="3.5" cy="8" r=".8" fill="currentColor" />
    <circle cx="8" cy="8" r=".8" fill="currentColor" />
    <circle cx="12.5" cy="8" r=".8" fill="currentColor" />
  </svg>
);

/** Back chevron for navigation links. */
export const BackIcon = () => (
  <svg {...base} aria-hidden="true">
    <path d="M10 3L5 8l5 5" />
  </svg>
);
