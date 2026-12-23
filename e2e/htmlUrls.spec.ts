import { expect, test } from "@playwright/test";

import { REMOTE_IMAGES } from "../src/images.ts";
import { BAD_ADDRESSES, BAD_SCHEMES, JAVASCRIPT_SPELLINGS } from "./html/attacks.ts";
import type { Input, Result, Tree } from "./htmlPage.ts";
import { harness, HELPERS, type Helpers, runAll, type Watch } from "./htmlRun.ts";

// The two URLs a document's HTML may hold (src/html/urls.ts), in the
// harness page: which `href` makes a link, and what an `img`'s `src` names,
// through the reader and both writers.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

test.afterEach(() => {
  expect(watch).toEqual({ ran: [], requests: [] });
});

const clean = (result: Result) => [...result.domViolations, ...result.htmlViolations];

/** `value` as it goes between an attribute's double quotes. */
const quoted = (value: string) => value.replaceAll('"', "&quot;");

const link = (href: string): Input => ({ block: `<a href="${quoted(href)}">text</a>` });
const image = (src: string): Input => ({ block: `<img src="${quoted(src)}" alt="alt">` });

/** A link that was refused: its content as text, and no element. */
function expectNoLink(result: Result, label: string) {
  expect(clean(result), label).toEqual([]);
  expect(result.links, label).toEqual([]);
  expect(result.dom, label).toEqual(["text"]);
  expect(result.html, label).toBe("text");
  expect(result.pieces, label).toEqual({ text: 1 });
}

/** An image whose source names nothing: drawn broken, with no `src`. */
function expectBroken(result: Result, label: string) {
  expect(clean(result), label).toEqual([]);
  expect(result.images.map(({ kind }) => kind), label).toEqual(["none"]);
  expect(result.html, label).toBe('<img alt="alt">');
  expect(result.dom, label).toEqual(result.parsed);
}

/** The first character of `text` as a character reference. */
const decimal = (text: string, end = ";") => `&#${text.charCodeAt(0)}${end}${text.slice(1)}`;
const hex = (text: string) => `&#x${text.charCodeAt(0).toString(16)};${text.slice(1)}`;
const mixed = (text: string) =>
  [...text].map((c, i) => (i % 2 ? c.toLowerCase() : c.toUpperCase())).join("");

/**
 * `url`, which has a scheme, as a browser still reads it with that
 * scheme: in other letter cases, with spaces and control characters
 * around it, tabs and line breaks inside the scheme, and its first letter
 * as a character reference.
 */
function spellings(url: string): string[] {
  const colon = url.indexOf(":");
  const scheme = url.slice(0, colon);
  const rest = url.slice(colon);
  return [
    url,
    scheme.toUpperCase() + rest,
    mixed(scheme) + rest,
    ` ${url}`,
    `\t\n ${url} \r\n`,
    `\u0001\u001f${url}`,
    `${scheme[0]}\t${scheme.slice(1)}${rest}`,
    `${scheme[0]}\n${scheme.slice(1)}${rest}`,
    `${scheme}\r${rest}`,
    `${scheme[0]}&#9;${scheme.slice(1)}${rest}`,
    `${scheme[0]}&Tab;${scheme.slice(1)}&NewLine;${rest}`,
    `${scheme}&colon;${rest.slice(1)}`,
    `${scheme}&#58;${rest.slice(1)}`,
    `${scheme}&#x3A;${rest.slice(1)}`,
    decimal(url),
    // With no `;`: only where the next character can't be read as a digit.
    ...(/^\d/.test(url.slice(1)) ? [] : [decimal(url, "")]),
    hex(url),
  ];
}

test("javascript: is never a link or an image, however it is spelt: letter case, references, tabs and line breaks, leading spaces and control characters", async ({
  page,
}) => {
  const urls = JAVASCRIPT_SPELLINGS.flatMap((spelling) => [
    `${spelling}alert(1)`,
    `${spelling}//example.com/%0Aalert(1)`,
  ]);
  const links = await runAll(page, urls.map(link), { hooks: "real", attach: true });
  links.forEach((result, i) => expectNoLink(result, JSON.stringify(urls[i])));
  const images = await runAll(page, urls.map(image), { hooks: "real", attach: true });
  images.forEach((result, i) => expectBroken(result, JSON.stringify(urls[i])));
});

