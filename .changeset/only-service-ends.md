---
"critiqs-react": patch
"critiqs": patch
"critiqs-rails": patch
"critiqs-django": patch
"critiqs-flask": patch
---

A sign-in now ends only on the Critiqs service's own refusal. A 401 from something else in the way, such as a company proxy's login page or an empty answer, no longer signs a person out; Critiqs treats it as not reaching its service and keeps the sign-in. A renewal the service rate-limits keeps the wait the service asked for. A screenshot upload whose token the service refuses renews the token at once and is sent once more. Writing a comment no longer re-renders the toolbar on every update of the page, which after a short outage could make the panel stop with an error and leave the comment on "Saving…".
