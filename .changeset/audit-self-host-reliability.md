---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Harden self-hosted server security, reliability, and lifecycle: always use configured `publicUrl` (preserving proxy prefixes) for outbound email links and webhook capture URLs, reject malformed `Origin` headers with HTTP 403, avoid SQLite write locks on `/changes` polls and no-op version bumps, sweep expired unattached uploads and sign-in counters safely in bounded batches, memoize author lookups and reaction grouping, deterministically drain and close path-opened SQLite databases, bound Resend request timeouts with prompt delivery persistence, and sequence HTTP session refreshes with proper `loaded` notifications, poll timeouts, and unmount cleanup.
