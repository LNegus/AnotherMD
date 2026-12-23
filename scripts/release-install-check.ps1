# Tries the Windows installer on the Release workflow's runner, before
# anything is published (.github/workflows/release.yml):
#
#   pwsh -File scripts/release-install-check.ps1 -Installer <setup.exe> -Info <info.json>
#
# <info.json> is `node scripts/release.ts info --out`: the app's name,
# identifier, publisher, description, version, .exe name, file associations
# and the files installed beside it, all read from the config, so nothing
# here names the app. What it checks, in order:
#
#   1. A file planted in each of the app's data folders, which hold the kept
#      unsaved text, the session and the recent files.
#   2. Round 1, a fresh install (/S), as a person's install with no pages: it
#      ends by itself (so no licence page or question waited), exits 0, asks
#      for no administrator right, and puts the app under %LOCALAPPDATA% with
#      its version, Windows' installed-apps entry, a Start menu entry and the
#      files beside the app. The setup program, the installed app and its
#      uninstaller each have the app's 16, 24 and 32 px icons among their own
#      icon pictures, byte for byte the repository's PNG files. The app
#      started with a .md file is still running 10 seconds later. Then a
#      silent uninstall.
#   3. Round 2, an install, then the installer run again as the updater runs
#      it (tauri-plugin-updater 2.14.1: /P /UPDATE, here without /R and /ARGS,
#      which restart the app), then an uninstall.
#   4. Round 3, an install, then a reinstall over the top (/S), then one as
#      a passive install (/P), which for the same version runs the installed
#      uninstaller first, as "Uninstall before installing" does in an
#      upgrade by hand; then an uninstall.
#   5. Round 4, with another app's class already on .md: an install, an
#      update, an uninstall, and .md names the other app's class again.
#   6. Round 5, with another app taking .md after the install: an update
#      leaves it the other app's, and so does the uninstall.
#
# After every install, the file class, each extension's OpenWithProgids entry
# and the registration with Windows' Default apps (RegisteredApplications and
# Capabilities) are there for this user, Windows' Open with lists the app
# with its icon, and each extension keeps the class it named before the app
# first took it. After every uninstall, they're gone, each extension names
# what it named before the round, and the registry is as it was then, but for
# what the template keeps of the install (its record of the install folder
# and of the installer's language). Nothing ever writes a choice
# made in Windows (FileExts\.ext\UserChoice). Every step snapshots the
# registry before and after and prints the difference. The planted files are
# still there after every update and uninstall.
#
# Every check is recorded, and the script exits 1 at the end if any failed,
# so one run shows them all. The results go to the job's summary too.

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string] $Installer,
    [Parameter(Mandatory = $true)] [string] $Info,
    [string] $Summary = $env:GITHUB_STEP_SUMMARY
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$app = Get-Content -Raw -LiteralPath $Info | ConvertFrom-Json
$Installer = (Resolve-Path -LiteralPath $Installer).Path

$script:results = [System.Collections.Generic.List[object]]::new()
$script:notes = [System.Collections.Generic.List[string]]::new()
$script:diffs = [System.Collections.Generic.List[object]]::new()

function Check {
    param([string] $What, [bool] $Ok, [string] $Detail = '')
    $script:results.Add([pscustomobject]@{ What = $What; Ok = $Ok; Detail = $Detail })
    $line = if ($Ok) { "ok   $What" } else { "FAIL $What" }
    if ($Detail) { $line += " ($Detail)" }
    Write-Host $line
}

function Note {
    param([string] $What)
    $script:notes.Add($What)
    Write-Host "note $What"
}

function Finish {
    $failed = @($script:results | Where-Object { -not $_.Ok })
    if ($Summary) {
        $lines = @('### Trying the installer on the runner', '')
        foreach ($result in $script:results) {
            $mark = if ($result.Ok) { 'ok' } else { '**FAIL**' }
            $detail = if ($result.Detail) { " ($($result.Detail))" } else { '' }
            $lines += "- $mark $($result.What)$detail"
        }
        if ($script:notes.Count -gt 0) {
            $lines += @('', 'Seen on the way:', '')
            foreach ($note in $script:notes) { $lines += "- $note" }
        }
        if ($script:diffs.Count -gt 0) {
            $lines += @('', 'The registry, before and after each step:', '')
            foreach ($diff in $script:diffs) {
                $lines += @('<details>', "<summary>$([System.Net.WebUtility]::HtmlEncode($diff.What)): $($diff.Lines.Count) changes</summary>", '', '```text')
                $lines += $diff.Lines
                $lines += @('```', '</details>', '')
            }
        }
        $lines += @('', "$($script:results.Count - $failed.Count) of $($script:results.Count) checks passed.", '')
        Add-Content -LiteralPath $Summary -Value ($lines -join "`n")
    }
    if ($failed.Count -gt 0) {
        Write-Host "$($failed.Count) of $($script:results.Count) checks failed."
        exit 1
    }
    Write-Host "All $($script:results.Count) checks passed."
    exit 0
}

# A registry value, or $null if the key or the value isn't there. '' names
# the key's default value.
function Get-RegValue {
    param([string] $Path, [string] $Name)
    $key = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if ($null -eq $key) { return $null }
    return $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
}

# Whether a registry key has a value of that name, whatever its type.
function Test-RegValue {
    param([string] $Path, [string] $Name)
    $key = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    return ($null -ne $key) -and (@($key.GetValueNames()) -contains $Name)
}

# Runs an installer or uninstaller and waits at most $Seconds for it to end.
# One that is still running then is waiting for someone: a page or a
# question. With -Watch, says whether that program was seen running
# meanwhile.
function Invoke-Setup {
    param([string] $File, [string[]] $Arguments, [int] $Seconds, [string] $Watch = '')
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    $null = $process.Handle  # keeps the exit code readable after it ends
    $deadline = (Get-Date).AddSeconds($Seconds)
    $seen = $false
    $query = "ExecutablePath = '$($Watch.Replace('\', '\\').Replace("'", "\'"))'"
    while (-not $process.WaitForExit(200)) {
        if ($Watch -and -not $seen) { $seen = @(Get-CimInstance Win32_Process -Filter $query).Count -gt 0 }
        if ((Get-Date) -gt $deadline) {
            Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
            return [pscustomobject]@{ Ended = $false; ExitCode = $null; Seen = $seen }
        }
    }
    return [pscustomobject]@{ Ended = $true; ExitCode = $process.ExitCode; Seen = $seen }
}