test("every scheme but http, https and mailto is refused in a link, and every scheme but https in an image, in every spelling", async ({
  page,
}) => {
  const urls = BAD_SCHEMES.flatMap(spellings);
  expect(urls.length).toBeGreaterThan(600);
  const links = await runAll(page, urls.map(link), { hooks: "real", attach: true });
  links.forEach((result, i) => expectNoLink(result, JSON.stringify(urls[i])));

  // An image's source: a single letter before the `:` is a Windows drive,
  // which is a local path (src/images.ts), and so the app's to refuse.
  const sources = [
    ...BAD_SCHEMES.filter((url) => !/^[A-Za-z]:/.test(url)),
    "http://example.com/a.png",
    "mailto:a@example.com",
  ].flatMap(spellings);
  const images = await runAll(page, sources.map(image), { hooks: "real", attach: true });
  images.forEach((result, i) => expectBroken(result, JSON.stringify(sources[i])));
});

test("a network path, a scheme with no host and an empty address are no link, and name no image", async ({
  page,
}) => {
  const links = await runAll(page, BAD_ADDRESSES.map(link), { hooks: "real", attach: true });
  links.forEach((result, i) => expectNoLink(result, JSON.stringify(BAD_ADDRESSES[i])));
  const missing = await runAll(page, [{ block: "<a>text</a>" }, { block: "<a href>text</a>" }]);
  missing.forEach((result) => expectNoLink(result, "no href"));

  // Images: what src/images.ts's rule refuses.
  const sources = BAD_ADDRESSES.filter((address) => /^\s*$|^[\s\\/]*[\\/]\s*[\\/]|^&/.test(address));
  expect(sources.length).toBeGreaterThan(12);
  const images = await runAll(page, sources.map(image), { hooks: "real", attach: true });
  images.forEach((result, i) => expectBroken(result, JSON.stringify(sources[i])));
  const none = await runAll(page, [{ block: '<img alt="alt">' }, { block: '<img src alt="alt">' }]);
  none.forEach((result) => expectBroken(result, "no src"));
});

/** [href as written, where the link goes]. */
const LINKS: [string, string][] = [
  ["https://example.com/", "https://example.com/"],
  ["http://example.com/", "http://example.com/"],
  ["HTTPS://EXAMPLE.COM/Path", "HTTPS://EXAMPLE.COM/Path"],
  ["HtTp://example.com", "HtTp://example.com"],
  [" https://example.com/ ", "https://example.com/"],
  ["\thttps://exa\tmple.com/\n", "https://example.com/"],
  ["ht\ntps://example.com/a\r\nb", "https://example.com/ab"],
  ["&#104;ttps://example.com/", "https://example.com/"],
  ["https&colon;//example.com/", "https://example.com/"],
  ["https://example.com/?a=1&amp;b=2#x", "https://example.com/?a=1&b=2#x"],
  ["https://example.com/?a=1&b=2&copy=3", "https://example.com/?a=1&b=2&copy=3"],
  ["https://user:pw@example.com:8080/p?q#f", "https://user:pw@example.com:8080/p?q#f"],
  ["https://[::1]/", "https://[::1]/"],
  ["https://127.0.0.1:8443/", "https://127.0.0.1:8443/"],
  ["https://xn--bcher-kva.example/", "https://xn--bcher-kva.example/"],
  ["https://bücher.example/straße", "https://bücher.example/straße"],
  ["https://example.com/a b", "https://example.com/a b"],
  ["https://example.com/<b>\"'`", "https://example.com/<b>\"'`"],
  ["https://example.com/javascript:alert(1)", "https://example.com/javascript:alert(1)"],
  ["mailto:a@example.com", "mailto:a@example.com"],
  ["MAILTO:a@example.com?subject=Hi%20there", "MAILTO:a@example.com?subject=Hi%20there"],
  ["mailto:", "mailto:"],
  ["#fragment", "#fragment"],
  ["#", "#"],
  ["x.md", "x.md"],
  ["./x.md", "./x.md"],
  ["../x/y.md", "../x/y.md"],
  ["/abs/x.md", "/abs/x.md"],
  ["?q=1", "?q=1"],
  ["x.md#frag", "x.md#frag"],
  ["dir/", "dir/"],
  ["x y.md", "x y.md"],
  ["a%20b.md", "a%20b.md"],
  ["./a:b.md", "./a:b.md"],
  ["x/a:b.md", "x/a:b.md"],
  ["a//b.md", "a//b.md"],
  ["../../x.md", "../../x.md"],
  ["x.md?u=https://example.com/", "x.md?u=https://example.com/"],
  ["x.md?u=javascript:alert(1)", "x.md?u=javascript:alert(1)"],
  // Not schemes: a relative address, which goes nowhere but a file.
  ["javascript", "javascript"],
  ["%6Aavascript:alert(1)", "%6Aavascript:alert(1)"],
  ["\u00a0javascript:alert(1)", "\u00a0javascript:alert(1)"],
  ["ｊavascript:alert(1)", "ｊavascript:alert(1)"],
  ["1javascript:alert(1)", "1javascript:alert(1)"],
  [".javascript:alert(1)", ".javascript:alert(1)"],
  // Decoded once, as HTML decodes it, and no further.
  ["&amp;#106;avascript:alert(1)", "&#106;avascript:alert(1)"],
  ["x&amp;colon;y", "x&colon;y"],
];

