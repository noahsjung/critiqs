import { REPORT_PATH } from "@critiqs/server";
import { randomSecret, type ReviewerProfile } from "./tokens";
import { SOCIAL_NAMES, type SocialProvider } from "./workos";

/** What a sign-in is for, as the pages name it. Match `DEVICE_SITE` and `DEVICE_ACCESS_SITE` in deviceSignIn.ts. */
const DEVICE_SITE = "Critiqs setup on another device";
const DEVICE_ACCESS_SITE = "Critiqs access for a command line";

function purpose(origin: string): string {
  if (origin === DEVICE_SITE) return "approve Critiqs setup started on another device";
  if (origin === DEVICE_ACCESS_SITE) return "approve Critiqs access for a command line or coding agent";
  return `review <strong>${escape(origin)}</strong>`;
}

// Pages shown in Critiqs's sign-in popup. They are never framed, load nothing
// external, and post forms only back to this deployment.

const STYLE = `
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1a1a1a; background: #f5f5f4; }
  main { max-width: 360px; margin: 48px auto; padding: 28px; background: #fff; border-radius: 12px; box-shadow: 0 1px 3px rgb(0 0 0 / 0.12); }
  h1 { font-size: 18px; margin: 0 0 12px; }
  p { margin: 0 0 12px; color: #444; }
  strong { color: #1a1a1a; word-break: break-all; }
  label { display: block; margin: 12px 0 4px; font-weight: 600; font-size: 13px; }
  input { box-sizing: border-box; width: 100%; padding: 8px 10px; font: inherit; border: 1px solid #ccc; border-radius: 6px; }
  .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 20px; }
  button { font: inherit; font-weight: 600; padding: 8px 14px; border-radius: 6px; border: 1px solid #ccc; background: #fff; cursor: pointer; }
  button.primary, a.button.primary { background: #0d63f3; border-color: #0d63f3; color: #fff; }
  a.button { font-weight: 600; padding: 8px 14px; border-radius: 6px; border: 1px solid #ccc; text-decoration: none; }
  .warning { padding: 8px 10px; border-radius: 6px; background: #fff4d6; color: #6b4e00; font-size: 13px; }
  .error { padding: 8px 10px; border-radius: 6px; background: #fdecec; color: #a61b1b; font-size: 13px; }
  .note { margin-top: 16px; font-size: 13px; color: #666; }
  .secondary { margin-top: 12px; }
  .secondary button { border: 0; background: none; color: #0d63f3; padding: 0; font-weight: 500; }
  .divider { display: flex; align-items: center; gap: 12px; margin: 20px 0 12px; color: #666; font-size: 13px; }
  .divider::before, .divider::after { content: ""; flex: 1; border-top: 1px solid #e5e5e5; }
  .social { display: grid; gap: 8px; }
  .social button { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; font-weight: 500; }
  .social button:hover { background: #f5f5f4; }
  .social svg { width: 18px; height: 18px; flex: none; }
`;

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body: string, { nonce, head = "" }: { nonce?: string; head?: string } = {}): Response {
  const script = nonce === undefined ? "'none'" : `'nonce-${nonce}'`;
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}<title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; frame-ancestors 'none'; script-src ${script};`,
      },
    },
  );
}

export function messagePage(title: string, message: string, status = 400): Response {
  const response = page(title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`);
  return new Response(response.body, { status, headers: response.headers });
}

/**
 * Sends the window on to another site, such as an organization's identity
 * provider, from a page of this deployment. A redirect answering a form post
 * won't do: browsers apply `form-action 'self'` to every hop of a form's
 * redirects, so they would stop the window at the first other site. A refresh
 * is an ordinary navigation, and the link covers browsers that ignore it.
 */
export function redirectPage(location: string, title = "Continuing to your organization's sign-in"): Response {
  const url = new URL(location);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https addresses can be continued to");
  const href = escape(url.href);
  return page(
    title,
    `<h1>${escape(title)}…</h1>
     <p>If nothing happens, continue yourself.</p>
     <div class="actions"><a class="button primary" href="${href}">Continue</a></div>`,
    { head: `<meta http-equiv="refresh" content="0;url=${href}">` },
  );
}

const DEV_WARNING = `<p class="warning">Development sign-in: no email is sent, and the code appears below. Never enable this on a shared deployment.</p>`;

function attemptField(attemptKey: string): string {
  return `<input type="hidden" name="attempt" value="${escape(attemptKey)}">`;
}

/** Each social provider's button: its name and mark, drawn inline so the page loads nothing external. */
const SOCIAL_BUTTONS: Record<SocialProvider, { label: string; mark: string }> = {
  google: {
    label: "Continue with Google",
    mark: `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`,
  },
  microsoft: {
    label: "Continue with Microsoft",
    mark: `<svg viewBox="0 0 21 21" aria-hidden="true"><path fill="#F25022" d="M0 0h10v10H0z"/><path fill="#7FBA00" d="M11 0h10v10H11z"/><path fill="#00A4EF" d="M0 11h10v10H0z"/><path fill="#FFB900" d="M11 11h10v10H11z"/></svg>`,
  },
  apple: {
    label: "Continue with Apple",
    mark: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#000" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.56-1.701"/></svg>`,
  },
};

