import { Fragment, type MouseEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** One item of a row's menus, with its icon: an action, or a link (`newTab` opens it in a new tab with no referrer). */
export type RowAction = {
  label: string;
  icon?: ReactNode;
  detail?: string;
  danger?: boolean;
  dividerBefore?: boolean;
} & ({ run: () => void } | { href: string; newTab?: boolean });

/**
 * While mounted, makes the whole page outside `layer` inert, so Tab, the
 * pointer and screen readers stay in the dialog it holds. The page comes
 * back before the dialog gives focus back to the control that opened it, as
 * a parent's cleanup runs before its children's.
 */
export function useInertBehind(layer: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const behind: Element[] = [];
    for (let node = layer.current; node?.parentElement != null && node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        behind.push(sibling);
      }
    }
    return () => {
      for (const element of behind) element.removeAttribute("inert");
    };
  }, [layer]);
}

function DefaultMenu({ anchor, actions, onClose }: { anchor: HTMLElement; actions: readonly RowAction[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const clickedAway = useRef(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (menu === null) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
      const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8));
      setPosition((current) => (current !== null && current.left === left && current.top === top ? current : { left, top }));
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [anchor]);

  const placed = position !== null;
  useEffect(() => {
    if (!placed) return;
    ref.current?.querySelector<HTMLElement>("[role^='menuitem'], button, a")?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(
    () => () => {
      if (clickedAway.current || !anchor.isConnected) return;
      const root = anchor.getRootNode();
      const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
      if (active !== null && active !== document.body && active.isConnected) return;
      anchor.focus({ preventScroll: true });
    },
    [anchor],
  );

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      const path = event.composedPath();
      if (!path.includes(ref.current!) && !path.includes(anchor)) {
        clickedAway.current = true;
        onClose();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={position === null ? { visibility: "hidden", position: "fixed", left: 0, top: 0 } : { position: "fixed", ...position }}
      onKeyDown={(event) => {
        const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role^='menuitem']:not(:disabled)") ?? [])];
        const at = items.indexOf(event.target as HTMLElement);
        const next =
          event.key === "ArrowDown"
            ? (at + 1) % items.length
            : event.key === "ArrowUp"
              ? (at - 1 + items.length) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : null;
        if (next === null || items.length === 0) return;
        event.preventDefault();
        items[next]!.focus();
      }}
    >
      {actions.map((action, index) => (
        <Fragment key={index}>
          {action.dividerBefore && index > 0 && <div className="menu-divider" role="separator" />}
          {"href" in action ? (
            <a
              role="menuitem"
              className="menu-item"
              href={action.href}
              {...(action.newTab ? { target: "_blank", rel: "noreferrer noopener" } : {})}
              onClick={onClose}
            >
              {action.icon}
              {action.label}
            </a>
          ) : (
            <button
              type="button"
              role="menuitem"
              className={`menu-item${action.danger ? " danger" : ""}`}
              onClick={() => {
                onClose();
                action.run();
              }}
            >
              {action.icon}
              {action.label}
              {action.detail !== undefined && <span className="detail">{action.detail}</span>}
            </button>
          )}
        </Fragment>
      ))}
    </div>
  );
}

/** A button that opens a menu of a row's actions. Nothing shows without actions. */
export function RowMenu({
  label,
  className,
  actions,
  disabled,
  buttonRef,
  renderMenu,
  children,
}: {
  label: string;
  className: string;
  actions: readonly RowAction[];
  disabled: boolean;
  /** The menu's button, where a dialog one of its items opened gives focus back. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** Optional host menu primitive (for example, a ShadowRoot-aware menu in `apps/web`). */
  renderMenu?: (props: { anchor: HTMLElement; actions: readonly RowAction[]; onClose: () => void }) => ReactNode;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const toggle = useCallback((event: MouseEvent<HTMLElement>) => {
    const button = event.currentTarget;
    setAnchor((current) => (current === null ? button : null));
  }, []);
  if (actions.length === 0) return null;
  const open = anchor !== null;
  return (
    <>
      <button ref={buttonRef} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={toggle}>
        {children}
      </button>
      {open && (renderMenu ? renderMenu({ anchor, actions, onClose: close }) : <DefaultMenu anchor={anchor} actions={actions} onClose={close} />)}
    </>
  );
}
