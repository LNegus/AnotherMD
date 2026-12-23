---
title: Feature document
subtitle: Every feature the editor draws, in one document
author: AnotherMD test fixtures
date: 2026-01-01
tags:
  - fixture
  - screenshots
---

# Feature document

This document exercises every feature the editor draws — headings, nested
lists, tables, images, code blocks, math and mermaid diagrams — plus the
inline formatting a Typora-style editor has to get right. Each section is
small enough to judge by eye in a full-page screenshot.

## 1. Headings

The six ATX levels, so heading scale and spacing are visible at once.

# Heading level 1

## Heading level 2

### Heading level 3

#### Heading level 4

##### Heading level 5

###### Heading level 6

A setext heading
================

Another setext heading
----------------------

## 2. Inline formatting

*Emphasis*, **strong emphasis**, ***both at once***, `inline code`,
~~strikethrough~~, <u>underline</u>, H<sub>2</sub>O with a subscript and
4<sup>3</sup> with a superscript.

A [link to example.com](https://example.com "With a title"), an autolink
<https://example.com>, and a reference link to [the same place][example].

An escaped asterisk \*not emphasis\* and a literal backtick `` ` ``.

Emoji: 🚀 🎉 👩‍💻 — and non-ASCII text: 日本語, Καλημέρα, Здравствуй, café.

[example]: https://example.com

## 3. Lists

### Nested unordered

- Top level item
  - Second level
    - Third level
      - Fourth level
  - Back to second level
- Another top level item

### Nested ordered

1. First
   1. First nested
   2. Second nested
      1. Third level
2. Second
3. Third

### Mixed, with a task list

1. An ordered parent
   - An unordered child
   - Another unordered child
2. A second ordered parent
   - [x] A completed task
   - [ ] An incomplete task
   - [ ] Another incomplete task

### A loose list

- A loose item, with a blank line between items.

- A second loose item.

  A second paragraph inside the item, to show item-level spacing.

## 4. Tables

Column alignment, inline markup inside cells, and an escaped pipe.

| Left aligned | Centred | Right aligned |
| :----------- | :-----: | ------------: |
| Open time    |  5 MB   |       1.00 s |
| Typing p95   | 200 keys |       16 ms |
| **Bold**     | *italic* |   `code` |
| A \| pipe    |   —     |       0 |

A wider table, to show horizontal behaviour:

| Day | Distance | Camp | Notes |
| --- | -------- | ---- | ----- |
| Friday | 14 km | Lake hut | Leave early to beat the afternoon wind |
| Saturday | 19 km | Ridge saddle | The longest day, with the steepest climb |
| Sunday | 11 km | Car park | Downhill all the way out |

## 5. Images

A local image, loaded by relative path. Under Tauri this has to go through the
asset protocol, so this is the line to check in the screenshot. The image is
120×80 with a dark border, a magenta top-left corner and diagonal stripes: a
broken-image glyph means it did not load, and the magenta corner shows the
orientation.

![A 120×80 test pattern](assets/feature-image.png)

The same image again, by reference, with a title:

![The same test pattern][pattern]

[pattern]: assets/feature-image.png "Reference-style local image"

## 6. Code blocks

A fenced block with a language, so syntax highlighting is visible:

```typescript
interface EditorHost {
    load(markdown: string): void;
    serialize(): string;
    onChange(listener: (markdown: string) => void): () => void;
}

export function createHost(element: HTMLElement): EditorHost {
    const instance = new Editor(element, { math: true, footnote: true });
    instance.init();
    return instance as unknown as EditorHost;
}
```

A second language, to show the highlighter switching:

```rust
#[tauri::command]
fn read_document(path: PathBuf) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|error| error.to_string())
}
```

A fenced block with no language tag:

```
No language tag, so no highlighting.
  Indentation is preserved.
```

An indented code block:

    fn main() {
        println!("four-space indented");
    }

## 7. Math

Inline math in a sentence: the Pythagorean theorem is $a^2 + b^2 = c^2$, and
Euler's identity is $e^{i\pi} + 1 = 0$.

A display math block:

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

A multi-line aligned block:

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \cdot \mathbf{B} &= 0 \\
\nabla \times \mathbf{E} &= -\frac{\partial \mathbf{B}}{\partial t}
\end{aligned}
$$

## 8. Mermaid diagrams

A flowchart:

```mermaid
flowchart LR
  A[Open .md file] --> B{Parse markdown}
  B -->|ok| C[Render blocks]
  B -->|error| D[Show message]
  C --> E[Editable document]
```

A sequence diagram, to exercise a second mermaid renderer:

```mermaid
sequenceDiagram
  participant U as User
  participant W as WebView
  participant R as Rust
  U->>W: Ctrl+S
  W->>R: save(path, markdown)
  R-->>W: ok
  W-->>U: Clear the modified marker
```

## 9. Block quotes

> A single-line block quote.

> A multi-line block quote that continues
> across several source lines, with *emphasis*
> and `inline code` inside it.
>
> > And a nested block quote inside the first.

## 10. Footnotes

A sentence carrying a footnote reference.[^long] A second one, with code in
its note.[^code]

[^long]: A footnote whose text runs past the end of its first source line,
    so the line after it keeps its indentation.

[^code]: A short footnote with `inline code` in it.

## 11. Raw HTML

<div align="center">
  <strong>A centred HTML block.</strong>
</div>

<details>
<summary>A collapsible section</summary>

Markdown inside an HTML block, with a list:

- one
- two

</details>

## 12. Thematic breaks

Above the break.

---

Between two breaks.

***

Below the break.
