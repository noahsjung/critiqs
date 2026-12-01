/** Captures under way for each element, and its own inline opacity from before the first of them. */
const under = new WeakMap<HTMLElement, { count: number; value: string; priority: string }>();

/**
 * Runs `take` with Critiqs's own element unpainted, so a screenshot of the tab (`captureVisibleTab`) shows the
 * page without Critiqs's toolbar, sidebar, or dialogs, which sit on the page itself. `opacity`, which nothing
 * inside can undo, rather than `visibility` (a descendant may set `visible`) or `display` (the page would reflow).
 * Captures may overlap, such as a comment's and the project's thumbnail: the element stays unpainted until the
 * last one ends, then gets back its own inline value from before the first, whatever `take` does.
 */
export async function withoutCritiqs<T>(host: HTMLElement, take: () => Promise<T>, painted: () => Promise<void> = nextPaint): Promise<T> {
  const current = under.get(host);
  if (current === undefined) {
    under.set(host, { count: 1, value: host.style.getPropertyValue("opacity"), priority: host.style.getPropertyPriority("opacity") });
    host.style.setProperty("opacity", "0", "important");
  } else current.count++;
  try {
    await painted();
    return await take();
  } finally {
    const state = under.get(host)!;
    if (--state.count === 0) {
      under.delete(host);
      if (state.value === "") host.style.removeProperty("opacity");
      else host.style.setProperty("opacity", state.value, state.priority);
    }
  }
}

/** Two frames, so the change is on screen before Chrome copies it; at most 100 ms, since a hidden tab paints none. */
const nextPaint = () =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      }),
    );
  });

/**
 * `promise`'s answer, or null once `ms` pass without one: Critiqs stays out of sight only while a screenshot is being
 * taken, so a worker that doesn't answer leaves the comment to the page's own capture instead of holding Critiqs hidden.
 */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}
