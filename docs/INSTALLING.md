# Installing AnotherMD

1. Go to the [Releases page](https://github.com/LNegus/AnotherMD/releases). Under the newest release's **Assets**, download `AnotherMD_X.Y.Z_x64-setup.exe`, where X.Y.Z is the version. The other files there are for the app's updates and the source code; you don't need them. (Until the first release is published, the page is empty, and the app can only be built from the source: see [CONTRIBUTING.md](../CONTRIBUTING.md).)
2. [Check the download](#checking-the-download): it takes a minute, and proves the file is the release's own.
3. Run it. Windows may warn you first: see [If SmartScreen or Defender warns](#if-smartscreen-or-defender-warns). The installer shows the licence, then installs AnotherMD for you alone, with no administrator prompt, in `%LOCALAPPDATA%\AnotherMD`, and adds it to the Start menu and to Windows' installed apps. It needs Microsoft Edge WebView2, which Windows 11 includes and Windows 10 almost always has; if it's missing, the installer downloads it.
4. Open a `.md` or `.markdown` file from File Explorer with **Open with > AnotherMD**. To have Markdown files always open in it, choose AnotherMD for them in Windows' **Settings > Apps > Default apps**. The installer never changes a default you chose.

## Checking the download

GitHub shows each file's SHA-256 beside it on the release page: `sha256:` followed by 64 letters and digits. A file's SHA-256 changes completely if a single byte of the file does, so if yours matches, you have exactly the file the release holds.

1. Copy the 64 characters beside the installer, without `sha256:`.
2. Open PowerShell (or Terminal) from the Start menu, and run this, with your version in the file's name and the characters you copied between the quotes:

   ```powershell
   (Get-FileHash ~\Downloads\AnotherMD_X.Y.Z_x64-setup.exe).Hash -eq 'the 64 characters'
   ```

   `True` means the file is the release's own. `False` means it isn't: don't run it. Delete it, download it again and check again, and if it still differs, please [report it privately](../SECURITY.md).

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

Your answer is remembered, and the question doesn't come back. To change it, use the **Check when AnotherMD starts** switch in **Settings > Updates**, which is off until you say yes. **Check for updates**, beside your version there, checks once each time you press it, whatever you answered. Nothing is checked until one of these says so; [Privacy](PRIVACY.md) says exactly what a check sends.

**Installing an update.** When a check finds a new version, Settings > Updates shows it with its notes and **Install and restart**. Only that button downloads anything. AnotherMD downloads the new installer, checks its signature against the key built into the app, so that only a release of AnotherMD's own is installed, keeps every tab's unsaved text as closing the window does, and runs the installer, which installs over the app without asking anything and starts it again. Your tabs and their unsaved text come back.

## Installing a version by hand

You can always install a newer version over the one you have yourself:

1. Download the new installer, and [check it](#checking-the-download).
2. **Close AnotherMD first,** with File > Exit or the window's Close. Closing keeps every tab's unsaved text, and the next start brings it back.
3. Run the installer. If it says "AnotherMD is running! Click OK to kill it", click **Cancel**, close the app, and run the installer again: OK ends the app at once, and whatever was typed since its last pause could be lost.
4. If the same version is installed already, the installer offers **Add/Reinstall components** or **Uninstall AnotherMD**: choose **Add/Reinstall components**. If a different version is installed, it offers **Uninstall before installing** or **Do not uninstall**: choose **Do not uninstall**. If you choose to uninstall first, leave **Delete the application data** unticked.
5. Start AnotherMD. Your tabs and their unsaved text come back, and Settings > Updates shows the new version.

## Uninstalling

Uninstall AnotherMD from Windows' **Settings > Apps > Installed apps**. Your documents are never touched, and `.md` and `.markdown` go back to opening with what they opened with before.

The uninstaller's **Delete the application data** box, unticked unless you tick it, also deletes the app's own folders: your settings, the recent files, the tabs to reopen, and **the unsaved text the app kept**. Leave it unticked unless you want all of that gone.
