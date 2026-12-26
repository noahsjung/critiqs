---
critiqs: patch
critiqs-react: patch
---

Preserve batch record IDs when deduplicating Jira privacy reporter candidates against `fallbackReporters`, and force one token refresh on a `401` from `/app/report-accounts/`, so revoked Jira OAuth accounts (`invalid_grant`) are erased reliably instead of retrying hourly when no healthy reporter is available.
