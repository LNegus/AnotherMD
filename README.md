# AnotherMD

A Markdown editor that formats as you type. Headings, bold and italic, links, lists, tables, code and images are drawn in place, and a line's Markdown shows only while the cursor is on it, so you write in plain Markdown and read the result as you go. Every document opens in a tab, unsaved text survives closing the app, and a document exports to HTML or PDF.

AnotherMD is for 64-bit Windows 10 and 11. It's free software, under the GNU General Public License ([Licence](#licence)).

- [Installing](#installing)
- [If SmartScreen or Defender warns](#if-smartscreen-or-defender-warns)
- [Updates](#updates), and [uninstalling](#uninstalling)
- [Privacy](#privacy): what the app sends, and when
- [What it does](#what-it-does)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Known limitations](docs/KNOWN-LIMITATIONS.md)
- [Contributing](CONTRIBUTING.md), and [reporting a security problem](SECURITY.md)

## Installing

1. Go to the [Releases page](https://github.com/LNegus/AnotherMD/releases). Under the newest release's **Assets**, download `AnotherMD_X.Y.Z_x64-setup.exe`, where X.Y.Z is the version. The other files there are for the app's updates and the source code; you don't need them. (Until the first release is published, the page is empty, and the app can only be built from the source: see [CONTRIBUTING.md](CONTRIBUTING.md).)
2. [Check the download](#checking-the-download): it takes a minute, and proves the file is the release's own.
3. Run it. Windows may warn you first: see [If SmartScreen or Defender warns](#if-smartscreen-or-defender-warns). The installer shows the licence, then installs AnotherMD for you alone, with no administrator prompt, in `%LOCALAPPDATA%\AnotherMD`, and adds it to the Start menu and to Windows' installed apps. It needs Microsoft Edge WebView2, which Windows 11 includes and Windows 10 almost always has; if it's missing, the installer downloads it.
4. Open a `.md` or `.markdown` file from File Explorer with **Open with > AnotherMD**. To have Markdown files always open in it, choose AnotherMD for them in Windows' **Settings > Apps > Default apps**. The installer never changes a default you chose.

### Checking the download

GitHub shows each file's SHA-256 beside it on the release page: `sha256:` followed by 64 letters and digits. A file's SHA-256 changes completely if a single byte of the file does, so if yours matches, you have exactly the file the release holds.

1. Copy the 64 characters beside the installer, without `sha256:`.
2. Open PowerShell (or Terminal) from the Start menu, and run this, with your version in the file's name and the characters you copied between the quotes:

   ```powershell
   (Get-FileHash ~\Downloads\AnotherMD_X.Y.Z_x64-setup.exe).Hash -eq 'the 64 characters'
   ```

   `True` means the file is the release's own. `False` means it isn't: don't run it. Delete it, download it again and check again, and if it still differs, please [report it privately](SECURITY.md).

`Get-FileHash` uses SHA-256 unless told otherwise. Run it without the `.Hash -eq …` part to see the hash and compare it yourself; capitals don't matter.

## If SmartScreen or Defender warns

**Why it happens.** The installer isn't code-signed yet, and it comes from a new publisher that few people have downloaded from. Windows judges a program partly by who signed it and by how many people have run it safely before, so a new, unsigned installer gets warnings that a well-known, signed one doesn't. A warning like this doesn't mean anything harmful was found in the file. [Checking the download](#checking-the-download) is how you know it's the file the release holds.

**SmartScreen** says "Windows protected your PC" when you start the installer. If the download's SHA-256 matches, choose **More info**, check that the app named is `AnotherMD_X.Y.Z_x64-setup.exe`, and choose **Run anyway**. If it doesn't match, or you haven't checked, choose **Don't run**. Where Windows 11's Smart App Control is on, it may block the installer with no way to run it, because the installer isn't signed; AnotherMD can't be installed on that PC for now.

**Microsoft Defender** may block the download or remove the installer, naming a threat such as `Trojan:Win32/Wacatac.B!ml`. A name ending in `!ml` is a guess by Defender's machine-learning models, not a match with known malware, and it's the kind of detection a new unsigned program can get. Before a release is published, its installer is sent to Microsoft for analysis, so this should be rare, but Defender's models change. **Never turn Defender off to install AnotherMD,** and don't restore the file from quarantine. Instead:

1. Report the detection to Microsoft as a mistake (below).
2. Wait for Microsoft's answer. When it agrees, it updates Defender's definitions.
3. Update Defender (Windows Security > Virus & threat protection > Protection updates > **Check for updates**), then download the installer again and check its SHA-256.

### Reporting a false detection to Microsoft

Use Microsoft's [Submit a file for malware analysis](https://www.microsoft.com/wdsi/filesubmission) page:

1. Choose **Home customer**. Signing in with a Microsoft account is optional, but it lets you follow the submission.
2. Choose the product that warned you: Microsoft Defender Antivirus, or Microsoft Defender SmartScreen.
3. Attach the installer: Microsoft needs the file itself. If Defender has already removed it, there's nothing to attach; open an issue here instead, naming the version and the detection, so that it can be reported from here.
4. Say that you believe the file is **incorrectly detected as malware**, and give the detection's name. Windows Security > Virus & threat protection > **Protection history** shows it, and Protection updates shows the definitions' version.
5. Under additional information, say where you downloaded it (the release page's address) and its SHA-256.

Microsoft emails its answer, if you gave an address, and the submission page shows it.

## Updates

**AnotherMD asks before it ever checks.** The first time it starts, once your tabs are back, it asks:

> **Check for updates automatically?**
> AnotherMD can check GitHub for a new version once a week, when it starts. Nothing installs without your OK.

- **Check automatically:** AnotherMD checks at most once a week, when the app starts. When there's a new version, the Settings button is marked and the status bar says so, once.
- **Don't check:** the app never checks by itself.
- **Escape**, or closing the window, answers nothing: nothing is checked, and the app asks again the next time it starts.

Your answer is remembered, and the question doesn't come back. To change it, use the **Check when AnotherMD starts** switch in **Settings > Updates**, which is off until you say yes. **Check for updates**, beside your version there, checks once each time you press it, whatever you answered. Nothing is checked until one of these says so; [Privacy](#privacy) says exactly what a check sends.

**Installing an update.** When a check finds a new version, Settings > Updates shows it with its notes and **Install and restart**. Only that button downloads anything. AnotherMD downloads the new installer, checks its signature against the key built into the app, so that only a release of AnotherMD's own is installed, keeps every tab's unsaved text as closing the window does, and runs the installer, which installs over the app without asking anything and starts it again. Your tabs and their unsaved text come back.

**Installing a version by hand.** You can always install a newer version over the one you have yourself:

1. Download the new installer, and [check it](#checking-the-download).
2. **Close AnotherMD first,** with File > Exit or the window's Close. Closing keeps every tab's unsaved text, and the next start brings it back.
3. Run the installer. If it says "AnotherMD is running! Click OK to kill it", click **Cancel**, close the app, and run the installer again: OK ends the app at once, and whatever was typed since its last pause could be lost.
4. If it asks what to do with the version already installed, choose **Do not uninstall**. If you choose to uninstall first, leave **Delete the application data** unticked.
5. Start AnotherMD. Your tabs and their unsaved text come back, and Settings > Updates shows the new version.

## Uninstalling

Uninstall AnotherMD from Windows' **Settings > Apps > Installed apps**. Your documents are never touched, and `.md` and `.markdown` go back to opening with what they opened with before.

The uninstaller's **Delete the application data** box, unticked unless you tick it, also deletes the app's own folders: your settings, the recent files, the tabs to reopen, and **the unsaved text the app kept**. Leave it unticked unless you want all of that gone.

## What it does

**Live preview.** As you type, headings, emphasis, strikethrough, inline code and links hide their Markdown except on the lines being edited (a reference link only if the document defines its label). A bullet list's marker is drawn as a bullet, and a task's `[ ]` or `[x]` as a checkbox that ticks the task when clicked; a quote's `>` marks are drawn as a rule, and numbered lists keep their numbers. A fenced code block is highlighted in its fence's language, on a background, and away from the cursor its fence lines shrink to a thin strip. A table is drawn as a table, and shows its Markdown while the cursor is in it. A character reference such as `&nbsp;`, `&copy;` or `&#169;` is drawn as its character, except on the line being edited and in code. The text itself is always kept exactly as you typed it.

**Images** are drawn in place, scaled down to fit the text's width, and after their Markdown on the line being edited: local images, relative to the open file or by a full path, and `https:` images. Anything else, or an image that fails to load, is drawn broken, with its alternative text. A local image shows if the file, as you opened or last saved it, links to it, or if it's an image file in the document's folder or one of its subfolders, not hidden (no folder or file name starting with `.`) and not reached through a link. So an image you've just typed shows at once if it's in that folder, and otherwise after the next save.

**The window.** From the top: the title row, with the app's icon, the **File**, **Edit** and **View** menus and the file's name, which is also the window's title bar, with Windows' own Minimise, Maximise and Close and its snap layouts. Then the tab strip, with each tab's file icon, name and close button, **New tab** (+), and **Export** and **Settings** at its end; the formatting toolbar; the text, in a centred column; and the status bar. With no tab open, the window offers New tab, Open… and the five newest recent files, each with its folder; a click or Enter opens one.

- **Documents, each in a tab.** **New tab**, **Open…**, **Open recent**, **Save** and **Save as…**, on Markdown files. Each tab has its own text, undo history, cursor and scroll position. Opening a file that's open already switches to its tab, and a file opened from File Explorer while the app runs opens as a tab in the window there is. Closing a tab asks first if it has unsaved changes, and **Reopen closed tab** brings back the last file closed. Tabs drag to reorder, and the keys below move between them and move them.
- **Unsaved text is kept.** Each tab's unsaved text is kept in a copy in the app's own folder after a pause in typing, and all of it as the window closes, which asks nothing unless a tab's text couldn't be kept. The next start brings back the tabs, with their kept text, still unsaved. A copy goes only once its text is settled: saved, dropped with Don't Save, or found byte for byte in its file.
- **Saving safely.** Save first checks that the file still holds what was opened or last saved, and asks before writing over a change another program made. The file stays the same file, with its permissions and links; and if the app or the PC stops in the middle of a save, the next start offers the file's old text back.
- **Changes from outside.** The app checks each open file about every 2 seconds, and when the window gains focus. A tab with no unsaved changes reloads by itself, as one undo step, and the status bar says so. A tab with unsaved changes gets a marker and a notice above the text: **Reload**, which asks first, or **Keep this text**. A tab whose file was moved or deleted counts as unsaved, and its text is kept at once.
- **Revert to saved,** in File, for a tab with a file and unsaved changes, replaces the tab's text with the file as it is on disk now, as one undo step, and asks nothing, since Undo brings the unsaved text back.
- **Find and replace.** Find opens a find panel in the active tab, looking for the selection if it's on one line, or else for what was last looked for; Replace opens it at its replace field. It searches the whole document, with **Match case**, **Whole word** and **Regex** (a regular expression), goes round the document's ends, and counts the matches: "3 of 12", "No results", or "1,000+" past 1,000, though Next, Previous and Replace All still act on every match. Plain text finds its letters exactly, accents included: `cafe` doesn't find `café`. **Replace** and **Replace All** are one undo step each. Escape closes the panel and puts you back in the text.
- **The formatting toolbar,** under the tab strip: a **Heading** menu (Normal text, Heading 1 to 6), **Bold**, **Italic**, **Strikethrough**, **Code**, **Link**, **Bullet list**, **Numbered list**, **Task list** and **Quote**, each with its name and key in its tooltip. A button shows as pressed where the selection has its format, and the Heading menu names the cursor line's level in its tooltip and to a screen reader. A press puts the Markdown around the selection, or takes it off if it's there already. With nothing selected, an inline format acts on the word at the cursor, or outside a word puts in an empty pair with the cursor between. Code is inline code within a line, and a fenced code block around a selection over several lines. Each press is one undo step and changes only the marks it names. The keys work with the toolbar hidden.
- **Tables.** A right-click on a table inserts or deletes a row or column and sets a column's alignment. In a table's Markdown, Tab and Shift+Tab go from cell to cell, Tab in the last cell adds a row, Enter at a row's end adds a row, and Enter on an empty last row leaves the table.
- **HTML and links.** A safe subset of a document's HTML is drawn, in live preview and the exports, and a `<details>` is always open in live preview, a PDF and a print. The rest shows as typed, and no script in a document ever runs. Ctrl+click opens a web or email link in your browser or mail app.
- **Export.** The **Export** menu has **HTML…**, **PDF…** and **Print…**, for the active tab's text as it is, unsaved changes included. **HTML…** writes one self-contained file that looks like live preview, with the document's local images inside it. **PDF…** writes a PDF of the same page, and **Print…** opens Windows' print dialog. A YAML block at the top of the document is left out, and its `title:` titles the page. Math between dollars is kept exactly as typed, not typeset. An export changes nothing about the tab, is never written over a file a tab has open, and never leaves anything out without saying so in the status bar.
- **Settings,** from the tab strip's **Settings** button, File > Settings or Ctrl+,, opens on the category last shown, and Escape or its ✕ closes it. **Appearance:** the **Theme** (System, Light or Dark; System follows Windows), the **Formatting toolbar** and the **Status bar**, each Off or On. **Editor:** the **Text size** (16 px by default), the **Line width** (Narrow, Medium, Wide or Full width; Medium by default) and **Spell check**. **PDF export:** the **Page size** (A4 or Letter) and the **Margins** (Normal or Narrow). **Updates:** the version, **Check for updates**, and whether to check automatically ([Updates](#updates)). Each applies at once and is remembered.
- **The line width.** The text sits in a centred column, which grows with the text size, so it holds the same text when you make the text larger. Images shrink to fit it, a wide table scrolls sideways inside it, and the scroll bar stays at the window's edge. The exports keep their own page width.
- **The status bar,** along the bottom: on the left, the status messages and when the tab was last saved (`Saved just now`, which a screen reader hears once, then `Saved 2 min ago`, and `Saved at 14:05` after an hour), with the size written in its tooltip; on the right, `Ln 12, Col 5`, `6,789 characters` and `1,234 words`, with the selection's counts beside the document's when text is selected (`12 of 1,234 words`). Characters include Markdown's marks and spaces but not line breaks, and a word is a run of characters between spaces with a letter or digit in it, so `#` or `**` alone isn't one, while each Chinese or Japanese character is. When the status bar is hidden, each new message still shows by itself for 6 seconds, and a failure stays until the next message.
- **The menus.** File has New tab, Open…, Open recent (Reopen closed tab, the recent files and Clear recent files), Save, Save as…, Revert to saved, Export (HTML… and PDF…), Print…, Settings, Close tab and Exit. Edit has Undo, Redo, Cut, Copy, Paste, Select all, Find and Replace. View has the formatting toolbar and the status bar, the text size, the line width and the theme. An item that can't run is faded. Exit closes the window as its Close does, keeping every tab. In a narrow window the menus fold into one button.
- **The title bar** works as every Windows app's does: drag the window by it, double-click to maximise, snap, Win+arrow keys, Alt+Space or a right-click for the system menu, and resize from every edge; on Windows 11, rest the pointer on Maximise for snap layouts. Every way of closing the window keeps every tab.
- **The look.** One design for the window and the text, in light and dark, with Windows' own UI font and the accent colour marking only what has the focus, is chosen or is applied. Markdown's own marks are muted, and the blank lines between blocks are drawn as gaps, wider above a heading than below it, while the cursor isn't on them. The exports have the same look, and the PDF stays light.
- **Limits.** Rather than hang or crash on extreme input, live preview shows a block too deep, too long or too slow to draw as plain text, exactly as typed, and draws it again once an edit brings it back under the limit. An export keeps what is past its limits as text, or an image as a link to its file, and says what it left out. [docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md) lists the limits, where live preview draws differently from CommonMark, and what won't be fixed.
- **Your privacy.** AnotherMD has no account and no usage tracking. It checks for updates only once you've said it may, and otherwise reaches the network only to load the `https:` images your documents link to. [Privacy](#privacy) lists every request.

## Privacy

AnotherMD has no account, no usage tracking, no crash reports and no ads. It collects nothing about you: your documents, your settings and the text it keeps for you stay on your PC, in your files and in the app's own folders. These are all the requests it makes over the network, and when.

1. **Checking for updates.** Only once you've chosen **Check automatically** (at most once a week, when the app starts), or when you press **Check for updates** in Settings > Updates. The app asks for one fixed file, `https://github.com/LNegus/AnotherMD/releases/latest/download/latest.json`, which GitHub serves from the servers it keeps release files on. Like any connection, the request carries your internet address. Besides that it says only that it's Tauri's updater, and which version of it (`User-Agent: tauri-plugin-updater/2.14.1` now), and that it wants JSON back: no cookie, no query, and nothing about you, your PC, your files or even AnotherMD's version. The reply names the newest release, and the app compares it with its own version itself.
2. **Downloading an update.** Only when you press **Install and restart**: the installer the reply named, from the same release on GitHub, asked for in the same way.
3. **Images on the web in your documents.** A document can show an image from the web, by an `https:` address in its Markdown or in an `<img>`. AnotherMD loads it from that address to draw it, while the document is open in a tab. That is the same request a web browser makes for an image on a web page, so the image's server sees your internet address, and could tell when the document was open. **PDF…** and **Print…** load such images too, to draw the page. An HTML export keeps each such image's address, so it's loaded by whoever opens the file, in their browser. There's no setting to stop this: a document whose images are all files on your PC makes no request. Addresses that aren't `https:` never load.
4. **Nothing else.** The app sends no other request. Its window allows nothing else: no scripts, styles or fonts from the web, and no connection of its own. A link you Ctrl+click opens in your browser or email app, and that app makes the request, not AnotherMD.

Microsoft's privacy statement, not this one, covers Microsoft's own software: Microsoft Edge WebView2, which draws the app's window and which Microsoft keeps up to date itself, and its installer, which AnotherMD's installer downloads from Microsoft only if Windows doesn't have WebView2.

If you have a question about any of this, please open an issue on this repository.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| New tab, Open…, Save, Save as… | Ctrl+N, Ctrl+O, Ctrl+S, Ctrl+Shift+S |
| Close the active tab | Ctrl+W |
| Next and previous tab | Ctrl+Tab and Ctrl+Shift+Tab, or Ctrl+PageDown and Ctrl+PageUp |
| Move the active tab right and left | Ctrl+Shift+PageDown and Ctrl+Shift+PageUp |
| Go to tab 1 to 8, or the last tab | Ctrl+1 to Ctrl+8, and Ctrl+9 |
| Reopen the last closed tab | Ctrl+Shift+T |
| Undo, redo | Ctrl+Z; Ctrl+Y and Ctrl+Shift+Z |
| Find, replace | Ctrl+F; Ctrl+H |
| Next and previous match | F3 and Shift+F3, or Ctrl+G and Ctrl+Shift+G; in the find field, Enter and Shift+Enter |
| Open the Export menu (HTML…, PDF…, Print…) | Ctrl+Shift+E |
| Print… | Ctrl+P |
| Open Settings | Ctrl+, |
| Text larger, smaller, back to its default | Ctrl+= (also Ctrl++), Ctrl+−, Ctrl+0 |
| Open a link in the browser | Ctrl+click |
| In a table: next and previous cell; a new row | Tab and Shift+Tab; Enter at a row's end |
| Bold, italic, link, strikethrough | Ctrl+B, Ctrl+I, Ctrl+K, Ctrl+Shift+X |
| Heading 1 to 6, normal text | Ctrl+Alt+1 to Ctrl+Alt+6, Ctrl+Alt+0 |
| Numbered, bullet and task list | Ctrl+Shift+7, Ctrl+Shift+8, Ctrl+Shift+9 |
| The menus | Alt or F10; Alt+F, Alt+E and Alt+V open File, Edit and View |

- **The menus from the keys:** the arrows and the items' letters move, Enter runs an item, and Escape goes back to the text as it was. AltGr, and Ctrl+Alt with a digit, never open a menu.
- **The formatting keys** work with the toolbar hidden. Code, Quote, Revert to saved and PDF… have no key. On a keyboard layout where Ctrl+Alt with a digit types a character (AltGr), the character is typed and no heading changes: use the toolbar's Heading menu.
- **The list keys** go by the digit key, whatever the layout puts on it with Shift.
- **The text-size keys** change only the editor's text, never the rest of the window or an export.
- **The table keys** act only with the cursor in a table's Markdown.

## Licence

Copyright (C) 2026 LNegus

AnotherMD is free software, licensed under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). The full text is in [LICENSE](LICENSE).

It comes with no warranty, to the extent the law permits.

**The dependencies' notices.** The app is built from other people's Rust crates and npm packages, under licences that GPLv3 allows but that mostly ask for their own notice to travel with copies of the code. [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) lists every one, with the licence it declares, where its source is, and the licence and notice files it comes with. The installer puts it, and `LICENSE`, in the app's folder. [CONTRIBUTING.md](CONTRIBUTING.md#the-dependencies-notices) says how the file is made and checked.