# What the shell and the registry say, with Windows' own functions:
#   - Snapshot: every key and value under some keys, read as they are
#     (REG_EXPAND_SZ unexpanded), with Diff to compare two;
#   - OpensWith: the program Windows opens a file type with for this user,
#     as Explorer finds it (a choice the user made in Windows comes first);
#   - Handlers: the programs Open with lists for a file type
#     (SHAssocEnumHandlers), each with its name and icon. Only read:
#     IAssocHandler's MakeDefault, which would set a default, is never
#     called;
#   - AssocChanged: tells Windows that associations changed, as an
#     installer does (SHChangeNotify with SHCNE_ASSOCCHANGED).
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace ReleaseCheck {
    public class Change {
        public string Mark { get; set; }
        public string Path { get; set; }
        public string Before { get; set; }
        public string After { get; set; }
        public override string ToString() {
            if (Mark == "+") return "+ " + Path + " = " + After;
            if (Mark == "-") return "- " + Path + " = " + Before;
            return "~ " + Path + " = " + Before + " -> " + After;
        }
    }

    public static class Reg {
        // "HKCU\path" for a key, "HKCU\path :: name" for one of its values,
        // with "(default)" for the key's default value.
        public static SortedDictionary<string, string> Snapshot(string[] roots, string[] skip) {
            var found = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var root in roots) {
                int slash = root.IndexOf('\\');
                string hive = root.Substring(0, slash);
                RegistryHive which;
                if (hive == "HKCU") which = RegistryHive.CurrentUser;
                else if (hive == "HKLM") which = RegistryHive.LocalMachine;
                else throw new ArgumentException("No hive " + hive);
                using (var baseKey = RegistryKey.OpenBaseKey(which, RegistryView.Registry64))
                using (var key = baseKey.OpenSubKey(root.Substring(slash + 1))) {
                    if (key != null) Walk(key, root, skip, found);
                }
            }
            return found;
        }

        static void Walk(RegistryKey key, string name, string[] skip, SortedDictionary<string, string> found) {
            if (skip.Any(s => string.Equals(s, name, StringComparison.OrdinalIgnoreCase))) return;
            found[name] = "(key)";
            foreach (var value in key.GetValueNames())
                found[name + " :: " + (value == "" ? "(default)" : value)] = Describe(key, value);
            foreach (var sub in key.GetSubKeyNames()) {
                try {
                    using (var child = key.OpenSubKey(sub)) {
                        if (child != null) Walk(child, name + "\\" + sub, skip, found);
                    }
                } catch (Exception e) when (e is System.Security.SecurityException || e is UnauthorizedAccessException) {
                    found[name + "\\" + sub] = "(key, not readable)";
                }
            }
        }

        static string Describe(RegistryKey key, string value) {
            RegistryValueKind kind = key.GetValueKind(value);
            object data = key.GetValue(value, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
            switch (kind) {
                case RegistryValueKind.String: return "REG_SZ '" + Clean((string)data) + "'";
                case RegistryValueKind.ExpandString: return "REG_EXPAND_SZ '" + Clean((string)data) + "'";
                case RegistryValueKind.DWord: return "REG_DWORD 0x" + ((int)data).ToString("x8");
                case RegistryValueKind.QWord: return "REG_QWORD 0x" + ((long)data).ToString("x16");
                case RegistryValueKind.MultiString: return "REG_MULTI_SZ '" + string.Join("' '", ((string[])data).Select(Clean)) + "'";
                case RegistryValueKind.None: return "REG_NONE " + Bytes(data);
                case RegistryValueKind.Binary: return "REG_BINARY " + Bytes(data);
                default: return kind + " " + Bytes(data);
            }
        }

        static string Clean(string text) {
            return text == null ? "" : new string(text.Select(c => char.IsControl(c) ? '?' : c).ToArray());
        }

        static string Bytes(object data) {
            var bytes = data as byte[];
            if (bytes == null || bytes.Length == 0) return "(no data)";
            string hex = BitConverter.ToString(bytes.Take(64).ToArray()).Replace("-", "").ToLowerInvariant();
            return bytes.Length > 64 ? hex + "... (" + bytes.Length + " bytes)" : hex;
        }

        public static Change[] Diff(SortedDictionary<string, string> before, SortedDictionary<string, string> after) {
            var changes = new List<Change>();
            foreach (var entry in before) {
                string now;
                if (!after.TryGetValue(entry.Key, out now))
                    changes.Add(new Change { Mark = "-", Path = entry.Key, Before = entry.Value });
                else if (!string.Equals(now, entry.Value, StringComparison.Ordinal))
                    changes.Add(new Change { Mark = "~", Path = entry.Key, Before = entry.Value, After = now });
            }
            foreach (var entry in after)
                if (!before.ContainsKey(entry.Key))
                    changes.Add(new Change { Mark = "+", Path = entry.Key, After = entry.Value });
            return changes.OrderBy(c => c.Path, StringComparer.OrdinalIgnoreCase).ToArray();
        }

        // Whether a snapshot's path is the key or value `root`, or under it.
        public static bool Under(string path, string root) {
            return string.Equals(path, root, StringComparison.OrdinalIgnoreCase)
                || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)
                || path.StartsWith(root + " :: ", StringComparison.OrdinalIgnoreCase);
        }
    }

    public class Handler {
        public string Program { get; set; }
        public string Name { get; set; }
        public string Icon { get; set; }
        public int IconIndex { get; set; }
        public bool Recommended { get; set; }
    }

    [ComImport, Guid("F04061AC-1659-4a3f-A954-775AA57FC083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAssocHandler {
        [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
        [PreserveSig] int IsRecommended();
        // The interface's other methods follow: MakeDefault, Invoke and
        // CreateInvoker. None is ever called.
    }

    [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IEnumAssocHandlers {
        [PreserveSig] int Next(uint count, out IntPtr handler, out uint fetched);
    }

    public static class Shell {
        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        static extern int AssocQueryStringW(int flags, int str, string assoc, string extra, StringBuilder result, ref int length);
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern int SHAssocEnumHandlers(string extension, int filter, out IEnumAssocHandlers handlers);
        [DllImport("shell32.dll")]
        static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);
        [DllImport("ole32.dll")]
        static extern int CoInitializeEx(IntPtr reserved, int model);
        [DllImport("ole32.dll")]
        static extern void CoUninitialize();

        public static string OpensWith(string extension) {
            int length = 2048;
            var buffer = new StringBuilder(length);
            // 2 is ASSOCSTR_EXECUTABLE.
            return AssocQueryStringW(0, 2, extension, "open", buffer, ref length) == 0 ? buffer.ToString() : null;
        }

        public static Handler[] Handlers(string extension) {
            Handler[] found = null;
            Exception error = null;
            var thread = new Thread(() => {
                try { found = ReadHandlers(extension); } catch (Exception e) { error = e; }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
            if (error != null) throw new InvalidOperationException(error.Message, error);
            return found;
        }

        static Handler[] ReadHandlers(string extension) {
            // 2 is COINIT_APARTMENTTHREADED.
            int com = CoInitializeEx(IntPtr.Zero, 2);
            try {
                IEnumAssocHandlers handlers;
                // 0 is ASSOC_FILTER_NONE: every handler, recommended or not.
                int result = SHAssocEnumHandlers(extension, 0, out handlers);
                if (result < 0) throw new COMException("SHAssocEnumHandlers failed", result);
                var found = new List<Handler>();
                try {
                    IntPtr pointer;
                    uint fetched;
                    while (handlers.Next(1, out pointer, out fetched) == 0 && fetched == 1) {
                        var handler = (IAssocHandler)Marshal.GetObjectForIUnknown(pointer);
                        Marshal.Release(pointer);
                        var seen = new Handler();
                        string text;
                        int index;
                        if (handler.GetName(out text) >= 0) seen.Program = text;
                        if (handler.GetUIName(out text) >= 0) seen.Name = text;
                        if (handler.GetIconLocation(out text, out index) >= 0) { seen.Icon = text; seen.IconIndex = index; }
                        seen.Recommended = handler.IsRecommended() == 0;
                        found.Add(seen);
                        Marshal.ReleaseComObject(handler);
                    }
                } finally {
                    Marshal.ReleaseComObject(handlers);
                }
                return found.ToArray();
            } finally {
                if (com >= 0) CoUninitialize();
            }
        }

        public static void AssocChanged() {
            // SHCNE_ASSOCCHANGED, with SHCNF_IDLIST | SHCNF_FLUSH, as the
            // template's UPDATEFILEASSOC sends it.
            SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero);
        }
    }
}
'@

function Get-ShortcutTarget {
    param([string] $Path)
    $shell = New-Object -ComObject WScript.Shell
    return $shell.CreateShortcut($Path).TargetPath
}

function Test-SamePath {
    param([string] $A, [string] $B)
    return [string]::Equals($A, $B, [System.StringComparison]::OrdinalIgnoreCase)
}

# The app's icon at 16, 24 and 32 px: the small drawings, made for
# those sizes (src-tauri/icons/README.md). icon.ico holds each of them as
# the PNG file beside it, byte for byte (src-tauri/tests/packaging.rs).
# The program's icons come from icon.ico, and so do the setup program's
# and the uninstaller's (installerIcon and uninstallerIcon in
# tauri.windows.conf.json). Windows draws a program's icon from its RT_ICON
# resources, one picture each, so each file's are read with Windows' own
# resource functions, the file loaded as data and never run, and compared
# with the PNG files. A search of the whole file wouldn't do: the program
# also carries the same three PNG files as the title row's images, among
# the page's files Tauri builds into it.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;

namespace ReleaseCheck {
    public static class IconResources {
        delegate bool EnumNames(IntPtr module, IntPtr type, IntPtr name, IntPtr param);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool FreeLibrary(IntPtr module);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool EnumResourceNamesW(IntPtr module, IntPtr type, EnumNames callback, IntPtr param);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr FindResourceW(IntPtr module, IntPtr name, IntPtr type);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern uint SizeofResource(IntPtr module, IntPtr info);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern IntPtr LoadResource(IntPtr module, IntPtr info);
        [DllImport("kernel32.dll")]
        static extern IntPtr LockResource(IntPtr data);

        const uint LOAD_LIBRARY_AS_DATAFILE = 0x2;
        const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x20;
        static readonly IntPtr RT_ICON = new IntPtr(3);

        // Each RT_ICON resource's bytes, by its number. A resource named
        // rather than numbered, which no icon here is, gets -1, -2 and on.
        public static SortedDictionary<int, byte[]> Read(string path) {
            IntPtr module = LoadLibraryExW(path, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
            if (module == IntPtr.Zero)
                throw new InvalidOperationException("LoadLibraryEx failed, error " + Marshal.GetLastWin32Error());
            var icons = new SortedDictionary<int, byte[]>();
            try {
                EnumNames callback = (m, type, name, param) => {
                    IntPtr info = FindResourceW(m, name, type);
                    if (info == IntPtr.Zero) return true;
                    int size = checked((int)SizeofResource(m, info));
                    var bytes = new byte[size];
                    if (size > 0) Marshal.Copy(LockResource(LoadResource(m, info)), bytes, 0, size);
                    long number = name.ToInt64();
                    icons[number > 0 && number < 0x10000 ? (int)number : -1 - icons.Count] = bytes;
                    return true;
                };
                EnumResourceNamesW(module, RT_ICON, callback, IntPtr.Zero);
                GC.KeepAlive(callback);
            } finally {
                FreeLibrary(module);
            }
            return icons;
        }

        // The numbers of the RT_ICON resources that are `picture`, byte for byte.
        public static int[] Find(SortedDictionary<int, byte[]> icons, byte[] picture) {
            return icons.Where(icon => icon.Value.SequenceEqual(picture)).Select(icon => icon.Key).ToArray();
        }
    }
}
'@

$iconDir = Join-Path (Join-Path (Join-Path $PSScriptRoot '..') 'src-tauri') 'icons'
$smallIcons = foreach ($size in 16, 24, 32) {
    $png = Join-Path $iconDir "${size}x${size}.png"
    [pscustomobject]@{
        Size   = $size
        Name   = "${size}x${size}.png"
        Sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $png).Hash.ToLowerInvariant()
        Bytes  = [System.IO.File]::ReadAllBytes($png)
    }
}

function Test-SmallIcons {
    param([string] $What, [string] $File)
    $claim = "$What's own icon pictures include the 16, 24 and 32 px icons, byte for byte"
    if (-not (Test-Path -LiteralPath $File)) {
        Check $claim $false "$File is not there"
        return
    }
    try {
        $icons = [ReleaseCheck.IconResources]::Read($File)
    } catch {
        Check $claim $false "its icon resources could not be read: $($_.Exception.Message)"
        return
    }
    $found = foreach ($icon in $smallIcons) {
        [pscustomobject]@{ Icon = $icon; Numbers = @([ReleaseCheck.IconResources]::Find($icons, $icon.Bytes)) }
    }
    $detail = ($found | ForEach-Object {
            if ($_.Numbers.Count -gt 0) { "$($_.Icon.Name) is RT_ICON $($_.Numbers -join ' and ')" } else { "no $($_.Icon.Name)" }
        }) -join ', '
    $all = if ($icons.Count -gt 0) {
        "its $($icons.Count) RT_ICON resources are $(($icons.Values | ForEach-Object { $_.Length }) -join ', ') bytes"
    } else { 'it has no RT_ICON resource' }
    Check $claim (@($found | Where-Object { $_.Numbers.Count -eq 0 }).Count -eq 0) "$(Split-Path -Leaf $File): $detail; $all"
}

$name = $app.name
$version = $app.version
$instDir = Join-Path $env:LOCALAPPDATA $name
$exe = Join-Path $instDir "$($app.binary).exe"
$uninstaller = Join-Path $instDir 'uninstall.exe'
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name"
$installDirKey = "HKCU:\Software\$($app.publisher)\$name"
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk"
$extensions = @($app.associations | ForEach-Object { $_.extensions } | ForEach-Object { $_ })
$classes = @($app.associations | ForEach-Object { $_.fileClass })
# The registration with Default apps (src-tauri/windows/hooks.nsh): a
# Capabilities key under the template's key for the app, which
# RegisteredApplications names under the app's name.
$capabilities = "Software\$($app.publisher)\$name\Capabilities"
$registered = 'HKCU:\Software\RegisteredApplications'
$appIcon = "`"$exe`",0"
$openCommand = "`"$exe`" `"%1`""
# Another app, as its own installer would register it for .md: its class,
# opening with Notepad, and its entry in .md's OpenWithProgids.
$otherClass = 'ReleaseCheck.OtherEditor.Markdown'
$otherExt = $extensions[0]
$notepad = Join-Path ([Environment]::GetFolderPath('System')) 'notepad.exe'
# Windows' own Open with, which asks the user which app to use.
$openWithExe = Join-Path ([Environment]::GetFolderPath('System')) 'OpenWith.exe'

# What each step's snapshot holds: everything of this user's classes but
# Windows' own caches (Local Settings), the registrations, the app's keys,
# the choices made in Windows for its extensions, Windows' record of the
# handlers it has told the user about, and the machine's classes and
# registrations for the same names.
$watched = @(
    'HKCU\Software\Classes',
    'HKCU\Software\RegisteredApplications',
    "HKCU\Software\$($app.publisher)",
    "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name",
    'HKCU\Software\Microsoft\Windows\CurrentVersion\ApplicationAssociationToasts',
    'HKLM\SOFTWARE\RegisteredApplications'
) + @($extensions | ForEach-Object {
        "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$_"
        "HKLM\SOFTWARE\Classes\.$_"
    }) + @($classes | ForEach-Object { "HKLM\SOFTWARE\Classes\$_" })
$skipped = @('HKCU\Software\Classes\Local Settings')
# What the installer writes, or must leave or put back as it was: checked
# against the round's start after each uninstall.
$owned = @(
    'HKCU\Software\RegisteredApplications',
    "HKCU\Software\$($app.publisher)",
    "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name",
    "HKCU\Software\Classes\$otherClass",
    'HKLM\SOFTWARE\RegisteredApplications'
) + @($extensions | ForEach-Object {
        "HKCU\Software\Classes\.$_"
        "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$_\UserChoice"
    }) + @($classes | ForEach-Object { "HKCU\Software\Classes\$_" })
# The registration itself: what an update or a reinstall must leave exactly
# as the install before it did.
$registration = @(
    'HKCU\Software\RegisteredApplications',
    "HKCU\$capabilities"
) + @($extensions | ForEach-Object { "HKCU\Software\Classes\.$_" }) + @($classes | ForEach-Object { "HKCU\Software\Classes\$_" })
# Left by an uninstall on purpose, unless 'Delete the application data' is
# ticked: the template's record of the install folder, and the language a
# non-silent install saves beside it (Modern UI's instfiles page, with the
# template's MUI_LANGDLL_REGISTRY_ defines).
$kept = @(
    "HKCU\Software\$($app.publisher)",
    "HKCU\Software\$($app.publisher)\$name",
    "HKCU\Software\$($app.publisher)\$name :: (default)",
    "HKCU\Software\$($app.publisher)\$name :: Installer Language"
)

function Get-Snapshot {
    return [ReleaseCheck.Reg]::Snapshot([string[]] $watched, [string[]] $skipped)
}

function Get-Changes {
    param($Before, $After, [string[]] $Roots = @())
    $changes = @([ReleaseCheck.Reg]::Diff($Before, $After))
    if ($Roots.Count -eq 0) { return $changes }
    return @($changes | Where-Object { $change = $_; @($Roots | Where-Object { [ReleaseCheck.Reg]::Under($change.Path, $_) }).Count -gt 0 })
}

# Runs one step, and prints how the registry differs after it from before.
function Step {
    param([string] $What, [scriptblock] $Action)
    $before = Get-Snapshot
    $started = Get-Date
    $result = & $Action
    $seconds = [int]((Get-Date) - $started).TotalSeconds
    $script:now = Get-Snapshot
    $lines = @(Get-Changes $before $script:now | ForEach-Object { $_.ToString() })
    Write-Host "---- The registry, before and after $What ($seconds s): $($lines.Count) changes"
    foreach ($line in $lines) { Write-Host "     $line" }
    $script:diffs.Add([pscustomobject]@{ What = "$What ($seconds s)"; Lines = $lines })
    return $result
}

# With -Watch, returns whether that program was seen running meanwhile.
function Install {
    param([string] $What, [string[]] $Arguments, [string] $Watch = '')
    $run = Invoke-Setup -File $Installer -Arguments $Arguments -Seconds 180 -Watch $Watch
    Check "$What ended by itself, with no page or question waiting" $run.Ended
    Check "... and exited 0" ($run.ExitCode -eq 0) "exit code $($run.ExitCode)"
    if (-not $run.Ended -or $run.ExitCode -ne 0) { Finish }
    if ($Watch) { return $run.Seen }
}

# The uninstaller copies itself to %TEMP% (~nsu*.tmp) and runs from there,
# so the one started here ends at once: wait for the copy to end and the
# registry to settle.
function Uninstall {
    param([string] $What)
    if (-not (Test-Path -LiteralPath $uninstaller)) {
        Check "$What`: the uninstaller is there" $false $uninstaller
        Finish
    }
    $run = Invoke-Setup -File $uninstaller -Arguments @('/S') -Seconds 60
    Check "$What started" ($run.Ended -and $run.ExitCode -eq 0) "exit code $($run.ExitCode)"
    $deadline = (Get-Date).AddSeconds(120)
    do {
        Start-Sleep -Milliseconds 500
        $copies = @(Get-CimInstance Win32_Process -Filter "ExecutablePath LIKE '%~nsu%'")
    } while (($copies.Count -gt 0 -or (Test-Path -LiteralPath $uninstallKey)) -and (Get-Date) -lt $deadline)
    do {
        $settled = Get-Snapshot
        Start-Sleep -Seconds 1
    } while (@(Get-Changes $settled (Get-Snapshot) $owned).Count -gt 0 -and (Get-Date) -lt $deadline)
    Check '... and ended' ($copies.Count -eq 0 -and -not (Test-Path -LiteralPath $uninstallKey)) "$(@($copies).Count) copies still running"
}

# Another app registers itself for .md, as its installer would: its class,
# its OpenWithProgids entry, and .md's default.
function Add-OtherApp {
    $root = [Microsoft.Win32.Registry]::CurrentUser
    $class = $root.CreateSubKey("Software\Classes\$otherClass")
    $class.SetValue('', 'Markdown document (another app)')
    $class.Close()
    $command = $root.CreateSubKey("Software\Classes\$otherClass\shell\open\command")
    $command.SetValue('', '"%SystemRoot%\system32\notepad.exe" "%1"', [Microsoft.Win32.RegistryValueKind]::ExpandString)
    $command.Close()
    $openWith = $root.CreateSubKey("Software\Classes\.$otherExt\OpenWithProgids")
    $openWith.SetValue($otherClass, [byte[]]@(), [Microsoft.Win32.RegistryValueKind]::None)
    $openWith.Close()
    $ext = $root.CreateSubKey("Software\Classes\.$otherExt")
    $ext.SetValue('', $otherClass)
    $ext.Close()
    [ReleaseCheck.Shell]::AssocChanged()
}

# ... and its uninstaller removes it again, leaving .md as the app found it.
function Remove-OtherApp {
    $root = [Microsoft.Win32.Registry]::CurrentUser
    $root.DeleteSubKeyTree("Software\Classes\$otherClass", $false)
    $openWith = $root.OpenSubKey("Software\Classes\.$otherExt\OpenWithProgids", $true)
    if ($null -ne $openWith) {
        $openWith.DeleteValue($otherClass, $false)
        $empty = $openWith.ValueCount -eq 0 -and $openWith.SubKeyCount -eq 0
        $openWith.Close()
        if ($empty) { $root.DeleteSubKey("Software\Classes\.$otherExt\OpenWithProgids", $false) }
    }
    $ext = $root.OpenSubKey("Software\Classes\.$otherExt", $true)
    if ($null -ne $ext) {
        if ($ext.GetValue('') -eq $otherClass) { $ext.DeleteValue('', $false) }
        $empty = $ext.ValueCount -eq 0 -and $ext.SubKeyCount -eq 0
        $ext.Close()
        if ($empty) { $root.DeleteSubKey("Software\Classes\.$otherExt", $false) }
    }
    [ReleaseCheck.Shell]::AssocChanged()
}

function Test-Planted {
    param([string] $After)
    foreach ($file in $planted) {
        $same = (Test-Path -LiteralPath $file) -and ((Get-Content -Raw -LiteralPath $file) -eq $stamp)
        Check "After $After, the file planted in $(Split-Path -Parent $file) is there, unchanged" $same
    }
}

# What Windows' Open with lists for .$Ext that is the installed app, by its
# program or by its name.
function Get-AppHandlers {
    param([string] $Ext)
    return @([ReleaseCheck.Shell]::Handlers(".$Ext") | Where-Object { ($_.Program -and (Test-SamePath $_.Program $exe)) -or $_.Name -eq $name })
}

function Show-Handlers {
    param([string] $When, [string] $Ext)
    $all = @([ReleaseCheck.Shell]::Handlers(".$Ext"))
    $listed = ($all | ForEach-Object { "'$($_.Name)' ($($_.Program)$(if ($_.Recommended) { ', recommended' }))" }) -join ', '
    Note "$When, Open with lists for .$Ext`: $(if ($listed) { $listed } else { 'nothing' })"
}

# The round's start: each extension's class then, and the registry.
function Start-Round {
    param([string] $What)
    Write-Host ''
    Write-Host "==== $What"
    $script:round = $What
    $script:roundStart = Get-Snapshot
    $script:roundDefaults = @{}
    foreach ($ext in $extensions) { $script:roundDefaults[$ext] = Get-RegValue "HKCU:\Software\Classes\.$ext" '' }
}

# After an install: the app is registered, and each extension names
# $Defaults[ext] (the app's class unless given) and keeps the class it named
# at the round's start, before the app first took it.
function Test-Registered {
    param([string] $After, [hashtable] $Defaults = @{})
    $p = "$($script:round), after $After"
    foreach ($association in $app.associations) {
        $class = $association.fileClass
        $key = "HKCU:\Software\Classes\$class"
        Check "$p, the class $class is this user's, described '$($association.description)'" ((Get-RegValue $key '') -eq $association.description) "'$(Get-RegValue $key '')'"
        Check '... with the app as its icon' ((Get-RegValue "$key\DefaultIcon" '') -eq $appIcon) "'$(Get-RegValue "$key\DefaultIcon" '')'"
        Check '... and opening files with the app' ((Get-RegValue "$key\shell\open\command" '') -eq $openCommand) "'$(Get-RegValue "$key\shell\open\command" '')'"
        foreach ($ext in $association.extensions) {
            $expected = if ($Defaults.ContainsKey($ext)) { $Defaults[$ext] } else { $class }
            $now = Get-RegValue "HKCU:\Software\Classes\.$ext" ''
            Check "$p, .$ext names $expected" ($now -eq $expected) "'$now'"
            Check "... and lists $class among its OpenWithProgids" (Test-RegValue "HKCU:\Software\Classes\.$ext\OpenWithProgids" $class)
            $backup = Get-RegValue "HKCU:\Software\Classes\.$ext" "$($class)_backup"
            $was = "$($script:roundDefaults[$ext])"
            Check "... and keeps the class it named before the app first took it, '$was', for the uninstall" (($null -ne $backup) -and "$backup" -eq $was) "kept '$backup'"
            Check "Capabilities maps .$ext to $class" ((Get-RegValue "HKCU:\$capabilities\FileAssociations" ".$ext") -eq $class) "'$(Get-RegValue "HKCU:\$capabilities\FileAssociations" ".$ext")'"
            $handlers = @(Get-AppHandlers $ext)
            Check "Open with lists $name for .$ext, once, by name, as the installed program" ($handlers.Count -eq 1 -and $handlers[0].Name -eq $name -and (Test-SamePath $handlers[0].Program $exe)) "$(($handlers | ForEach-Object { "'$($_.Name)', $($_.Program)$(if ($_.Recommended) { ', recommended' })" }) -join '; ')"
            Check '... with its icon' ($handlers.Count -eq 1 -and $handlers[0].Icon -and (Test-SamePath ([Environment]::ExpandEnvironmentVariables($handlers[0].Icon).Trim('"')) $exe)) "$(($handlers | ForEach-Object { "$($_.Icon),$($_.IconIndex)" }) -join '; ')"
            $choice = Get-RegValue "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\UserChoice" 'ProgId'
            $opens = [ReleaseCheck.Shell]::OpensWith(".$ext")
            $program = if ($expected -eq $class) { $exe } else { $notepad }
            $who = if ($expected -eq $class) { $name } else { 'the other app' }
            if ($choice) {
                Note "$p, .$ext has a choice made in Windows ('$choice'), which comes first: it opens with '$opens'"
            } elseif (Test-RegValue "HKCU:\Software\Classes\.$ext\OpenWithProgids" $otherClass) {
                # With two apps registered for it and no choice made, Windows
                # may ask which to use (Open with) rather than open either.
                Check "Opening a .$ext file starts $who, or Windows asks which app to use, since another app is registered for it too" ((Test-SamePath $opens $program) -or (Test-SamePath $opens $openWithExe)) "opens with '$opens'"
            } else {
                Check "Opening a .$ext file starts $who" (Test-SamePath $opens $program) "opens with '$opens'"
            }
        }
    }
    $fileAssociations = Get-Item -LiteralPath "HKCU:\$capabilities\FileAssociations" -ErrorAction SilentlyContinue
    $mapped = if ($fileAssociations) { @($fileAssociations.GetValueNames() | Sort-Object) } else { @() }
    Check "$p, $name is registered with Default apps: RegisteredApplications names $name, pointing at $capabilities" ((Get-RegValue $registered $name) -eq $capabilities) "'$(Get-RegValue $registered $name)'"
    Check "... whose ApplicationName is $name" ((Get-RegValue "HKCU:\$capabilities" 'ApplicationName') -eq $name) "'$(Get-RegValue "HKCU:\$capabilities" 'ApplicationName')'"
    Check '... with the description from the config' ((Get-RegValue "HKCU:\$capabilities" 'ApplicationDescription') -eq $app.description) "'$(Get-RegValue "HKCU:\$capabilities" 'ApplicationDescription')'"
    Check '... and the app as its icon' ((Get-RegValue "HKCU:\$capabilities" 'ApplicationIcon') -eq $appIcon) "'$(Get-RegValue "HKCU:\$capabilities" 'ApplicationIcon')'"
    Check '... mapping just the extensions the config lists' ((($mapped | ForEach-Object { $_.TrimStart('.') }) -join ' ') -eq (($extensions | Sort-Object) -join ' ')) "$($mapped -join ', ')"
    Check "$p, nothing was registered for all users" ($null -eq (Get-RegValue 'HKLM:\SOFTWARE\RegisteredApplications' $name) -and @($classes | Where-Object { Test-Path -LiteralPath "HKLM:\SOFTWARE\Classes\$_" }).Count -eq 0)
    $choices = @(Get-Changes $script:roundStart $script:now @($extensions | ForEach-Object { "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$_\UserChoice" }))
    Check "$p, no choice made in Windows was written" ($choices.Count -eq 0) "$($choices -join '; ')"
}

# After an update or a reinstall: the registration is exactly as the install
# before it left it.
function Test-Unchanged {
    param([string] $After, $Before)
    $changes = @(Get-Changes $Before $script:now $registration)
    Check "$($script:round), $After leaves the registration and the extensions exactly as they were" ($changes.Count -eq 0) "$($changes -join '; ')"
}

# After an uninstall: the app's registration is gone, each extension names
# what it named at the round's start, and the registry is as it was then,
# but for what the template keeps of the install.
function Test-Unregistered {
    param([string] $After)
    $p = "$($script:round), after $After"
    Check "$p, the installed-apps entry is gone" (-not (Test-Path -LiteralPath $uninstallKey))
    Check '... and so are the app and its folder' (-not (Test-Path -LiteralPath $instDir))
    Check '... the Start menu entry' (-not (Test-Path -LiteralPath $startMenu))
    Check '... the desktop shortcut' (-not (Test-Path -LiteralPath $desktop))
    foreach ($association in $app.associations) {
        $class = $association.fileClass
        Check "... the class $class" (-not (Test-Path -LiteralPath "HKCU:\Software\Classes\$class"))
        foreach ($ext in $association.extensions) {
            $now = Get-RegValue "HKCU:\Software\Classes\.$ext" ''
            $was = $script:roundDefaults[$ext]
            Check "... .$ext names what it named before, $(if ($null -eq $was) { 'nothing' } else { "'$was'" })" ("$now" -eq "$was" -and ($null -eq $now) -eq ($null -eq $was)) "$(if ($null -eq $now) { 'nothing' } else { "'$now'" })"
            Check "... its kept class is gone" (-not (Test-RegValue "HKCU:\Software\Classes\.$ext" "$($class)_backup"))
            Check "... and so is $class in its OpenWithProgids" (-not (Test-RegValue "HKCU:\Software\Classes\.$ext\OpenWithProgids" $class))
            $handlers = @(Get-AppHandlers $ext)
            Check "... Open with no longer lists $name for .$ext" ($handlers.Count -eq 0) "$(($handlers | ForEach-Object { "'$($_.Name)'" }) -join ', ')"
        }
    }
    Check "... RegisteredApplications no longer names $name" ($null -eq (Get-RegValue $registered $name))
    Check "... and $capabilities is gone" (-not (Test-Path -LiteralPath "HKCU:\$capabilities"))
    $changes = @(Get-Changes $script:roundStart $script:now $owned | Where-Object { -not ($_.Mark -eq '+' -and $kept -contains $_.Path) })
    Check "$p, the registry is as it was at the round's start, but for what the template keeps of the install" ($changes.Count -eq 0) "$($changes -join '; ')"
    $elsewhere = @(Get-Changes $script:roundStart $script:now | Where-Object { $change = $_; @($owned | Where-Object { [ReleaseCheck.Reg]::Under($change.Path, $_) }).Count -eq 0 })
    if ($elsewhere.Count -gt 0) {
        Note "$p, elsewhere in what's watched, since the round's start (Windows' own, or the app's while it ran): $($elsewhere -join '; ')"
    }
}

Write-Host "Trying $Installer ($name $version) as $env:USERNAME"

# Before -----------------------------------------------------------------

Check "Nothing of $name is installed yet" (-not (Test-Path -LiteralPath $uninstallKey) -and -not (Test-Path -LiteralPath $instDir))

# NSIS writes `RequestExecutionLevel user` (the template, for installMode
# currentUser) into the installer's manifest as asInvoker: Windows then
# never asks for an administrator, and the installer runs with the rights
# of whoever starts it.
$manifest = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($Installer))
$levels = @([regex]::Matches($manifest, 'requestedExecutionLevel\s+level="(\w+)"') | ForEach-Object { $_.Groups[1].Value })
Check 'The installer asks for no administrator right: its manifest says asInvoker' ($levels.Count -gt 0 -and @($levels | Where-Object { $_ -ne 'asInvoker' }).Count -eq 0) "requestedExecutionLevel: $($levels -join ', ')"

foreach ($icon in $smallIcons) {
    Note "The $($icon.Size) px icon looked for below is src-tauri/icons/$($icon.Name), $($icon.Bytes.Length) bytes, SHA-256 $($icon.Sha256)"
}
Test-SmallIcons 'The setup program' $Installer

foreach ($ext in $extensions) {
    $user = Get-RegValue "HKCU:\Software\Classes\.$ext" ''
    $machine = Get-RegValue "HKLM:\Software\Classes\.$ext" ''
    $choice = Get-RegValue "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$ext\UserChoice" 'ProgId'
    Note ".$ext before the install: this user's class '$user', the machine's '$machine', a choice made in Windows '$choice', opens with '$([ReleaseCheck.Shell]::OpensWith(".$ext"))'"
    Show-Handlers 'Before the install' $ext
}
$started = Get-Date
$first = Get-Snapshot
Note "Each snapshot of the registry holds $($first.Count) keys and values, under $($watched -join ', '), but for $($skipped -join ', '); one took $([int]((Get-Date) - $started).TotalMilliseconds) ms"

# Plant a file in each data folder -----------------------------------------

$stamp = "Planted by the release check before installing, $([guid]::NewGuid())"
$planted = @(
    (Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA $app.identifier) 'unsaved') 'release-check-planted.txt'),
    (Join-Path (Join-Path $env:APPDATA $app.identifier) 'release-check-planted.txt')
)
foreach ($file in $planted) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
    Set-Content -LiteralPath $file -Value $stamp -NoNewline
}