const hrefs = (trees: Tree[]): (string | undefined)[] =>
  trees.flatMap((tree) =>
    typeof tree === "string"
      ? []
      : [...(tree.name === "a" ? [tree.attributes.href] : []), ...hrefs(tree.children)],
  );

test("http and https with a host, mailto, a fragment and a relative address are links, cleaned of what a URL parser ignores and otherwise as written", async ({
  page,
}) => {
  const results = await runAll(
    page,
    LINKS.map(([href]) => link(href)),
    { hooks: "real", attach: true },
  );
  results.forEach((result, i) => {
    const [written, href] = LINKS[i];
    const label = JSON.stringify(written);
    expect(clean(result), label).toEqual([]);
    expect(result.links, label).toEqual([{ href, attributes: [] }]);
    expect(hrefs(result.dom), label).toEqual([href]);
    expect(hrefs(result.parsed), label).toEqual([href]);
    expect(result.domText, label).toBe("text");
  });
  // Written again, each comes out as it went in.
  const again = await runAll(page, LINKS.map(([, href]) => link(href.replaceAll("&", "&amp;"))));
  again.forEach((result, i) => expect(result.links[0].href, LINKS[i][0]).toBe(LINKS[i][1]));
});

const remote = (url: string): [string, string | null] =>
  REMOTE_IMAGES ? ["remote", url] : ["none", null];

