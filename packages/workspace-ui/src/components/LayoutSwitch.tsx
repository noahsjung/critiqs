import { useState } from "react";
import { RowsIcon, TilesIcon } from "./Icons.tsx";

/** How the list draws projects: rows, or tiles in a grid with a larger thumbnail. */
export type WorkspaceLayout = "rows" | "tiles";
export const WORKSPACE_LAYOUTS: readonly WorkspaceLayout[] = ["rows", "tiles"];

const DEFAULT_LAYOUT_KEY = "critiqs:projects-layout";
const DEFAULT_LAYOUT_LABELS: Record<WorkspaceLayout, string> = { rows: "Rows", tiles: "Tiles" };

/** The layout last chosen in this browser, remembered when it changes; rows when none is, or storage is refused. */
export function useWorkspaceLayout(storageKey = DEFAULT_LAYOUT_KEY): [WorkspaceLayout, (layout: WorkspaceLayout) => void] {
  const [layout, setLayout] = useState<WorkspaceLayout>(() => {
    try {
      return localStorage.getItem(storageKey) === "tiles" ? "tiles" : "rows";
    } catch {
      return "rows";
    }
  });
  const choose = (next: WorkspaceLayout) => {
    setLayout(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // Storage refused: the choice holds until the page closes.
    }
  };
  return [layout, choose];
}

/** Rows or Tiles, as one segmented control of icons, each named for screen readers and in its tooltip. */
export function LayoutSwitch({
  layout,
  onChange,
  label = "Layout",
  labels = DEFAULT_LAYOUT_LABELS,
}: {
  layout: WorkspaceLayout;
  onChange: (layout: WorkspaceLayout) => void;
  label?: string;
  labels?: Record<WorkspaceLayout, string>;
}) {
  return (
    <div className="segmented workspace-layout" role="group" aria-label={label}>
      {WORKSPACE_LAYOUTS.map((choice) => (
        <button key={choice} type="button" aria-label={labels[choice]} title={labels[choice]} aria-pressed={layout === choice} onClick={() => onChange(choice)}>
          {choice === "rows" ? <RowsIcon /> : <TilesIcon />}
        </button>
      ))}
    </div>
  );
}
