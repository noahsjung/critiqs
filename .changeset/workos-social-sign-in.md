---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
"critiqs-django": minor
"critiqs-flask": minor
---

Critiqs Cloud's sign-in window can offer "Continue with Google", "Continue with Microsoft", and "Continue with Apple" through WorkOS, for the providers the operator lists in `WORKOS_SOCIAL_PROVIDERS`; `/critiqs/config` reports them as `socialSignIn`. A reviewer who signs in this way keeps the same account, organizations, and allowed sites as with an email code, and an organization that requires its own sign-in for a domain still requires it. Deployments without WorkOS credentials, including your own Convex deployment, work as before.