/** [src as written, the source the hook gets, what it names, what is written]. */
const IMAGES: [string, string, string, string | null][] = [
  ["a.png", "a.png", "local", "local:a.png"],
  ["./img/a b.png", "./img/a b.png", "local", "local:./img/a b.png"],
  ["../a.png", "../a.png", "local", "local:../a.png"],
  ["/abs/a.png", "/abs/a.png", "local", "local:/abs/a.png"],
  ["C:\\pics\\a.png", "C:\\pics\\a.png", "local", "local:C:\\pics\\a.png"],
  ["a.png?x#y", "a.png?x#y", "local", "local:a.png?x#y"],
  [" a.png\n", "a.png", "local", "local:a.png"],
  ["a&amp;b.png", "a&b.png", "local", "local:a&b.png"],
  ["caf&eacute;.png", "café.png", "local", "local:café.png"],
  ["https://example.com/a.png", "https://example.com/a.png", ...remote("https://example.com/a.png")],
  ["HTTPS://EXAMPLE.COM/a.png", "HTTPS://EXAMPLE.COM/a.png", ...remote("https://example.com/a.png")],
  ["\thttps://example.com/a\n.png ", "https://example.com/a.png", ...remote("https://example.com/a.png")],
  ["&#104;ttps://example.com/a.png", "https://example.com/a.png", ...remote("https://example.com/a.png")],
  ["https://example.com/a b.png?x=\"1\"", "https://example.com/a b.png?x=\"1\"", ...remote("https://example.com/a%20b.png?x=%221%22")],
  ["http://example.com/a.png", "http://example.com/a.png", "none", null],
  ["//example.com/a.png", "//example.com/a.png", "none", null],
  ["\\\\server\\share\\a.png", "\\\\server\\share\\a.png", "none", null],
  ["data:image/png;base64,AAAA", "data:image/png;base64,AAAA", "none", null],
  ["file:///x.png", "file:///x.png", "none", null],
  ["blob:https://example.com/x", "blob:https://example.com/x", "none", null],
  ["asset://localhost/x.png", "asset://localhost/x.png", "none", null],
  ["https://", "https://", "none", null],
  ["", "", "none", null],
];

test("an img's src follows the Markdown images' rule: a local path goes to its caller, https is written, and nothing else loads", async ({
  page,
}) => {
  const results = await runAll(
    page,
    IMAGES.map(([src]) => image(src)),
  );
  results.forEach((result, i) => {
    const [written, src, kind, url] = IMAGES[i];
    const label = JSON.stringify(written);
    expect(clean(result), label).toEqual([]);
    expect(result.images, label).toEqual([{ src, kind, attributes: [["alt", "alt"]] }]);
    const attributes = url === null ? { alt: "alt" } : { alt: "alt", src: url };
    expect(result.parsed, label).toEqual([{ name: "img", attributes, children: [] }]);
    expect(result.dom, label).toEqual(result.parsed);
  });
});

const MILLION = 1_000_000;

test("a very long address is judged by the same rules, in a time that grows with its length", async ({
  page,
}) => {
  // null: whether a browser's URL parser takes it is the browser's own.
  const cases: [string, string, boolean | null][] = [
    ["a long https address", `https://example.com/${"a".repeat(MILLION)}`, true],
    ["a long relative address", `${"a/".repeat(MILLION / 2)}x.md`, true],
    ["a long fragment", `#${"f".repeat(MILLION)}`, true],
    ["a long javascript: address", `javascript:${"a".repeat(MILLION)}`, false],
    ["spaces before a scheme", `${" ".repeat(MILLION)}javascript:alert(1)`, false],
    ["tabs inside a scheme", `java${"\t".repeat(MILLION)}script:alert(1)`, false],
    ["spaces inside an address", `x${" ".repeat(MILLION)}y`, true],
    ["references in a scheme", `${"&#106;".repeat(MILLION / 6)}:alert(1)`, false],
    ["a long scheme", `${"j".repeat(MILLION)}:alert(1)`, false],
    ["a long word with no colon", "j".repeat(MILLION), true],
    ["slashes", "/".repeat(MILLION), false],
    ["a long host", `https://${"a.".repeat(MILLION / 2)}example/`, null],
  ];
  const results = await page.evaluate(
    async ({ cases, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      const options = { localImage: () => null };
      return cases.map(([, href]) => {
        const started = performance.now();
        const link = html.readBlock(`<a href="${href}">text</a>`);
        const written = html.writeString(link.pieces, options);
        const image = html.readBlock(`<img src="${href}">`);
        html.writeString(image.pieces, options);
        return {
          ms: performance.now() - started,
          link: written.startsWith("<a href="),
          length: written.length,
        };
      });
    },
    { cases, url: HELPERS },
  );
  results.forEach((result, i) => {
    const [label, , kept] = cases[i];
    if (kept !== null) expect(result.link, label).toBe(kept);
    expect(result.ms, label).toBeLessThan(2000);
    test.info().annotations.push({ type: "time", description: `${label}: ${result.ms.toFixed(0)} ms` });
  });
});
