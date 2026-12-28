import { type ReactNode, useEffect, useRef } from "react";

/**
 * A screen's heading and the line under it. The heading takes focus when the
 * screen changes, since the control that changed it is gone, and screen
 * readers then read the new screen's name.
 */
export function Heading({ title, lead, id }: { title: string; lead?: ReactNode; id?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), [title]);
  return (
    <div className="heading">
      <h1 ref={ref} id={id} tabIndex={-1}>
        {title}
      </h1>
      {lead !== undefined && <p className="lead">{lead}</p>}
    </div>
  );
}

/** Where the flow is: one short bar per screen, the done ones filled. */
export function Progress({ step, count, label }: { step: number; count: number; label?: string }) {
  return (
    <div className="progress" role="img" aria-label={label ?? `Step ${step} of ${count}`}>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className={index < step ? "done" : undefined} />
      ))}
    </div>
  );
}
