# Parity

A document for e2e/export.spec.ts: constructs where a renderer can read
Markdown differently from live preview.

## Reference links

[defined] and [Defined][] and [text][DEFINED], but [undefined], [text][nowhere]
and [also undefined][] stay as typed. A footnote[^1] is text.

[a][b][c] links only the last pair's text. An image by reference: ![alt][defined]
and one that isn't: ![alt][nowhere].

[defined]: https://example.com/defined "Title"
[c]: https://example.com/c
[^1]: Not a definition, as it has words after the destination.

## Bare autolinks

Bare www.example.com and https://example.com/path?q=1, and mail to
someone@example.com. In brackets (https://example.com/a_(b)), ending a
sentence https://example.com. And *www.emphasised.example.com*.

Not links: example.com, notaurl.x, ftp://example.com/file, a@b, wwwx.example.com,
x_www.example.com, _under@example.com and http://localhost.

An angle autolink <https://example.com/angle> and an address <a@example.com>.

## Tasks

- [ ] open
- [x] done
- [X] also done
- [ ]no space, so no task
- [-] not a task
- not at the start [ ] either

1. [ ] ordered task
2. [defined] a link, not a task
3. [x] done, where `x` is a label too

- [x] loose

  [ ] a second paragraph that is a task too

[x]: https://example.com/x

## Raw HTML

Each case below is a document's HTML, which src/html/'s one allowlist
reads for live preview and the export alike: e2e/exportSafeHtml.spec.ts
checks, case by case, that the export draws the elements and the text that
live preview's reading draws. Each is a paragraph, a heading, a table or
HTML blocks, with no Markdown block between them.

### A block whose text isn't Markdown

<div class="note">
*not emphasis* and [defined] is not a link here
# not a heading
- not a list
</div>

### A comment

<!-- a comment
with [defined] in it -->

### Preformatted text

<pre>
| not | a table |
| --- | --- |
</pre>

### Inline tags

Inline <span title="[defined]">tags</span> and <br/> are drawn, and so are
<b>bold <i>italic</i></b>, <kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O,
x<sup>2</sup>, <mark>marked</mark>, <u>under</u>, <ins>in</ins>,
<del>out</del>, <s>struck</s>, <strike>struck too</strike> and <small>small</small>.

### More inline tags

<strong>strong</strong> <em>em</em> <code>code</code> <tt>tt</tt>
<samp>samp</samp> <var>var</var> <cite>cite</cite> <dfn>dfn</dfn> <q>q</q>
<abbr title="HyperText Markup Language">HTML</abbr>
<time datetime="2026-11-19">19 November</time>
<span lang="fr" dir="ltr">bonjour</span> <bdo dir="rtl">bdo</bdo> long<wbr>word
<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby>

### Inline links and images

A <a href="https://example.com/html" title="Example">link</a>, a
<a href="other.md">relative one</a>, a <a href="mailto:a@example.com">mail one</a>,
<a href="javascript:alert(1)">one that goes nowhere</a> and <a>one with no address</a>;
<img src="pic.png" alt="local" width="20" height="10">,
<img src="https://example.com/remote.png" alt="remote">,
<img src="http://example.com/plain.png" alt="plain http"> and <img alt="no source">.

### Tags that pair with nothing, and tags outside the list

<b>unclosed and </i> stray, <span onclick="go()" style="color: red" class="c" id="i">attributes dropped</span>,
<font color="red">unknown</font>, <!-- a comment --> and <script>go()</script>.

### Inline tags in a heading

#### A heading with <kbd>K</kbd>, <mark>marked</mark> and <a href="https://example.com/h">a link</a>

### A centred block, as READMEs have

<div align="center">
  <img src="logo.png" alt="Logo" width="120">
  <h1 align="center">Project <small>v2</small></h1>
  <p align="center">
    <a href="https://example.com/ci"><img src="https://example.com/badge.svg" alt="badge" height="20"></a>
    <a href="#install">Install</a> · <a href="docs/usage.md">Usage</a>
  </p>
</div>

### Headings

<h2>Two</h2>
<h3 align="right">Three</h3>
<h4>Four</h4>
<h5>Five</h5>
<h6>Six</h6>

### Lists

<ol start="3" type="a" reversed>
<li value="10">ten</li>
<li>nine
<ul>
<li>nested</li>
</ul>
</li>
</ol>

<ul>
<li>end tags
<li>left out
</ul>

### A description list

<dl>
<dt>Term</dt>
<dd>Description</dd>
<dt>Other</dt>
<dd>Another</dd>
</dl>

### A table

<table border="1" cellpadding="4" cellspacing="0" width="100%">
<caption>A table</caption>
<thead>
<tr><th align="left" colspan="2">Head</th></tr>
</thead>
<tbody>
<tr><td rowspan="2" valign="top" width="40%">a</td><td align="right">b</td></tr>
<tr><td>c</td></tr>
</tbody>
<tfoot>
<tr><td colspan="2">foot</td></tr>
</tfoot>
</table>

### A quote, a figure, a rule and code

<blockquote>
<p>Quoted, with <a href="https://example.com/q?a=1&amp;b=2">a link</a>.</p>
</blockquote>

<figure>
<img src="./img/fig 1.png" alt="A figure">
<figcaption>Figure 1: a <em>caption</em></figcaption>
</figure>

<hr>

<pre><code>if (a &lt; b &amp;&amp; c &gt; d) {
  x();
}
</code></pre>

### Disclosures

<details>
<summary>Closed, with <b>bold</b></summary>
<p>Hidden in the file, shown on paper and in live preview.</p>
</details>

<details open>
<summary>Open</summary>
Shown.
</details>

### A block with what isn't allowed in it

<div>
<script>go()</script>
<b>bold</b> <iframe src="https://example.com/"></iframe> after
</div>

### An end tag on its own

</div>

### HTML in a table's cells

| <kbd>K</kbd> | a<br>b |
| --- | --- |
| <img src="cell.png" alt="cell"> | <a href="https://example.com/cell">link</a> |

## HTML around Markdown

As READMEs write it: a `details` opened in one HTML block and closed in
another, with Markdown between. The export draws one `details` around the
Markdown, as GitHub does; live preview draws each block on its own, so the
Markdown is beside it there.

<details>
<summary>More</summary>

Markdown **inside**, with a list:

- one
- two

</details>

## Quotes, lists and tables inside one another

> A quote with a list:
>
> - one
> - two
>   > a nested quote in the item
>
> | h1 | h2 |
> | -- | -- |
> | [defined] | ![img](pic.png) |

- An item with a table:

  | a | b | c |
  | - | :-: | -: |
  | 1 | 2 |
  | 1 | 2 | 3 | 4 |

- An item with code:

  ```js
  const a = 1;
  ```

      indented code in the item

10) A list numbered with `)`, from ten
11) Second

## Links that go nowhere

[javascript](javascript:alert(1)), [data](data:text/html,x), [file](file:///etc/passwd),
[relative](other.md), [fragment](#parity), [mail](mailto:a@example.com) and
<javascript:alert(2)>.

## Emphasis and code

**bold with `code` and a [link](https://example.com) inside**, ~~struck~~,
~one tilde~, `` code with ` backtick ``, and \[escaped\] brackets.

Setext heading
with two lines
===

***

Hard  
break and a line ending in a backslash\
too.
