// Page copies that turn text into markup when they are written out and parsed
// again (mutation XSS), each hiding a `<meta name="referrer"
// content="unsafe-url">` and an image. Shared by the core tests (happy-dom)
// and the real-Chrome check (apps/web/scripts/check-copy-referrer.ts), so a
// new family is added once.

const META = '<meta name=referrer content=unsafe-url>';

/** Each payload's body HTML, its images loading from `host`. */
export function mxssPayloads(host: string): Record<string, string> {
  const image = (name: string) => `<img src=${host}/${name}.png>`;
  const escaped = (html: string) => html.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    // Nested forms: the second form is dropped on the next parse, so the MathML `style` there reads its text as markup.
    "form-math": `<form><math><mtext></form><form><mglyph><style></math>${META}${image("form-math")}`,
    "form-svg": `<form><math><mtext></form><form><mglyph><svg><mtext><style><path id="</style>${META}${image("form-svg")}">`,
    "svg-style": `<svg></p><style><a id="</style>${META}${image("svg-style")}">`,
    "math-style": `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;/mglyph&gt;${escaped(META)}${escaped(image("math-style"))}">`,
    "select-template": `<select><template><style><!--</style><a rel="--></style>${META}${image("select-template")}"></template></select>`,
    noembed: `<noembed><img title="</noembed>${META}${image("noembed")}"></noembed>`,
    noscript: `<noscript><p title="</noscript>${META}${image("noscript")}"></noscript>`,
    noframes: `<noframes><p title="</noframes>${META}${image("noframes")}"></noframes>`,
    xmp: `<xmp><img title="</xmp>${META}${image("xmp")}"></xmp>`,
    "svg-meta": `<svg>${META.replace(">", " />")}</svg>${image("svg-meta")}`,
  };
}

/** The payload whose referrer meta is text on the first parse and markup on the second, in Chrome. */
export const MUTATING_PAYLOAD = "form-math";