# Round 1: a fresh install, the app, an uninstall ---------------------------

Start-Round 'Round 1, a fresh install'
Step 'the fresh install (/S)' { Install 'The silent install (/S)' @('/S') }

Check "It installed in %LOCALAPPDATA%\$name, for this user" (Test-SamePath (Get-RegValue $installDirKey '') $instDir) "recorded in $installDirKey as '$(Get-RegValue $installDirKey '')'"
Check "The app is $exe" (Test-Path -LiteralPath $exe)
if (Test-Path -LiteralPath $exe) {
    $exeVersion = (Get-Item -LiteralPath $exe).VersionInfo
    $numbers = "$($exeVersion.ProductMajorPart).$($exeVersion.ProductMinorPart).$($exeVersion.ProductBuildPart)"
    Check "The app's version is $version" ($numbers -eq $version) "product version $numbers ('$($exeVersion.ProductVersion)'), file version '$($exeVersion.FileVersion)'"
    # Open with and Default apps name a program by its description.
    Check "The app's file description, which Windows names it by, is $name" ($exeVersion.FileDescription -eq $name) "'$($exeVersion.FileDescription)'"
}
Test-SmallIcons "The installed $($app.binary).exe" $exe
Test-SmallIcons 'The installed uninstall.exe' $uninstaller
Check 'Nothing was installed for all users' (-not (Test-Path -LiteralPath "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name") -and -not (Test-Path -LiteralPath "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$name") -and -not (Test-Path -LiteralPath (Join-Path $env:ProgramFiles $name)))

