---
critiqs: patch
critiqs-react: patch
critiqs-django: patch
critiqs-flask: patch
critiqs-rails: patch
---

Validate extra-credit overage caps against the allowed whole-number range (`0` to `100,000,000`) in the billing dialog, client transports, and self-hosted HTTP argument validation so overflowing or out-of-range inputs are rejected before serialization instead of becoming `Infinity` or `null`.
