---
critiqs: patch
critiqs-react: patch
---

Preserve batch record IDs when deduplicating Jira privacy reporter candidates against `fallbackReporters`, require an explicit `invalid_grant` error from Atlassian's token endpoint before treating a refresh failure as a revocation, scope revocation erasure to the affected connection rather than sibling users' rows, and force one token refresh on a `401` from `/app/report-accounts/`.
