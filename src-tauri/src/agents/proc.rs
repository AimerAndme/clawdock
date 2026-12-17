//! Child-process host: the zero-zombie contract (TECHNICAL_DESIGN.md §6.2, 铁律 B).
//!
//! - Unix: spawn into its own process group (`process_group(0)`); teardown is
//!   `SIGTERM` to the whole `-pgid` → 800ms grace → `SIGKILL`.
//! - Windows: `CREATE_NO_WINDOW` + bind to a Win32 JobObject with
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so the kernel reaps the whole tree
//!   even if we crash.
//!
//! `Drop` on `HostedChild` also forces a synchronous kill, so any code path
//! that leaks a handle still cannot leak grandchildren.

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, thiserror::Error)]
pub enum SpawnError {
    #[error("spawn failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("platform host error: {0}")]
    Platform(String),
}

pub struct HostedChild {
    pub child: Child,
    pgid: Option<u32>,
    #[allow(dead_code)]
    job: JobHandle,
}

/// Platform teardown handle (no-op placeholder on unsupported platforms).
#[derive(Debug)]
enum JobHandle {
    None,
    #[cfg(windows)]
    Job(isize), // HANDLE
}

impl HostedChild {
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Graceful → forced teardown of the whole process tree.
    pub fn kill_tree(&mut self) {
        #[cfg(unix)]
        {
            if let Some(pgid) = self.pgid {
                unsafe {
                    // SIGTERM to the entire group (negative pid)
                    libc::kill(-(pgid as i32), libc::SIGTERM);
                }
                let deadline = Instant::now() + Duration::from_millis(800);
                while Instant::now() < deadline {
                    match self.child.try_wait() {
                        Ok(Some(_)) => return,
                        Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                        Err(_) => return,
                    }
                }
                unsafe {
                    libc::kill(-(pgid as i32), libc::SIGKILL);
                }
            } else {
                let _ = self.child.kill();
            }
        }
        #[cfg(windows)]
        if let JobHandle::Job(h) = &self.job {
            unsafe {
                windows_sys::Win32::System::JobObjects::TerminateJobObject(*h as _, 1);
            }
        }
        #[cfg(all(not(unix), not(windows)))]
        {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

impl Drop for HostedChild {
    fn drop(&mut self) {
        self.kill_tree();
    }
}

/// Spawn `cmd` as a tracked, killable process tree with piped stdio.
pub fn spawn_tracked(cmd: &mut Command) -> Result<HostedChild, SpawnError> {
    spawn_tracked_with_stdin(cmd, true)
}

/// Spawn `cmd` as a tracked, killable process tree. Headless read-only CLIs
/// pass `pipe_stdin = false` (`Stdio::null()`) to guarantee zero interactive
/// hang on stdin; ACP passes `pipe_stdin = true` for bidirectional JSON-RPC.
pub fn spawn_tracked_with_stdin(
    cmd: &mut Command,
    pipe_stdin: bool,
) -> Result<HostedChild, SpawnError> {
    cmd.stdin(if pipe_stdin {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        let child = cmd.spawn()?;
        Ok(HostedChild { pgid: Some(child.id()), job: JobHandle::None, child })
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
        let child = cmd.spawn()?;
        let job = attach_job(&child)?;
        Ok(HostedChild { pgid: None, job, child })
    }
}

#[cfg(windows)]
fn attach_job(child: &Child) -> Result<JobHandle, SpawnError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::*;
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job == 0 {
            return Err(SpawnError::Platform("CreateJobObjectW failed".into()));
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            return Err(SpawnError::Platform("SetInformationJobObject failed".into()));
        }
        if AssignProcessToJobObject(job, child.as_raw_handle() as _) == 0 {
            return Err(SpawnError::Platform("AssignProcessToJobObject failed".into()));
        }
        Ok(JobHandle::Job(job as isize))
    }
}

/// Environment hardening for headless read-only CLI runs (铁律 C).
pub fn apply_headless_env(cmd: &mut Command, path_string: &str) {
    cmd.env("PATH", path_string)
        .env("CI", "1")
        .env("TERM", "dumb")
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .env("CLICOLOR_FORCE", "0")
        .env("FORCE_COLOR", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("SSH_ASKPASS_REQUIRE", "never");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spawn_and_kill_tree_zero_zombie() {
        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        let mut hosted = spawn_tracked(&mut cmd).expect("sleep must exist on macOS/Linux CI");
        assert!(hosted.pgid.is_some());
        hosted.kill_tree();
        // process must be reaped
        assert!(matches!(hosted.child.try_wait(), Ok(Some(_))));
    }

    #[test]
    fn process_group_isolation() {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg("sleep 30 & echo started");
        let mut hosted = spawn_tracked(&mut cmd).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        hosted.kill_tree();
        assert!(matches!(hosted.child.try_wait(), Ok(Some(_))));
        // the shell's `sleep 30` grandchild belongs to the same process group
        // and is killed by the group-wide signal — nothing left to reap here
        // (we cannot portably assert on the grandchild, but the test at least
        // exercises the group-kill path without hanging).
    }

    #[test]
    fn headless_env_applied() {
        let mut cmd = Command::new("env");
        apply_headless_env(&mut cmd, "/usr/bin:/bin");
        let out = cmd.output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("CI=1"));
        assert!(text.contains("TERM=dumb"));
        assert!(text.contains("GIT_TERMINAL_PROMPT=0"));
    }
}
