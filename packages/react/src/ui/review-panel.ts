import { createContext, useContext } from "react";

/** Where a review link's page shows the panel: beside the frame, always open, or as a sheet over its lower part, shown while `open`. */
export type ReviewPanel = { layout: "side" } | { layout: "sheet"; open: boolean; onClose(): void };

/** The review page's panel, in a review link's page; null when Critiqs is installed or in the extension. */
export const InReviewPage = createContext<ReviewPanel | null>(null);

export function useReviewPanel(): ReviewPanel | null {
  return useContext(InReviewPage);
}
