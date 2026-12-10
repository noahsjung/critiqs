---
"critiqs": minor
---

`critiqs init` now prevents silently creating projects in the home organization when an account belongs to multiple organizations, and helps recover when a Free plan hits its project limit:

- Accounts with one organization create the project there immediately and print the selected organization name.
- Accounts with two or more organizations show an interactive picker displaying each organization's plan and project slot status (such as `Free (0/1 used)`, `Free (1/1 — full)`, `Plus (2/10 used)`, or `Founder (unlimited)`).
- Adds `--org <name-or-id>` to `critiqs init` (and `org` on the MCP `critiqs_setup_start` tool) for scripts and coding agents, matching by organization ID or case-insensitive name and listing available organizations when omitted, unmatched, or ambiguous in non-interactive runs.
- When the selected organization is at its project limit, interactive runs offer to switch to another organization with open slots, and non-interactive runs list open-slot organizations with a concrete `--org` retry hint alongside a link to manage projects.
