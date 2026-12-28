import { useState } from "react";

/**
 * A project's picture: its saved screenshot (`image`) when there is one the
 * browser can show, else its name's first letter on a neutral box.
 * Decorative beside the name; with `label`, a picture by that name.
 */
export function ProjectThumbnail({ name, image = null, label }: { name: string; image?: string | null; label?: string }) {
  // The image that failed to decode, if any: the letter shows in its place.
  const [broken, setBroken] = useState<string | null>(null);
  if (image !== null && image !== broken) return <img className="workspace-thumb" src={image} alt={label ?? ""} loading="lazy" onError={() => setBroken(image)} />;
  return (
    <span className="workspace-thumb" {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}>
      {Array.from(name.trim())[0]?.toLocaleUpperCase() ?? ""}
    </span>
  );
}
