// For e2e/html*.spec.ts: what the safe-HTML module (src/html/) must allow,
// and what it must never. Written out here by hand from the planned lists,
// not read from the module's own table, so a name added to that table, or
// dropped from it, fails a spec.

/** Every allowed element. */
export const ALLOWED = [
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "br", "hr", "b", "i", "strong", "em", "u", "s", "strike", "del", "ins",
  "sub", "sup", "code", "kbd", "mark", "tt", "small", "q", "samp", "var",
  "abbr", "cite", "dfn", "time", "span", "wbr", "bdo", "ruby", "rt", "rp",
  "div", "pre", "blockquote", "details", "summary", "figure", "figcaption",
  "ul", "ol", "li", "dl", "dt", "dd",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
  "a", "img",
];

/** The allowed elements with no content and no end tag. */
export const VOID = ["br", "hr", "wbr", "img"];

/** A table's parts, which are drawn only inside a `table`. */
export const TABLE_PARTS = ["caption", "thead", "tbody", "tfoot", "tr", "th", "td"];

/** The attributes any allowed element may have, with a value each keeps. */
export const GLOBAL: Record<string, string> = {
  title: "A title",
  lang: "en-GB",
  dir: "rtl",
  align: "center",
};

/** Each element's own attributes, with a value each keeps. */
export const OWN: Record<string, Record<string, string>> = {
  a: { href: "https://example.com/" },
  img: { src: "https://example.com/a.png", alt: "Alt text", width: "120", height: "50%" },
  td: { colspan: "2", rowspan: "3", valign: "top", width: "40", height: "30" },
  th: { colspan: "2", rowspan: "3", valign: "bottom", width: "40%", height: "30" },
  table: { width: "100%", border: "1", cellpadding: "4", cellspacing: "0" },
  ol: { start: "5", type: "a", reversed: "" },
  li: { value: "7" },
  details: { open: "" },
  time: { datetime: "2026-11-19T10:30:00Z" },
};

/**
 * Elements that are never allowed: the main ones, by name, then the
 * rest of HTML that draws, loads, submits or scripts, and some that
 * aren't HTML at all.
 */
export const NEVER_ELEMENTS = [
  "script", "style", "iframe", "frame", "object", "embed", "video", "audio",
  "source", "track", "canvas", "svg", "math", "form", "input", "button",
  "select", "textarea", "option", "link", "meta", "base", "template",
  "noscript", "title", "xmp", "plaintext",

  "html", "head", "body", "frameset", "noframes", "noembed", "applet",
  "param", "picture", "map", "area", "portal", "fencedframe", "dialog",
  "menu", "label", "fieldset", "legend", "datalist", "optgroup", "output",
  "progress", "meter", "keygen", "isindex", "marquee", "blink", "bgsound",
  "layer", "ilayer", "nobr", "font", "big", "center", "listing", "image",
  "col", "colgroup", "slot", "search", "main", "section", "article", "aside",
  "header", "footer", "nav", "address", "hgroup", "data", "bdi", "h7", "h8",
  "animate", "set", "use", "foreignobject", "annotation-xml", "mglyph",
  "x-custom", "o:p", "xml",
];

/**
 * Attributes that are never allowed, on any element: the main ones,
 * then the rest of what scripts, styles, names, loads or submits.
 */
export const NEVER_ATTRIBUTES = [
  "onclick", "ondblclick", "onmousedown", "onmouseup", "onmouseover",
  "onmouseenter", "onmouseleave", "onmousemove", "onmouseout", "onwheel",
  "onpointerdown", "onpointerover", "onpointerenter", "ontouchstart",
  "onkeydown", "onkeyup", "onkeypress", "onfocus", "onblur", "onfocusin",
  "onfocusout", "onload", "onerror", "onabort", "onloadstart", "onloadeddata",
  "oncanplay", "onplay", "onended", "ontoggle", "onbeforetoggle", "onscroll",
  "onscrollend", "onresize", "oninput", "onchange", "onsubmit", "onreset",
  "onselect", "oninvalid", "onsearch", "oncopy", "oncut", "onpaste",
  "ondrag", "ondragstart", "ondrop", "oncontextmenu", "onauxclick",
  "onanimationstart", "onanimationend", "onanimationiteration",
  "ontransitionend", "ontransitionstart", "onwebkitanimationstart",
  "onbegin", "onend", "onrepeat", "onshow", "onstart", "onfinish",
  "onbeforeprint", "onafterprint", "onhashchange", "onmessage", "onpageshow",
  "onpopstate", "onstorage", "onunload", "onbeforeunload", "oncontentvisibilityautostatechange",
  "on", "onx",

  "style", "class", "id", "name", "target", "rel", "tabindex", "accesskey",
  "contenteditable", "draggable", "srcset", "sizes", "usemap", "ismap",
  "longdesc", "cite", "background",
  "form", "formaction", "formmethod", "formtarget", "formenctype",
  "formnovalidate",
  "data-x", "data-foo-bar", "data-", "aria-label", "aria-hidden",
  "aria-describedby", "role",
  "xmlns", "xmlns:xlink", "xlink:href", "xml:base", "xml:lang",

  "action", "method", "enctype", "autofocus", "download", "ping",
  "referrerpolicy", "crossorigin", "integrity", "nonce", "loading",
  "decoding", "fetchpriority", "poster", "autoplay", "controls", "srcdoc",
  "sandbox", "allow", "allowfullscreen", "is", "slot", "part", "popover",
  "popovertarget", "command", "commandfor", "inert", "hidden", "spellcheck",
  "translate", "enterkeyhint", "inputmode", "autocapitalize",
  "itemprop", "itemscope", "itemtype", "itemid", "itemref",
  "bgcolor", "color", "face", "size", "hspace", "vspace", "nowrap",
  "charset", "coords", "shape", "code", "codebase", "data", "classid",
  "dynsrc", "lowsrc", "manifest", "profile", "http-equiv", "content",
  "attributename", "to", "from", "values", "elementtiming", "blocking",
];
