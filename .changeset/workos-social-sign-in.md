---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
"critiqs-django": minor
"critiqs-flask": minor
---

Critiqs Cloud's sign-in window can offer "Continue with Google", "Continue with Microsoft", and "Continue with Apple" through WorkOS, for the providers the operator lists in `WORKOS_SOCIAL_PROVIDERS`; `/critiqs/config` reports them as `socialSignIn`. The first time a reviewer signs in with a provider account, Critiqs emails a one-time code to the address the provider reported, and only that code connects the account, so a provider's unverified address can't open someone else's account. After that, the account signs in with one click and keeps the same account, organizations, and allowed sites as with an email code. An organization that requires its own sign-in for a domain still requires it.

Critiqs's panels now keep the sign-in service's `sso-required` answer as its own error code (`PanelSignInErrorCode`) instead of an unknown one, so a review link's in-page sign-in for such an address offers the website's sign-in window, as a fallback through the organization's own sign-in, instead of ending at an error. Deployments without WorkOS credentials, including your own Convex deployment, work as before.
