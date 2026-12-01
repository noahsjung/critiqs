# Chrome Web Store listing

What to enter in the Chrome Web Store's developer dashboard when uploading
`release/critiqs-extension-<version>.zip` (`bun run package`). Keep it in step
with the manifest: a new permission needs a justification here before it ships.

## Before the first upload

- **A privacy policy URL:** `https://critiqs.app/privacy`. The store requires
  one for an extension that handles personal data. The page is built from
  `site-src/content/pages/privacy.md`; fill in its marked decisions and remove
  its draft note before entering the URL.
- **Screenshots.** At least one, 1280×800 or 640×400: a page with Critiqs's
  toolbar, a comment beside its element, and Mockup mode over the page.
  `bun run check:checklist` saves them as it runs.
- **A small promo tile**, 440×280, if the listing should have one.

## Listing

**Name:** Critiqs

**Summary** (at most 132 characters):

> Comment on any page you can open, without the team installing anything.

**Category:** Developer Tools

**Description:**

> Critiqs lets you leave feedback on a web page in place: on a staging site,
> a prototype, a logged-in app, or a page on your own computer. Click the
> Critiqs icon, and Critiqs's toolbar appears on the page.
>
> - Comment on an element: pick it on the page, write, and a pin marks it.
>   The comment keeps a screenshot of what you saw.
> - Your team sees the same pins and threads, replies, and resolves them.
> - Copy a comment's link to share it. It opens on Critiqs's website, even for
>   people without the extension.
> - Mockup mode freezes the page into a copy, where you ask Critiqs AI for a
>   change and see the new version in place.
> - Sites with Critiqs already built in keep their own; the extension stays
>   out of the way.
>
> Critiqs asks for no access to your sites when you install it. It reads a page
> only after you click its icon there. To show comments on a site without a
> click, turn on **Show comments here automatically** in Critiqs's account
> menu: Chrome then asks you for that one site.

## Single purpose

> Leave and read review comments on the web page in the current tab, for a
> Critiqs project.

## Permission justifications

| Permission | Why Critiqs needs it |
| --- | --- |
| `activeTab` | When the person clicks the Critiqs icon, Critiqs adds its toolbar and comments to that tab and takes the screenshot a new comment keeps. It has no access to the page before that click. |
| `scripting` | Adds Critiqs to the tab after the click, and again when that tab reloads on the same site. For a site where the person turned on **Show comments here automatically**, registers Critiqs for that one site so it shows on later visits. |
| `storage` | Keeps the person signed in, the project they chose for each site, and their settings, on this computer. |
| Optional host access (`<all_urls>`) | Never asked for at install. Requested for one site at a time, only when the person turns on **Show comments here automatically** for it, and given back when they turn it off. |

**`externally_connectable`** (not a permission): lists only
`https://critiqs.app`, Critiqs's own website, which asks whether the extension
is installed so it offers the extension only to people without it. The
extension answers that one question with its version and nothing else.

**Remote code:** No. Every script is in the package. Mockup mode shows a copy
of the page in a frame where no script runs. Two pages of the extension are
web-accessible, at addresses Chrome changes each session, and are framed in
Critiqs's card on the page: `allow.html`, which asks Chrome for that site's
access from the person's click, and `signin.html`, where the person signs in,
so the page can't see what they type. Keys and tokens are entered in a window
of the extension's own, never on the page.

## Data use

What the store's privacy practices form asks, answered for this version:

| Data | Collected | What for |
| --- | --- | --- |
| Personally identifiable information | Yes: email address and display name | Signing in, and showing who wrote a comment |
| Authentication information | Yes: sign-in tokens, kept in the extension on this computer | Staying signed in |
| Website content | Yes, only on pages where the person uses Critiqs: the comments they write, a screenshot of the visible page with each comment, the page's address and the element commented on, and, in Mockup mode, a copy of the page | The review comments themselves |
| Web history | No list of visited pages. A page's address goes to Critiqs only when the person opens Critiqs on it, comments on it, or turned on its automatic comments | |
| Everything else (health, financial, location, personal communications, user activity) | No | |

Data is not sold, not used for anything but Critiqs itself, and not used to
decide credit or lending.
