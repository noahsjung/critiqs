import { createContext, useContext } from "react";

/**
 * Where a review link's page shows the panel, and whether it shows now: beside
 * the frame (`side`), or as a sheet over its lower part (`sheet`). The page
 * owns `open`; the toolbar's sidebar button and the panel's Close ask it to
 * change (`onOpenChange`).
 */
export interface ReviewPanel {
  layout: "side" | "sheet";
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** The review page's panel, in a review link's page; null when Critiqs is installed or in the extension. */
export const InReviewPage = createContext<ReviewPanel | null>(null);

export function useReviewPanel(): ReviewPanel | null {
  return useContext(InReviewPage);
}
