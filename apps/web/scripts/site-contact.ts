// Fills in the privacy policy's contact details on the website's host, at
// deploy time, from its settings: CRITIQS_CONTACT_EMAIL and
// CRITIQS_CONTACT_ADDRESS. The repository holds only the placeholders, so the
// operator's address and email aren't published with the source. Runs after
// `build:site` in site/vercel.json's build command (`bun apps/web/scripts/site-contact.ts`).
// A production deployment without them fails, rather than publishing a
// privacy policy with no way to reach anyone; a preview or a local run shows
// a note instead.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CONTACT_PLACEHOLDERS = { email: "CRITIQS_CONTACT_EMAIL", address: "CRITIQS_CONTACT_ADDRESS" } as const;
const MISSING = "(set on the live site)";

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The contact details from the host's settings, checked; null for each one that is missing or malformed. */
export function contactFrom(env: Record<string, string | undefined>): { email: string | null; address: string | null } {
  const email = env.CRITIQS_CONTACT_EMAIL?.trim() ?? "";
  const address = env.CRITIQS_CONTACT_ADDRESS?.trim() ?? "";
  return {
    email: /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null,
    address: address !== "" && !/[<>]/.test(address) ? address : null,
  };
}

/** `html` with each placeholder replaced: the value, HTML-escaped, or a note where it is missing. */
export function fillContact(html: string, contact: { email: string | null; address: string | null }): string {
  return html
    // A function, so `$&` and the like in a value are kept as written, not read as replacement patterns.
    .replaceAll(CONTACT_PLACEHOLDERS.email, () => escape(contact.email ?? MISSING))
    .replaceAll(CONTACT_PLACEHOLDERS.address, () => escape(contact.address ?? MISSING));
}

if (import.meta.main) {
  const site = join(import.meta.dir, "..", "..", "..", "site");
  const contact = contactFrom(process.env);
  const missing = Object.entries(contact).filter(([, value]) => value === null).map(([name]) => `CRITIQS_CONTACT_${name.toUpperCase()}`);
  if (missing.length > 0 && process.env.VERCEL_ENV === "production") {
    console.error(`The privacy policy needs ${missing.join(" and ")} in the website host's settings.`);
    process.exit(1);
  }
  let filled = 0;
  for (const name of readdirSync(site).filter((file) => file.endsWith(".html"))) {
    const path = join(site, name);
    const html = readFileSync(path, "utf8");
    if (!html.includes(CONTACT_PLACEHOLDERS.email) && !html.includes(CONTACT_PLACEHOLDERS.address)) continue;
    writeFileSync(path, fillContact(html, contact));
    filled++;
  }
  console.log(`Contact details filled in ${filled} page(s)${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}.`);
}
