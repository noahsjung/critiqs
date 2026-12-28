import type { ReactNode } from "react";
import { ProjectThumbnail } from "./ProjectThumbnail.tsx";

export interface WorkspaceProjectItemProps {
  name: string;
  image?: string | null;
  href?: string;
  onSelect?: () => void;
  selected?: boolean;
  subtitle?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  className?: string;
  linkClassName?: string;
}

/** Reusable project row/sidebar item shared by `apps/web` and `apps/desktop`. */
export function WorkspaceProjectItem({
  name,
  image = null,
  href,
  onSelect,
  selected = false,
  subtitle,
  badges,
  actions,
  className,
  linkClassName = "workspace-row-name row-link",
}: WorkspaceProjectItemProps) {
  const title =
    href !== undefined ? (
      <a className={linkClassName} href={href} aria-current={selected ? "true" : undefined}>
        {name}
      </a>
    ) : onSelect !== undefined ? (
      <button type="button" className={linkClassName} aria-current={selected ? "true" : undefined} onClick={onSelect}>
        {name}
      </button>
    ) : (
      <span className="workspace-row-name">{name}</span>
    );

  return (
    <li className={className ? `workspace-row ${className}` : "workspace-row"} data-selected={selected ? "true" : undefined}>
      <ProjectThumbnail name={name} image={image} />
      <div className="workspace-row-text">
        {badges !== undefined ? (
          <span className="workspace-row-title">
            {title}
            {badges}
          </span>
        ) : (
          title
        )}
        {subtitle !== undefined && <span className="note">{subtitle}</span>}
      </div>
      {actions !== undefined && <div className="workspace-row-actions">{actions}</div>}
    </li>
  );
}
