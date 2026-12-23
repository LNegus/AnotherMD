# Known limitations

What AnotherMD gets wrong and won't be changed, written down so it isn't reported again. If you find something that isn't here, please open an issue with the steps to see it.

Three sections: what won't be fixed, where live preview draws differently from CommonMark, and the limits on what is drawn.

## Won't fix

Most need a very unusual setup.

- Two different files with the same 64-bit checksum aren't told apart, so a change from one to the other isn't noticed and Save doesn't ask. Only a deliberately constructed pair can do this.
- When a close is refused because a file can't be read, or was replaced by a colliding file, the notice can say the file was moved or deleted. The tab's text stays safe.
- With a check that never answers and a full disk at the same time, Save at the window's close asks about the same tab again. Nothing is lost.
- On macOS and Linux, if a save was cut short (by a crash or a power cut) and another program then puts a named pipe where that file was, the app waits on the pipe at its next start, until a program writes to it.
- If another program hard-links two files open in tabs, saving one changes both, as a hard link does. Save still asks first.
- Save As refuses a file you may write but not read. The text stays in its tab.
- In a table, Tab can select a pipe when the next cell starts with a bare combining mark straight after it. Ctrl+Z restores the row.
- In a regular expression search, `\W` matches a line break too, as in VS Code, so Replace All with `\W+$` can join lines; `[^\w]` stays within a line. Ctrl+Z brings the lines back.
- On Windows and Linux, with a keyboard layout whose digit row types other characters without Shift, such as French AZERTY, Ctrl+Alt+1 to Ctrl+Alt+6 and Ctrl+Alt+0 do nothing. They act only when the key types its digit, which keeps AltGr (Ctrl+Alt on Windows) typing characters. The toolbar's Heading menu works on any layout.

## Known rendering differences

Live preview follows CommonMark 0.31.2, GitHub's tables and GitHub's HTML allowlist. On the unusual inputs below it draws differently. The text is always kept exactly as typed, and the line under the cursor shows it. The two HTML lines hold for an export too.

- An `*` or `_` can be hidden when its partner is more than 4,096 characters away in the same paragraph, inside a link destination or after an undefined label.
- A backtick can be hidden, or the rest of a line shown as typed, when a link label holds backticks or follows another `]`.
- Text around an autolink with a `<` inside it can be hidden.
- After a defined label of exactly 999 characters, a link's `(…)` can be hidden.
- In HTML, zero-padded sizes such as `width="0000000000001"` are read as very large.
- Past 100 nested HTML elements, an end tag in a later block can close a drawn element instead of showing as source.

## Limits

Live preview stops drawing a block that would take too long to read or draw, and shows it as plain text: exactly as typed, with nothing hidden, drawn or coloured. The text itself is never changed, the line under the cursor shows its markdown as always, and the block is drawn again as soon as an edit brings it back under the limit. Typing goes on as usual meanwhile.

- Quotes and lists nest at most 100 levels, a list counting two (the list and its item). Past that, the rest of the line shows as typed.
- Emphasis, links and other inline markdown nest at most 100 levels. Past that, the rest shows as typed.
- A paragraph, heading or table cell longer than 10,000 characters, or with more than 1,000 marks, shows as plain text. A mark is any of `*` `_` `~` `^` `` ` `` `[` `]` `<` `&` `\`.
- A line with more than 2,000 pieces to draw (hidden marks, links, styled text) shows as plain text. Tables aren't counted.
- Far below what has been read of a large document, as just after a jump to its end, and inside a list, quote or code block longer than about 50,000 characters, Enter and Backspace wait at most a tenth of a second for the rest to be read. Past that they act as in plain text: Enter starts a new line without continuing a list or quote, and Backspace deletes one character. A moment later they act as usual again.
- There, the formatting keys and the formatting toolbar's buttons wait the same tenth of a second at most. Past that a press does nothing, and the toolbar shows only what has been read: no list, heading or quote at the caret, and nothing pressed that a press didn't just put on. The toolbar catches up by itself once the rest is read, and a press a moment later acts as usual.
- There, a right-click or the menu key on a table's markdown can say "The table isn't read yet: try again in a moment" in place of the table menu.

### Export

HTML…, PDF… and Print… never leave anything out without saying so. The status line counts the images left out and the blocks kept as text, and its tooltip names each image, with why, and the line each block kept as text starts on.

- Quotes and lists nest at most 100 levels in an export. A quote is one level, and so is a list item with its list. Where a 101st level would start, the rest of that quote or list item is kept as text, exactly as typed, marks included.
- An HTML export holds at most 200 MB with its images inside it. Images go inside the file in the order they appear, until the next one would take the file past 200 MB. From that one on, every image stays a link to its file. The text is never cut.
- An image over 20 MB stays a link to its file in an HTML export.
- PDF… and Print… wait up to 15 seconds for the images to load. An image that fails to load, or is still loading after 15 seconds, is printed as its alternative text. So is an image that isn't a local file or an https: address, as in live preview.
- A table cell can be as long as you like: a cell of 150,000 words exports.
- Math between dollars, such as `$x^2$`, exports as typed, with no Markdown read inside it. But a link, a code span or a URL wins over math, so a formula whose text reads as one of them exports as that, not as math. `$f[i](x)$` exports as `$f`, a link "i" to `x`, then `$`, because `[i](x)` is a link; `` $a `b` c$ `` holds a code span the same way, and `$x@y.z$` an email address. The file's text is never changed. To keep it math, write it as a `$$` block on its own lines, or, for brackets straight followed by parentheses, put a space between them: `$f[i] (x)$`.
