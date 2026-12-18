import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { TOOLBAR_PREFERENCES, type Rect, type ToolbarDefault, type ToolbarPreference } from "@critiqs/core";
import { useStoredState } from "../hooks.ts";
import { toolbarPreferenceLabel, toolbarPreferenceSummary } from "../toolbar-startup.ts";
import type { AccountItem } from "../App.tsx";
import type { Reviewer } from "../session.ts";
import { Avatar, Menu, MenuItem, useMenu } from "./common.tsx";
import { useWindowHeight, useWindowWidth } from "./sidebar-width.tsx";
import { BackIcon, CollapseIcon, CommentIcon, CursorIcon, GripIcon, LogoIcon, MockupIcon, MoreIcon, SidebarIcon } from "./icons.tsx";

export type Mode = "browse" | "comment" | "mockup";

/** The account menu's items before Sign out, in its order, and what each says. */
export const ACCOUNT_ITEMS = {
  setup: "Project setup",
  rename: "Change display name…",
  "your-ai": "Your AI…",
  "your-trackers": "Your trackers…",
  organization: "Organization…",
  billing: "Plan and billing…",
  notifications: "Email notifications…",
} as const;

interface ToolbarProps {
  mode: Mode;
  onMode: (mode: Mode) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  unreadCount: number;
  reviewer: Reviewer | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onRename: () => void;
  /** Opens Your AI, the reviewer's own AI connection; null where the backend has none. */
  onYourAi: (() => void) | null;
  /** Opens Your trackers; null where the backend offers no tickets. */
  onYourTrackers: (() => void) | null;
  /** Opens the reviewer's organization: its name, members, and invites; null where the backend has none. */
  onOrganization: (() => void) | null;
  /** Opens the organization's plan and billing; null where the backend doesn't take payment. */
  onBilling: (() => void) | null;
  /** Opens email notification choices; absent before a project is set up. */
  onNotifications: (() => void) | null;
  /** Mockup is offered: the backend stores mockups and the project is set up. Signed out, choosing it asks to sign in. */
  mockupAvailable: boolean;
  /** The project is not set up yet: offer setup instead of commenting. */
  needsSetup: boolean;
  onSetup: () => void;
  /**
   * The Critiqs website's Projects page, where the reviewer sees their other projects and each one's sites;
   * null where the deployment has no website. `sameTab` on a review page, which is on the website already;
   * elsewhere it opens in a new tab so the prototype stays open.
   */
  projects?: { url: string; sameTab: boolean } | null;
  /** Area the toolbar must not cover, such as the target being commented on. */
  avoid: Rect | null;
  /** The left edge of an open sidebar; the toolbar centers in the page beside it, where it fits. */
  sidebarLeft?: number;
  /** The panel's surface's own items, after Critiqs's and before Sign out. */
  accountItems?: AccountItem[];
  /** A review link's sheet is open over the window's lower part: the toolbar sits just above it. */
  aboveSheet?: boolean;
  /** Hide the floating toolbar while keeping its state intact (e.g. side panel shown alone). */
  hidden?: boolean;
  /** Whether the floating toolbar is currently collapsed into the small Critiqs pill (controlled by App; falls back to stored state when omitted). */
  collapsed?: boolean;
  /** Called when the user explicitly clicks Collapse or Expand. */
  onCollapsedChange?: (collapsed: boolean) => void;
  /** User's personal startup preference for this project. */
  toolbarPreference?: ToolbarPreference;
  /** Active project-wide default shown inside "Follow project default (...)". */
  projectToolbarDefault?: ToolbarDefault;
  /** Called when the user selects one of the four personal toolbar-startup choices. */
  onToolbarPreference?: (preference: ToolbarPreference) => void;
}

const MARGIN = 16;

/**
 * Critiqs's main control, floating at the bottom center like the Vercel
 * Toolbar. Reviewers can drag it sideways or collapse it; it moves to the top
 * when it would cover the target being commented on.
 */
