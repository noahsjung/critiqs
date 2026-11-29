---
"critiqs-react": patch
"critiqs": patch
"critiqs-rails": patch
"critiqs-django": patch
"critiqs-flask": patch
---

Test deployments can shorten access tokens with `CRITIQS_TEST_ACCESS_TOKEN_SECONDS` (30 to 900 seconds), so tests of a sign-in renewing or ending take about a minute. It never lengthens them, and unset, tokens last 15 minutes as before.
