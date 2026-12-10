// Vercel Web Analytics for the static pages; the website app in site/app has
// its own (apps/web/src/analytics.ts). Load it before
// /_vercel/insights/script.js. It records the page's path only, never a query
// or fragment, and a page whose script tag sets data-path (the 404 page)
// records that instead of the address someone typed or followed.
const trackedPath = document.currentScript?.dataset.path;
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
window.va("beforeSend", (event) => {
  const url = new URL(event.url);
  return { ...event, url: url.origin + (trackedPath ?? url.pathname) };
});
