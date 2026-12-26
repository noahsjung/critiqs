---
critiqs: patch
critiqs-react: patch
---

Preserve Jira connections when Atlassian's `/me` profile endpoint returns an ambiguous HTTP `403` (such as a proxy, CDN, or WAF block page) or unexpected `4xx` during personal data refreshes, erasing only on confirmed Atlassian OAuth/revocation or scope refusals.
