import { useState } from "react";
import { BackIcon } from "./Icons.tsx";

/** How many times a part of a page was asked to read again (Try again), and the call that asks once more. */
export function useRetry(): [number, () => void] {
  const [attempt, setAttempt] = useState(0);
  return [attempt, () => setAttempt((count) => count + 1)];
}

/** A list that couldn't load, said in place of its rows, with Try again. Never an empty list that looks complete. */
export function LoadFailed({ message, retry, retryLabel = "Try again" }: { message: string; retry: () => void; retryLabel?: string }) {
  return (
    <div className="load-failed" role="alert">
      <p className="error">{message}</p>
      <button type="button" className="btn small" onClick={retry}>
        {retryLabel}
      </button>
    </div>
  );
}

/** Navigation link back to a parent page with a leading chevron icon. */
export function BackLink({ href, label, onClick }: { href: string; label: string; onClick?: () => void }) {
  return (
    <a className="quiet sites-back" href={href} onClick={onClick}>
      <BackIcon />
      {label}
    </a>
  );
}
