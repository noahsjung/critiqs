// Every piece this app reuses from critiqs-react's source, read-only, in one
// place. critiqs-react publishes only its built component, so these come from
// packages/react/src directly; another team owns those files.

export { HOSTED_BACKEND_URL, resolveDeployment, type Deployment } from "../../../packages/react/src/deployment.ts";
export { Session, SignInError, type Reviewer } from "../../../packages/react/src/session.ts";
export { STYLES } from "../../../packages/react/src/styles.ts";
export { DialogHeader, Select, StepDots } from "../../../packages/react/src/ui/ds.tsx";
export { BackIcon, ChevronDownIcon, MoreIcon } from "../../../packages/react/src/ui/icons.tsx";
export { convexClient } from "../../../packages/react/src/convex/client.ts";
export { useAllPages, useQueryState } from "../../../packages/react/src/convex/queries.ts";
export { useUtcDay } from "../../../packages/react/src/hooks.ts";
export { CritiqsRequestError, describeError, type QueryState } from "../../../packages/react/src/transport.ts";
// A project's custom thumbnail: scaled and uploaded as the panel's own thumbnails are.
export { scaleThumbnail } from "../../../packages/react/src/thumbnail.ts";
export { uploadCapture } from "../../../packages/react/src/capture-upload.ts";
// The installed panel's thread pieces, for the thread page: avatars, times,
// and message text with its mentions and hashtags drawn as the panel draws them.
export { Avatar, Dialog, Menu, MenuItem, useMenu } from "../../../packages/react/src/ui/common.tsx";
export { fullTime, relativeTime } from "../../../packages/react/src/ui/format.ts";
export { activeMention, MessageBody, mentionsInText, tagDisplay } from "../../../packages/react/src/ui/MentionInput.tsx";
// A review link's page: Critiqs's panel beside the frame, loaded only there.
export type { MountedPanel, PanelOptions } from "../../../packages/react/src/page-layer/mount.tsx";
export type { TokenSession } from "../../../packages/react/src/session.ts";
export { useSidebarWidth } from "../../../packages/react/src/ui/sidebar-width.tsx";
/** Loads the panel's code and gives its mount function. */
export type PanelMount = () => Promise<(container: Element, options: import("../../../packages/react/src/page-layer/mount.tsx").PanelOptions) => import("../../../packages/react/src/page-layer/mount.tsx").MountedPanel>;
export const loadPanel: PanelMount = async () => (await import("../../../packages/react/src/page-layer/mount.tsx")).mountPanel;
export { keepThreadWindowsBelow } from "../../../packages/react/src/ui/ThreadWindow.tsx";
// A mockup's page: its page copy shown with a version's changes, as Mockup mode shows it.
export { renderSnapshot } from "../../../packages/react/src/mockup/render.ts";
export { closestCopy, editsAt, headVersion } from "../../../packages/react/src/mockup/state.ts";