foreach ($resource in $app.resources) {
    $installed = Join-Path $instDir $resource.target
    $same = (Test-Path -LiteralPath $installed) -and ((Get-FileHash -LiteralPath $installed).Hash -eq (Get-FileHash -LiteralPath $resource.source).Hash)
    Check "$($resource.target) is installed beside the app, the same as the repository's" $same $installed
}
Note "The installed folder holds: $((Get-ChildItem -LiteralPath $instDir -Force | ForEach-Object { $_.Name }) -join ', ')"

Check "Windows' installed apps list $name" ((Get-RegValue $uninstallKey 'DisplayName') -eq $name) "DisplayName '$(Get-RegValue $uninstallKey 'DisplayName')'"
Check "... with version $version" ((Get-RegValue $uninstallKey 'DisplayVersion') -eq $version) "DisplayVersion '$(Get-RegValue $uninstallKey 'DisplayVersion')'"
Check "... and publisher $($app.publisher)" ((Get-RegValue $uninstallKey 'Publisher') -eq $app.publisher) "Publisher '$(Get-RegValue $uninstallKey 'Publisher')'"
Check '... and its uninstaller' ((Get-RegValue $uninstallKey 'UninstallString') -eq "`"$uninstaller`"" -and (Test-Path -LiteralPath $uninstaller)) "UninstallString '$(Get-RegValue $uninstallKey 'UninstallString')'"
Check 'The Start menu has the app' ((Test-Path -LiteralPath $startMenu) -and (Test-SamePath (Get-ShortcutTarget $startMenu) $exe)) $startMenu
Note "A desktop shortcut was $(if (Test-Path -LiteralPath $desktop) { '' } else { 'not ' })made by the silent install"

Test-Registered 'the fresh install'
foreach ($ext in $extensions) { Show-Handlers 'After the fresh install' $ext }

# The app, started with a .md file.
$docDir = Join-Path ([System.IO.Path]::GetTempPath()) 'release-check'
New-Item -ItemType Directory -Force -Path $docDir | Out-Null
$doc = Join-Path $docDir "release-check.$($extensions[0])"
Set-Content -LiteralPath $doc -Value "# Release check`n`nOpened by the release workflow.`n" -NoNewline
Step "the app's run with a .$($extensions[0]) file" {
    $running = Start-Process -FilePath $exe -ArgumentList "`"$doc`"" -PassThru
    $null = $running.Handle
    Start-Sleep -Seconds 10
    $running.Refresh()
    $stillRunning = -not $running.HasExited
    Check "The app started with a .$($extensions[0]) file is still running 10 seconds later" $stillRunning $(if ($stillRunning) { "window title '$($running.MainWindowTitle)'" } else { "it ended with exit code $($running.ExitCode)" })
    # The title names the file once the page has opened it.
    $waited = 10
    while ($stillRunning -and $running.MainWindowTitle -notlike "*$(Split-Path -Leaf $doc)*" -and $waited -lt 40) {
        Start-Sleep -Seconds 1
        $waited++
        $running.Refresh()
        $stillRunning = -not $running.HasExited
    }
    if ($stillRunning) { Note "After $waited s, the app's window title is '$($running.MainWindowTitle)'" }
    if ($stillRunning) {
        $null = $running.CloseMainWindow()
        if ($running.WaitForExit(15000)) {
            Note "The app closed when its window was asked to close, exit code $($running.ExitCode)"
        } else {
            Stop-Process -Id $running.Id -Force
            Note 'The app was stopped: it did not close within 15 s of its window being asked to'
        }
    }
    Get-Process -Name $app.binary -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
}

Step 'the uninstall (/S)' { Uninstall 'The silent uninstall (/S)' }
Test-Unregistered 'the uninstall'
Test-Planted 'the uninstall in round 1'
if (Test-Path -LiteralPath $installDirKey) {
    Note "$installDirKey, the installed folder's record, stays after an uninstall unless 'Delete the application data' is ticked"
}

# Round 2: an update over it ---------------------------------------------------

Start-Round 'Round 2, an update'
Step 'the install (/S)' { Install 'The silent install (/S)' @('/S') }
Test-Registered 'the install'
$installed = $script:now
Step 'the run as the updater runs it (/P /UPDATE)' { Install 'The installer run as the updater runs it (/P /UPDATE)' @('/P', '/UPDATE') }
Check '... and the app is still there' ((Test-Path -LiteralPath $exe) -and (Get-RegValue $uninstallKey 'DisplayVersion') -eq $version)
Check '... and so is its Start menu entry' (Test-Path -LiteralPath $startMenu)
Test-Registered 'the update'
Test-Unchanged 'the update' $installed
Test-Planted 'the run as the updater runs it'
Step 'the uninstall (/S)' { Uninstall 'The silent uninstall (/S)' }
Test-Unregistered 'the uninstall'
Test-Planted 'the uninstall in round 2'

# Round 3: reinstalls ------------------------------------------------------------

Start-Round 'Round 3, reinstalls'
Step 'the install (/S)' { Install 'The silent install (/S)' @('/S') }
$installed = $script:now
Step 'a reinstall over the top (/S)' { Install 'The silent reinstall (/S)' @('/S') }
Test-Registered 'the reinstall over the top'
Test-Unchanged 'the reinstall over the top' $installed
# For the same version, a passive install runs the installed uninstaller
# first (the template's PageLeaveReinstall), as "Uninstall before
# installing" does in an upgrade by hand.
$ranFirst = Step 'a passive reinstall (/P)' { Install 'The passive reinstall (/P)' @('/P') $uninstaller }
Note "During the passive reinstall, the installed uninstaller was $(if ($ranFirst) { '' } else { 'not ' })seen running"
Test-Registered 'the passive reinstall'
Test-Unchanged 'the passive reinstall' $installed
Test-Planted 'the reinstalls'
Step 'the uninstall (/S)' { Uninstall 'The silent uninstall (/S)' }
Test-Unregistered 'the uninstall'
Test-Planted 'the uninstall in round 3'

# Round 4: another app's class on .md before the install --------------------

Step "another app's registration for .$otherExt" { Add-OtherApp }
Start-Round "Round 4, with another app's class on .$otherExt"
$other = $script:roundStart
Step 'the install (/S)' { Install 'The silent install (/S)' @('/S') }
Test-Registered 'the install'
$otherKept = @(Get-Changes $other $script:now @("HKCU\Software\Classes\$otherClass", "HKCU\Software\Classes\.$otherExt\OpenWithProgids :: $otherClass"))
Check "... and the other app's class and OpenWithProgids entry are untouched" ($otherKept.Count -eq 0) "$($otherKept -join '; ')"
$installed = $script:now
Step 'the run as the updater runs it (/P /UPDATE)' { Install 'The installer run as the updater runs it (/P /UPDATE)' @('/P', '/UPDATE') }
Test-Registered 'the update'
Test-Unchanged 'the update' $installed
Step 'the uninstall (/S)' { Uninstall 'The silent uninstall (/S)' }
Test-Unregistered 'the uninstall'
$opens = [ReleaseCheck.Shell]::OpensWith(".$otherExt")
Check "... and opening a .$otherExt file starts the other app again" (Test-SamePath $opens $notepad) "opens with '$opens'"
Step "the other app's uninstall" { Remove-OtherApp }

# Round 5: another app takes .md after the install ----------------------------

Start-Round "Round 5, with another app taking .$otherExt after the install"
Step 'the install (/S)' { Install 'The silent install (/S)' @('/S') }
Test-Registered 'the install'
Step "another app's registration for .$otherExt" { Add-OtherApp }
$taken = $script:now
Step 'the run as the updater runs it (/P /UPDATE)' { Install 'The installer run as the updater runs it (/P /UPDATE)' @('/P', '/UPDATE') }
# An update never takes the extension back.
Test-Registered 'the update' @{ $otherExt = $otherClass }
Test-Unchanged 'the update' $taken
Step 'the uninstall (/S)' { Uninstall 'The silent uninstall (/S)' }
$untouched = @(Get-Changes $taken $script:now @("HKCU\Software\Classes\$otherClass", "HKCU\Software\Classes\.$otherExt :: (default)", "HKCU\Software\Classes\.$otherExt\OpenWithProgids :: $otherClass"))
Check "$($script:round), after the uninstall, .$otherExt still names the other app's class, which is untouched, as is its OpenWithProgids entry" ((Get-RegValue "HKCU:\Software\Classes\.$otherExt" '') -eq $otherClass -and $untouched.Count -eq 0) "'$(Get-RegValue "HKCU:\Software\Classes\.$otherExt" '')'$(if ($untouched.Count) { '; ' + ($untouched -join '; ') })"
Step "the other app's uninstall" { Remove-OtherApp }
# With the other app gone again, everything is as at the round's start.
Test-Unregistered 'the uninstall and the other app'
Test-Planted 'the uninstall in round 5'

# After every round ----------------------------------------------------------------

$changes = @(Get-Changes $first $script:now $owned | Where-Object { -not ($_.Mark -eq '+' -and $kept -contains $_.Path) })
Check 'After every round, the registry is as before the first install, but for what the template keeps of the install' ($changes.Count -eq 0) "$($changes -join '; ')"

Finish