/** Buttons that sign in with a social provider through WorkOS (`/auth/social`), one per provider offered. */
function socialChoices(attemptKey: string, providers: readonly SocialProvider[]): string {
  if (providers.length === 0) return "";
  const buttons = providers
    .map((provider) => `<button type="submit" name="provider" value="${provider}">${SOCIAL_BUTTONS[provider].mark}<span>${escape(SOCIAL_BUTTONS[provider].label)}</span></button>`)
    .join("");
  return `<p class="divider">or</p>
     <form method="post" action="/auth/social" class="social">${attemptField(attemptKey)}${buttons}</form>`;
}

/**
 * First step: the reviewer's email address, and the social providers the
 * deployment offers. The same page serves new and returning reviewers.
 */
export function emailPage(
  attemptKey: string,
  origin: string,
  options: { development: boolean; social: readonly SocialProvider[]; error?: string; email?: string },
): Response {
  return page(
    "Sign in to Critiqs",
    `<h1>Sign in to Critiqs</h1>
     ${options.development ? DEV_WARNING : ""}
     <p>To ${purpose(origin)}, enter your email. We'll send you a code; there's no password.</p>
     ${options.error === undefined ? "" : `<p class="error">${escape(options.error)}</p>`}
     <form method="post" action="/auth/email">
       ${attemptField(attemptKey)}
       <label for="email">Email</label>
       <input id="email" name="email" type="email" autocomplete="email" required autofocus value="${escape(options.email ?? "")}">
       <div class="actions"><button class="primary" type="submit">Send code</button></div>
     </form>
     ${socialChoices(attemptKey, options.social)}`,
  );
}

