import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Fails an equality assertion given an element before bun can print the whole page.
import "../../../scripts/element-equality-guard.ts";
import "../../../scripts/dom-isolation-guard.ts";

GlobalRegistrator.register();

// Happy DOM runs an animation frame's callback on the next turn of the event
// loop, so the widget's per-frame loops would spin a core for as long as a test
// waits. Frames come at a browser's pace instead.
const later = globalThis.setTimeout;
const cancel = globalThis.clearTimeout;
globalThis.requestAnimationFrame = (callback) => later(() => callback(performance.now()), 1000 / 60) as unknown as number;
globalThis.cancelAnimationFrame = (id) => cancel(id);
