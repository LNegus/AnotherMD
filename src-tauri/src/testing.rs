use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{PoisonError, RwLock, RwLockWriteGuard};

/// Starting a process gives the child this process's open files until it
/// starts its program (fork, then exec), and a file lock (flock) belongs to
/// the open file, so for those moments the child holds every lock this
/// process holds, even one a test has just let go of. A recovery copy then
/// looks in use (recovery.rs) to a test that expects to take its lock
/// again. Such a test holds `no_spawns()` while it does that, and the tests
/// start every process with `spawn` or `output`, which wait for it.
static SPAWNS: RwLock<()> = RwLock::new(());

/// Keep the tests from starting processes until the guard is dropped.
pub(crate) fn no_spawns() -> RwLockWriteGuard<'static, ()> {
    SPAWNS.write().unwrap_or_else(PoisonError::into_inner)
}

/// `command.spawn()`, once no test holds `no_spawns()`.
pub(crate) fn spawn(command: &mut Command) -> std::io::Result<Child> {
    let _spawning = SPAWNS.read().unwrap_or_else(PoisonError::into_inner);
    command.spawn()
}

/// `command.output()`, once no test holds `no_spawns()`.
pub(crate) fn output(command: &mut Command) -> std::io::Result<Output> {
    spawn(
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )?
    .wait_with_output()
}

/// Two different texts that what Save checks a file by can't tell apart
/// (save.rs, `Fingerprint`): one length, twelve bytes, and one checksum
/// (recovery.rs, `checksum`). Here since 2026-11-17, for what must go by
/// a file's bytes themselves: closing a tab unasked, and removing a kept
/// copy.
pub(crate) const TWINS: [&str; 2] = ["4PCV*)Pz1Lw\n", "m,v+<<32q`F\n"];

/// A folder of its own under the system's temp folder, removed on drop.
pub(crate) struct TempDir(pub(crate) PathBuf);

impl TempDir {
    pub(crate) fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("anothermd-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Canonical, so paths built from it compare equal to resolved
        // ones (on macOS, the temp folder is behind a symlink).
        TempDir(std::fs::canonicalize(dir).unwrap())
    }

    /// Write a file at `relative`, creating its folders.
    pub(crate) fn file(&self, relative: &str) -> PathBuf {
        let path = self.0.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"x").unwrap();
        path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // A test may have left a folder read-only (fixtures S3 and S15).
        #[cfg(unix)]
        let _ = writable(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `chmod -R u+rwx` for the folders in and under `dir`, without starting a
/// process (see `SPAWNS`): a test holding `no_spawns()` drops its folders.
#[cfg(unix)]
fn writable(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::symlink_metadata(dir)?.permissions().mode();
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode | 0o700))?;
    for entry in std::fs::read_dir(dir)?.flatten() {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let _ = writable(&entry.path());
        }
    }
    Ok(())
}

/// The names of the files in `dir`, sorted. Empty if there is no `dir`.
pub(crate) fn listing(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// Run the test `name` (its path in the crate, from `module_path!()` on) in
/// a child process of its own: `/bin/sh -c "<shell>; exec <this test
/// binary> <name> --exact --nocapture"`, with `env` added. The test tells
/// it is the child by one of `env`'s variables. For tests that need what
/// only a process of their own can have: a file-size limit (`ulimit -f`), a
/// library preloaded into it (`LD_PRELOAD`), or being killed.
#[cfg(unix)]
pub(crate) fn rerun(
    name: &str,
    shell: &str,
    env: &[(&str, &std::ffi::OsStr)],
) -> std::process::Output {
    output(&mut rerun_command(name, shell, env)).unwrap()
}

/// `rerun`'s command, to start (`spawn`) and go on while it runs.
#[cfg(unix)]
pub(crate) fn rerun_command(name: &str, shell: &str, env: &[(&str, &std::ffi::OsStr)]) -> Command {
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg(format!("{shell}\nexec \"$0\" \"$@\""))
        .arg(std::env::current_exe().unwrap())
        .arg(name)
        .args(["--exact", "--nocapture"]);
    for (key, value) in env {
        command.env(key, value);
    }
    command
}

/// What a child process printed, stdout then stderr.
#[cfg(unix)]
pub(crate) fn printed(output: &std::process::Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr)
}
