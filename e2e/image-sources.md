# Image sources

The editor (src/editor/) and Rust (src-tauri/) must each find the image
sources listed in e2e/image-sources.txt in this document, and no others.
e2e/appImages.spec.ts and src-tauri/src/main.rs's tests check.

![inline](plain.png "A title") ![angle](<with space.png>) ![percent](per%20cent.png)

![escapes](back\_slash\(1\).png) ![entities](amp&amp;ersand&#46;png)

![full][ref] ![collapsed][] ![shortcut] ![Case][REF]

[![in a link](in-link.png)](https://example.com/) *![in emphasis](in-em.png)*

| table |
| --- |
| ![in a cell](in-cell.png) |

- [ ] ![in a task](in-task.png)

> ![quoted](../up/quoted.png)

![outer *![inner](inner-not-linked.png)* tail](outer.png) ![absolute](/abs/olute.png)

`![code](code-not-linked.png)` [link](link-not-linked.png) ![undefined][nowhere]

[ref]: <ref target.png> "Ref"
[collapsed]: collapsed.png
[shortcut]: short\_cut.png
[ref]: second-not-linked.png