export function Toolbar(props: ToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useStoredState("critiqs:toolbar-offset", 0);
  const [storedCollapsed, setStoredCollapsed] = useStoredState("critiqs:toolbar-collapsed", false);
  const collapsed = props.collapsed ?? storedCollapsed;
  const setCollapsed = props.onCollapsedChange ?? setStoredCollapsed;
  const toolbarPreference: ToolbarPreference = props.toolbarPreference ?? "follow";
  const projectToolbarDefault: ToolbarDefault = props.projectToolbarDefault ?? "remember";
  const onToolbarPreference = props.onToolbarPreference ?? (() => {});
  const [dragging, setDragging] = useState<{ startX: number; startOffset: number } | null>(null);
  const [atTop, setAtTop] = useState(false);
  const account = useMenu();
  const options = useMenu();
  const [accountView, setAccountView] = useState<"main" | "toolbar">("main");
  const toolbarPrefHeadingId = useId();
  const accountToolbarHeadingId = useId();
  const closeAccount = () => {
    setAccountView("main");
    account.close();
  };
  useEffect(() => {
    if (!account.open) setAccountView("main");
  }, [account.open]);
  // Close menus if the toolbar collapses or hides.
  useEffect(() => {
    if (collapsed || props.hidden) {
      closeAccount();
      options.close();
    }
  }, [collapsed, props.hidden]);

  // Beside an open sidebar, the toolbar keeps to the page left of it, so a wide sidebar never sits under it.
  // Its size is measured after each layout, collapsed or not, so placing it never uses a stale size.
  const [barWidth, setBarWidth] = useState(0);
  const [barHeight, setBarHeight] = useState(0);
  // Centered by pixels, so it follows the window as it resizes.
  const windowWidth = useWindowWidth();
  const windowHeight = useWindowHeight();
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || props.hidden) return;
    const measure = () => {
      setBarWidth(element.offsetWidth);
      setBarHeight(element.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [collapsed, props.hidden]);
  const area = props.sidebarLeft !== undefined && barWidth > 0 && props.sidebarLeft >= barWidth + 2 * MARGIN ? props.sidebarLeft : windowWidth;
  const clampOffset = (value: number) => {
    const limit = Math.max(0, area / 2 - barWidth / 2 - MARGIN);
    return Math.max(-limit, Math.min(limit, value));
  };

  // The bar's center: the window or the page beside the sidebar, moved by the drag.
  const left = area / 2 + clampOffset(offset);

  // Whether the bar would cover the element being commented on, decided again whenever a number it depends on
  // changes, and only then: the element's box (its four numbers, not the object, which the panel makes anew on every
  // render), the window's height (where the bottom edge is), and what places the bar's own box: its center (the
  // window's width, the sidebar's edge, the drag), its measured size, and whether it is collapsed. Every dependency is
  // a number or a boolean, and the state is set only when the answer changes: run on the rect object, this effect set
  // state after every render, which, with the page's own updates arriving, kept the panel re-rendering until React
  // stopped it (error 185) and a comment being sent stayed on "Saving…".
  const avoidX = props.avoid?.x ?? null;
  const avoidY = props.avoid?.y ?? null;
  const avoidWidth = props.avoid?.width ?? null;
  const avoidHeight = props.avoid?.height ?? null;
  // The answer last set (only this effect sets it), so the same answer sets nothing.
  const placedAtTop = useRef(atTop);
  useEffect(() => {
    let next = false;
    if (!props.hidden && avoidX !== null && avoidY !== null && avoidWidth !== null && avoidHeight !== null && ref.current !== null) {
      const bar = ref.current.getBoundingClientRect();
      const bottomBar = { top: windowHeight - MARGIN - bar.height, bottom: windowHeight - MARGIN };
      const overlapsX = avoidX < bar.right && avoidX + avoidWidth > bar.left;
      const overlapsY = avoidY < bottomBar.bottom && avoidY + avoidHeight > bottomBar.top - 8;
      next = overlapsX && overlapsY;
    }
    if (next === placedAtTop.current) return;
    placedAtTop.current = next;
    setAtTop(next);
  }, [props.hidden, avoidX, avoidY, avoidWidth, avoidHeight, windowHeight, windowWidth, left, barWidth, barHeight, collapsed]);

  const style = {
    left: `${left}px`,
    transform: "translateX(-50%)",
    ...(atTop ? { top: MARGIN } : { bottom: props.aboveSheet ? `calc(var(--sheet-height) + ${MARGIN}px)` : MARGIN }),
    ...(props.hidden ? { display: "none" } : {}),
  };

  // Non-text toolbar controls keep focus on the host page on mouse press so
  // clicking or dragging the toolbar doesn't blur and dismiss open host popovers.
  const keepFocus = (event: ReactMouseEvent) => event.preventDefault();

  const dragHandlers = {
    onMouseDown: keepFocus,
    onPointerDown: (event: ReactPointerEvent) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging({ startX: event.clientX, startOffset: offset });
    },
    onPointerMove: (event: ReactPointerEvent) => {
      if (dragging !== null) setOffset(clampOffset(dragging.startOffset + event.clientX - dragging.startX));
    },
    onPointerUp: () => setDragging(null),
    onPointerCancel: () => setDragging(null),
  };

  if (collapsed) {
    return (
      <div
        ref={ref}
        className="toolbar collapsed"
        style={style}
        role="toolbar"
        aria-label="Critiqs"
        hidden={props.hidden || undefined}
        aria-hidden={props.hidden || undefined}
      >
        <button type="button" className="icon-btn" title="Show Critiqs toolbar" aria-label="Show Critiqs toolbar" onMouseDown={keepFocus} onClick={() => setCollapsed(false)}>
          <LogoIcon />
          {props.unreadCount > 0 && <span className="badge">{props.unreadCount}</span>}
        </button>
      </div>
    );
  }

  // The menu is a sibling: inside the transformed toolbar, its fixed position would be offset.
  /** The side panel follows the mode: the project in Browse mode, its comments in Comment mode. */
  const panelName = props.mode === "browse" ? "Project" : props.mode === "mockup" ? "Mockup" : "Comments";
  const unread = props.unreadCount === 1 ? "1 unread comment" : `${props.unreadCount} unread comments`;
  const apple = isApple();
  const sidePanelKey = apple ? "⌘⇧\\" : "Ctrl+Shift+\\";
  const sidePanelAriaKey = apple ? "Meta+Shift+\\" : "Control+Shift+\\";
  return (
    <>
      <div
        ref={ref}
        className="toolbar"
        style={style}
        role="toolbar"
        aria-label="Critiqs"
        hidden={props.hidden || undefined}
        aria-hidden={props.hidden || undefined}
      >
        <span className="handle" title="Drag to move" {...dragHandlers}>
          <GripIcon />
        </span>
        {props.needsSetup ? (
          <button type="button" className="setup-btn" onClick={props.onSetup}>
            Set up Critiqs
          </button>
        ) : (
          <>
            <button
              type="button"
              className="icon-btn"
              aria-pressed={props.mode === "browse"}
              title="Browse mode: use the prototype (V)"
              aria-label="Browse mode"
              onMouseDown={keepFocus}
              onClick={() => props.onMode("browse")}
            >
              <CursorIcon />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-pressed={props.mode === "comment"}
              title="Comment mode: select an element to comment on (C)"
              aria-label="Comment mode"
              aria-keyshortcuts="C"
              onMouseDown={keepFocus}
              onClick={() => props.onMode(props.mode === "comment" ? "browse" : "comment")}
            >
              <CommentIcon />
            </button>
            {props.mockupAvailable && (
              <button
                type="button"
                className="icon-btn"
                aria-pressed={props.mode === "mockup"}
                title="Mockup mode: freeze the page and ask Critiqs AI for changes (M)"
                aria-label="Mockup mode"
                onMouseDown={keepFocus}
                onClick={() => props.onMode(props.mode === "mockup" ? "browse" : "mockup")}
              >
                <MockupIcon />
              </button>
            )}
            <span className="divider" />
            <button
              type="button"
              className="icon-btn"
              aria-pressed={props.sidebarOpen}
              title={props.unreadCount > 0 ? `${panelName}, ${unread} (${sidePanelKey})` : `${panelName} (${sidePanelKey})`}
              aria-label={props.unreadCount > 0 ? `${panelName}, ${unread}` : panelName}
              aria-keyshortcuts={sidePanelAriaKey}
              onMouseDown={keepFocus}
              onClick={props.onToggleSidebar}
            >
              <SidebarIcon />
              {props.unreadCount > 0 && <span className="badge">{props.unreadCount}</span>}
            </button>
          </>
        )}
        <span className="divider" />
        {props.reviewer === null ? (
          <>
            <button
              type="button"
              className="sign-in"
              onClick={() => {
                options.close();
                props.onSignIn();
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Toolbar options"
              aria-label="Toolbar options"
              aria-haspopup="menu"
              aria-expanded={options.open}
              onMouseDown={keepFocus}
              onClick={options.toggle}
            >
              <MoreIcon />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="who"
            title={`Signed in as ${props.reviewer.name}`}
            aria-label={`Signed in as ${props.reviewer.name}`}
            aria-haspopup="menu"
            aria-expanded={account.open}
            onClick={account.toggle}
          >
            <Avatar name={props.reviewer.name} imageUrl={props.reviewer.pictureUrl} />
          </button>
        )}
        <button type="button" className="icon-btn" title="Collapse toolbar" aria-label="Collapse toolbar" onMouseDown={keepFocus} onClick={() => setCollapsed(true)}>
          <CollapseIcon />
        </button>
      </div>
        {!props.hidden && options.open && props.reviewer === null && (
          <Menu anchor={options.anchor!} onClose={options.close} placement={atTop ? "below" : "above"}>
            <div className="menu-label" id={toolbarPrefHeadingId}>Toolbar startup</div>
            <div className="menu-note">Only affects you on this project.</div>
            <div role="group" aria-labelledby={toolbarPrefHeadingId}>
              {TOOLBAR_PREFERENCES.map((choice) => (
                <MenuItem
                  key={choice}
                  selected={toolbarPreference === choice}
                  onSelect={() => {
                    onToolbarPreference(choice);
                    options.close();
                  }}
                >
                  {toolbarPreferenceLabel(choice, projectToolbarDefault)}
                </MenuItem>
              ))}
            </div>
            <hr />
            <div className="shortcuts" aria-label="Keyboard shortcuts">
              <div className="menu-label">Shortcuts</div>
              <dl>
                <dt><kbd>C</kbd></dt>
                <dd>Comment mode</dd>
                <dt><kbd>V</kbd></dt>
                <dd>Browse mode</dd>
                {props.mockupAvailable && (
                  <>
                    <dt><kbd>M</kbd></dt>
                    <dd>Mockup mode</dd>
                    <dt><kbd>O</kbd></dt>
                    <dd>Hold to compare with the live page, in Mockup mode</dd>
                  </>
                )}
                <dt><kbd>Esc</kbd></dt>
                <dd>Close or cancel</dd>
                <dt><kbd>{apple ? "⌘" : "Ctrl"}</kbd> <kbd>{apple ? "⇧" : "Shift"}</kbd> <kbd>\</kbd></dt>
                <dd>Hide or show side panel</dd>
                <dt><kbd>{apple ? "⌘" : "Ctrl"}</kbd> <kbd>\</kbd></dt>
                <dd>Hide or show Critiqs</dd>
              </dl>
            </div>
          </Menu>
        )}
        {!props.hidden && account.open && props.reviewer !== null && (
          <Menu key={accountView} anchor={account.anchor!} onClose={closeAccount} placement={atTop ? "below" : "above"}>
            {accountView === "toolbar" ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item menu-back"
                  onClick={() => setAccountView("main")}
                >
                  <BackIcon />
                  <span id={accountToolbarHeadingId}>Toolbar startup</span>
                </button>
                <div className="menu-note">Only affects you on this project.</div>
                <hr />
                <div role="group" aria-labelledby={accountToolbarHeadingId}>
                  {TOOLBAR_PREFERENCES.map((choice) => (
                    <MenuItem
                      key={choice}
                      selected={toolbarPreference === choice}
                      onSelect={() => {
                        onToolbarPreference(choice);
                        closeAccount();
                      }}
                    >
                      {toolbarPreferenceLabel(choice, projectToolbarDefault)}
                    </MenuItem>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="identity">
                  <div className="name">{props.reviewer.name}</div>
                  <div className="email">{props.reviewer.email}</div>
                </div>
                <hr />
                {props.projects != null && (
                  <a
                    role="menuitem"
                    className="menu-item"
                    href={props.projects.url}
                    {...(props.projects.sameTab ? {} : { target: "_blank", rel: "noreferrer noopener" })}
                    onClick={closeAccount}
                  >
                    Your projects
                  </a>
                )}
                {!props.needsSetup && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onSetup();
                    }}
                  >
                    {ACCOUNT_ITEMS.setup}
                  </MenuItem>
                )}
                <MenuItem
                  onSelect={() => {
                    closeAccount();
                    props.onRename();
                  }}
                >
                  {ACCOUNT_ITEMS.rename}
                </MenuItem>
                <MenuItem
                  detail={toolbarPreferenceSummary(toolbarPreference)}
                  onSelect={() => setAccountView("toolbar")}
                >
                  Toolbar startup…
                </MenuItem>
                {props.onYourAi !== null && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onYourAi?.();
                    }}
                  >
                    {ACCOUNT_ITEMS["your-ai"]}
                  </MenuItem>
                )}
                {props.onYourTrackers !== null && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onYourTrackers?.();
                    }}
                  >
                    {ACCOUNT_ITEMS["your-trackers"]}
                  </MenuItem>
                )}
                {props.onOrganization !== null && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onOrganization?.();
                    }}
                  >
                    {ACCOUNT_ITEMS.organization}
                  </MenuItem>
                )}
                {props.onBilling !== null && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onBilling?.();
                    }}
                  >
                    {ACCOUNT_ITEMS.billing}
                  </MenuItem>
                )}
                {props.onNotifications !== null && (
                  <MenuItem
                    onSelect={() => {
                      closeAccount();
                      props.onNotifications?.();
                    }}
                  >
                    {ACCOUNT_ITEMS.notifications}
                  </MenuItem>
                )}
                {(props.accountItems ?? []).map((item) => (
                  <MenuItem
                    key={item.label}
                    onSelect={() => {
                      closeAccount();
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </MenuItem>
                ))}
                <MenuItem
                  onSelect={() => {
                    closeAccount();
                    props.onSignOut();
                  }}
                >
                  Sign out
                </MenuItem>
                <hr />
                <div className="shortcuts" aria-label="Keyboard shortcuts">
                  <div className="menu-label">Shortcuts</div>
                  <dl>
                    <dt><kbd>C</kbd></dt>
                    <dd>Comment mode</dd>
                    <dt><kbd>V</kbd></dt>
                    <dd>Browse mode</dd>
                    {props.mockupAvailable && (
                      <>
                        <dt><kbd>M</kbd></dt>
                        <dd>Mockup mode</dd>
                        <dt><kbd>O</kbd></dt>
                        <dd>Hold to compare with the live page, in Mockup mode</dd>
                      </>
                    )}
                    <dt><kbd>Esc</kbd></dt>
                    <dd>Close or cancel</dd>
                    <dt><kbd>{apple ? "⌘" : "Ctrl"}</kbd> <kbd>{apple ? "⇧" : "Shift"}</kbd> <kbd>\</kbd></dt>
                    <dd>Hide or show side panel</dd>
                    <dt><kbd>{apple ? "⌘" : "Ctrl"}</kbd> <kbd>\</kbd></dt>
                    <dd>Hide or show Critiqs</dd>
                  </dl>
                </div>
              </>
            )}
          </Menu>
        )}
    </>
  );
}

function isApple(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}
