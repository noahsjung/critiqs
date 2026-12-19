import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef } from "react";

interface IconProps {
  size?: number;
}

function iconAttrs(size: number) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
}

export const BackIcon = ({ size = 16 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M10 3L5 8l5 5" />
  </svg>
);

export const CloseIcon = ({ size = 16 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const FolderIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H6l1.5 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
  </svg>
);

export const CheckCircleIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M5.5 8.2l1.8 1.8 3.3-3.6" />
  </svg>
);

export const AlertTriangleIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M7.13 2.8a1 1 0 0 1 1.74 0l5.2 9.1A1 1 0 0 1 13.2 13.4H2.8a1 1 0 0 1-.87-1.5z" />
    <path d="M8 6.2v3.1M8 11.2v.1" />
  </svg>
);

export const XCircleIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />
  </svg>
);

export const InfoIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7v4M8 4.8v.2" />
  </svg>
);

export const PlayIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M4.5 3.5l8 4.5-8 4.5z" />
  </svg>
);

export const SquareIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <rect x="4" y="4" width="8" height="8" rx="1" />
  </svg>
);

export const RotateCwIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M13 8a5 5 0 1 1-1.46-3.54" />
    <path d="M13 2.5v2.7h-2.7" />
  </svg>
);

export const ExternalLinkIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M9.5 2.5h4v4" />
    <path d="M7.5 8.5l6-6" />
    <path d="M12.5 9v3a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V5A1.5 1.5 0 0 1 4 3.5h3" />
  </svg>
);

export const CopyIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
  </svg>
);

export const SearchIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.4 10.4L14 14" />
  </svg>
);

export const ChevronRightIcon = ({ size = 16 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M6 3.5L10.5 8 6 12.5" />
  </svg>
);

export const ChevronDownIcon = ({ size = 16 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export const TrashIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8A1.5 1.5 0 0 0 6.6 14h2.8a1.5 1.5 0 0 0 1.5-1.5l.6-8" />
  </svg>
);

export const GlobeIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M2.2 8h11.6M8 2a9.5 9.5 0 0 0 0 12M8 2a9.5 9.5 0 0 1 0 12" />
  </svg>
);

export const LayersIcon = ({ size = 14 }: IconProps) => (
  <svg {...iconAttrs(size)}>
    <path d="M8 2.5L2.5 5.5 8 8.5l5.5-3z" />
    <path d="M2.5 8.5L8 11.5l5.5-3" />
    <path d="M2.5 11.5L8 14.5l5.5-3" />
  </svg>
);

export function DialogHeader({
  title,
  onBack,
  onClose,
  step,
}: {
  title: string;
  onBack?: () => void;
  onClose?: () => void;
  step?: { current: number; count: number };
}) {
  return (
    <div className="cdw-dialog-header">
      {onBack !== undefined && (
        <button type="button" className="cdw-icon-btn" aria-label="Back" onClick={onBack}>
          <BackIcon />
        </button>
      )}
      <h3>{title}</h3>
      {step !== undefined && <StepDots current={step.current} count={step.count} />}
      {onClose !== undefined && (
        <button type="button" className="cdw-icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

export function StepDots({ current, count }: { current: number; count: number }) {
  return (
    <span className="cdw-steps" role="img" aria-label={`Step ${current} of ${count}`}>
      {Array.from({ length: count }, (_, index) => (
        <i key={index} className={index + 1 === current ? "on" : undefined} />
      ))}
    </span>
  );
}

export function SettingRow({
  label,
  children,
}: {
  label: ReactNode;
  children: (labelId: string) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="cdw-row">
      <span className="cdw-row-label" id={labelId}>
        {label}
      </span>
      <div className="cdw-row-control">{children(labelId)}</div>
    </div>
  );
}

export function NavRow({
  label,
  value,
  onClick,
  disabled = false,
}: {
  label: ReactNode;
  value?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="cdw-nav-row" disabled={disabled} onClick={onClick}>
      <span className="cdw-nav-label">{label}</span>
      {value !== undefined && <span className="cdw-nav-value">{value}</span>}
      <ChevronRightIcon />
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  labelledBy,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  labelledBy: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="cdw-switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export type StatusPillTone = "neutral" | "pass" | "warn" | "fail" | "info" | "running" | "starting";

export function StatusPill({
  tone,
  label,
  icon,
}: {
  tone: StatusPillTone;
  label: string;
  icon?: ReactNode;
}) {
  const defaultIcon =
    tone === "pass" || tone === "running" ? (
      <CheckCircleIcon size={12} />
    ) : tone === "warn" ? (
      <AlertTriangleIcon size={12} />
    ) : tone === "fail" ? (
      <XCircleIcon size={12} />
    ) : tone === "starting" ? (
      <span className="cdw-spinner" aria-hidden="true" />
    ) : tone === "info" ? (
      <InfoIcon size={12} />
    ) : (
      <SquareIcon size={12} />
    );

  return (
    <span className={`cdw-pill cdw-pill-${tone}`}>
      {icon ?? defaultIcon}
      <span>{label}</span>
    </span>
  );
}

export function usePageFocus(
  ref: RefObject<HTMLElement | null>,
  page: unknown,
  { initial = false }: { initial?: boolean } = {},
) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current && !initial) {
      first.current = false;
      return;
    }
    first.current = false;
    const scope = ref.current;
    if (scope === null) return;
    const target =
      scope.querySelector<HTMLElement>("input:not(:disabled)") ??
      scope.querySelector<HTMLElement>(
        "select:not(:disabled), [role='switch']:not(:disabled), .cdw-nav-row:not(:disabled)",
      ) ??
      scope.querySelector<HTMLElement>("button:not(:disabled)");
    target?.focus({ preventScroll: true });
  }, [page]);
}

export function Confirm({
  question,
  keep,
  act,
  actLabel,
  busy,
  onKeep,
  onAct,
}: {
  question: string;
  keep: string;
  act: string;
  actLabel?: string;
  busy: boolean;
  onKeep: () => void;
  onAct: () => void;
}) {
  const keepButton = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  useEffect(() => {
    keepButton.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onKeep();
    } else if (event.key === "Tab") {
      event.preventDefault();
      const buttons = [
        ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      ];
      if (buttons.length === 0) return;
      const root = event.currentTarget.getRootNode() as Document | ShadowRoot;
      const at = buttons.indexOf(root.activeElement as HTMLButtonElement);
      const next = event.shiftKey
        ? at <= 0
          ? buttons.length - 1
          : at - 1
        : at === buttons.length - 1
          ? 0
          : at + 1;
      const target = buttons[next];
      target?.focus();
    }
  };

  return (
    <div className="cdw-confirm" role="alertdialog" aria-labelledby={questionId} onKeyDown={onKeyDown}>
      <span id={questionId}>{question}</span>
      <div className="cdw-confirm-actions">
        <button ref={keepButton} type="button" className="cdw-btn cdw-btn-small" disabled={busy} onClick={onKeep}>
          {keep}
        </button>
        <button
          type="button"
          className="cdw-btn cdw-btn-small cdw-btn-danger cdw-btn-solid"
          disabled={busy}
          aria-label={actLabel}
          onClick={onAct}
        >
          {busy ? `${act}…` : act}
        </button>
      </div>
    </div>
  );
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand when clipboard API rejects.
  }

  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
