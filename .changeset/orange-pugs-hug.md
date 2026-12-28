---
critiqs: patch
critiqs-react: patch
critiqs-vue: patch
critiqs-nuxt: patch
critiqs-svelte: patch
critiqs-angular: patch
critiqs-astro: patch
critiqs-solid: patch
critiqs-rails: patch
critiqs-django: patch
critiqs-flask: patch
---

Update bundled runtime and build dependencies (Convex 1.52.0, AI SDK 7.1.16 and providers, Svelte 5.63.0, and TypeScript 7.1.2 for non-Svelte packages while keeping TypeScript 6.x in critiqs-svelte), and prevent Vercel AI Gateway requests from forwarding an ambient `x-vercel-oidc-token` from the Vercel runtime environment alongside an explicit API key.
