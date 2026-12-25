---
critiqs: patch
critiqs-react: patch
critiqs-django: patch
critiqs-flask: patch
critiqs-rails: patch

---

With a self-hosted server, a page reloads its feedback once after a person's own change instead of twice: the server's answer to a change now names the new version in an `X-Critiqs-Version` header. Update both the server and the component to get it; either one with an older other works as before. Copying a thread page's link again also no longer reloads everyone's open pages.