/** Second step: the code. It never says whether the address already has an account. */
export function codePage(
  attemptKey: string,
  origin: string,
  email: string,
  options: { development: boolean; developmentCode?: string; error?: string; canResend: boolean; connecting?: SocialProvider | null },
): Response {
  const connecting = options.connecting ?? null;
  return page(
    "Enter your code",
    `<h1>Check your email</h1>
     ${options.development ? DEV_WARNING : ""}
     ${
       connecting === null
         ? `<p>If <strong>${escape(email)}</strong> can receive email, a 6-digit code is on its way. It works for 10 minutes.</p>`
         : `<p>Enter the 6-digit code we sent to <strong>${escape(email)}</strong> to connect ${escape(SOCIAL_NAMES[connecting])} to Critiqs. You'll only do this once. The code works for 10 minutes.</p>`
     }
     ${options.developmentCode === undefined ? "" : `<p>Development code: <strong id="development-code">${escape(options.developmentCode)}</strong></p>`}
     ${options.error === undefined ? "" : `<p class="error">${escape(options.error)}</p>`}
     <form method="post" action="/auth/code">
       ${attemptField(attemptKey)}
       <label for="code">Code</label>
       <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required autofocus>
       <div class="actions"><button class="primary" type="submit">Sign in</button></div>
     </form>
     ${
       options.canResend
         ? `<form method="post" action="/auth/email" class="secondary">${attemptField(attemptKey)}<input type="hidden" name="email" value="${escape(email)}">${connecting === null ? "" : '<input type="hidden" name="connect" value="1">'}<button type="submit">Send a new code</button></form>`
         : ""
     }
     <p class="note">Signing in to ${purpose(origin).replace(/<\/?strong>/g, "")}. Only type the code here.</p>`,
  );
}

/** For a new reviewer after their address is verified: the name others will see. */
export function namePage(attemptKey: string, options: { error?: string }): Response {
  return page(
    "Choose your name",
    `<h1>Choose your display name</h1>
     <p>Everyone in the projects you review sees this name on your comments. Your email address is never shown. You can change it later.</p>
     ${options.error === undefined ? "" : `<p class="error">${escape(options.error)}</p>`}
     <form method="post" action="/auth/name">
       ${attemptField(attemptKey)}
       <label for="name">Display name</label>
       <input id="name" name="name" autocomplete="name" maxlength="60" required autofocus>
       <div class="actions"><button class="primary" type="submit">Continue</button></div>
     </form>`,
  );
}

/** Asked the first time a reviewer signs in from a site, so another site cannot borrow their access. */
export function consentPage(attemptKey: string, consentToken: string, origin: string, profile: ReviewerProfile): Response {
  const field = `<input type="hidden" name="attempt" value="${escape(attemptKey)}"><input type="hidden" name="consent" value="${escape(consentToken)}">`;
  return page(
    "Allow this site?",
    `<h1>Allow this site to use Critiqs?</h1>
     <p><strong>${escape(origin)}</strong> wants to show and post feedback as
       <strong>${escape(profile.name)}</strong> (${escape(profile.email)}).</p>
     <p>Only allow sites you use for reviewing prototypes. You will not be asked again for this site.</p>
     <div class="actions">
       <form method="post" action="/auth/consent">${field}<input type="hidden" name="decision" value="cancel"><button type="submit">Cancel</button></form>
       <form method="post" action="/auth/consent">${field}<input type="hidden" name="decision" value="allow"><button class="primary" type="submit">Allow this site</button></form>
     </div>`,
  );
}

/**
 * Hands the result to the component that opened the popup. `postMessage` names
 * the allowed origin, so the browser delivers it to no other site.
 */
export function deliverPage(origin: string, message: Record<string, unknown>): Response {
  const nonce = randomSecret(16);
  const data = JSON.stringify({ message, origin }).replace(/</g, "\\u003c");
  return page(
    "Signing in…",
    `<h1>Returning to the prototype…</h1>
     <p>You can close this window if it stays open.</p>
     <script nonce="${nonce}">
       const { message, origin } = ${data};
       if (window.opener) window.opener.postMessage(message, origin);
       window.close();
     </script>`,
    { nonce },
  );
}

/**
 * Confirms a mute or unsubscribe link before changing anything, so a mail
 * scanner that opens links can't change a reviewer's choices.
 */
export function preferencePage(token: string, description: string): Response {
  return page(
    "Email notifications",
    `<h1>Email notifications</h1>
     <p>${escape(description)}</p>
     <form method="post" action="/notifications/preferences">
       <input type="hidden" name="token" value="${escape(token)}">
       <div class="actions"><button class="primary" type="submit">Confirm</button></div>
     </form>`,
  );
}

/** Asks before reporting a setup email as unwanted, since mail scanners open links in emails. */
export function reportPage(token: string, question: string): Response {
  return page(
    "Unwanted email",
    `<h1>Unwanted email</h1>
     <p>${escape(question)}</p>
     <form method="post" action="${REPORT_PATH}">
       <input type="hidden" name="token" value="${escape(token)}">
       <div class="actions"><button class="primary" type="submit">Stop these emails</button></div>
     </form>`,
  );
}

/** Where a person approves setup running on another device: first, the code it shows. */
export function deviceCodePage(options: { error?: string; status?: number } = {}): Response {
  const response = page(
    "Approve Critiqs setup",
    `<h1>Approve Critiqs setup</h1>
     <p>Enter the code shown where you started setting up Critiqs, such as a terminal or a coding agent. You'll sign in next.</p>
     ${options.error === undefined ? "" : `<p class="error">${escape(options.error)}</p>`}
     <form method="post" action="/auth/device">
       <label for="user-code">Setup code</label>
       <input id="user-code" name="user_code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="XXXX-XXXX" required autofocus>
       <div class="actions"><button class="primary" type="submit">Continue</button></div>
     </form>
     <p class="note">Only enter a code from setup you started yourself. Critiqs never asks for it by email or chat.</p>`,
  );
  return new Response(response.body, { status: options.status ?? 200, headers: response.headers });
}

/** After sign-in: approve or deny the setup, as this reviewer. Asked every time. */
export function deviceApprovalPage(
  attemptKey: string,
  consentToken: string,
  profile: ReviewerProfile,
  { keepSignedIn = false, backend = null, site = null }: { keepSignedIn?: boolean; backend?: string | null; site?: string | null } = {},
): Response {
  const field = `<input type="hidden" name="attempt" value="${escape(attemptKey)}"><input type="hidden" name="consent" value="${escape(consentToken)}">`;
  const who = `<strong>${escape(profile.name)}</strong> (${escape(profile.email)})`;
  // Named by the command line; older ones don't say.
  const downloads = site === null || site === backend ? "" : `, which serves screenshots and page copies from <strong>${escape(site)}</strong>`;
  const where =
    backend === null
      ? ""
      : `<p>This is for the Critiqs backend at <strong>${escape(backend)}</strong>${downloads}. Approve only if you recognize ${downloads === "" ? "this address" : "these addresses"}.</p>`;
  const title = keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?";
  const explanation = keepSignedIn
    ? `<p>The command line or coding agent where you started this will stay signed in as ${who}. It can
         read and change feedback in every Critiqs project you can open.</p>
       <p>Access lasts until you run <code>critiqs sign-out</code> there, it goes unused for 30 days, or 90 days pass.</p>
       <p>Approve only if you started this yourself just now.</p>`
    : `<p>Setup on another device will act as ${who}
         for up to 15 minutes, to create or connect a Critiqs project.</p>
       <p>Approve only if you started this setup yourself just now.</p>`;
  return page(
    title,
    `<h1>${title}</h1>
     ${explanation}
     ${where}
     <div class="actions">
       <form method="post" action="/auth/device/decision">${field}<input type="hidden" name="decision" value="deny"><button type="submit">Deny</button></form>
       <form method="post" action="/auth/device/decision">${field}<input type="hidden" name="decision" value="approve"><button class="primary" type="submit">Approve</button></form>
     </div>`,
  );
}
