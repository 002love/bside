//! Process lifetime management so Soloist never outlives bside as an orphan.
//!
//! - Linux: dedicated spawner thread + `PR_SET_PDEATHSIG(SIGKILL)`.
//! - Windows: Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
//! - macOS: lightweight `/bin/sh` pipe-close watcher that verifies `ps -o lstart=`
//!   before killing the exact child PID.

use std::io;
use std::path::Path;
use std::time::Duration;

use tokio::process::{Child, Command};

/// Holds the OS-level tie between bside and the Soloist child until reaped.
pub struct Bond {
    #[cfg(windows)]
    _job: Option<std::os::windows::io::OwnedHandle>,
    #[cfg(target_os = "macos")]
    _watcher: Option<Watcher>,
}

impl Bond {
    pub fn release(self) {}
}

/// Spawns `command` tied to this process so crashes or SIGKILL never leave
/// an orphaned Soloist holding `<data_dir>/soloist.pid`.
pub async fn spawn(mut command: Command) -> io::Result<(Child, Bond)> {
    #[cfg(target_os = "linux")]
    {
        die_with_parent(&mut command);
        Ok((spawner::spawn(command).await?, Bond {}))
    }
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
        let child = command.spawn()?;
        let job = child
            .raw_handle()
            .map(job::contain)
            .transpose()
            .inspect_err(|err| log::warn!("Soloist runs outside a job object: {err}"))
            .ok()
            .flatten();
        Ok((child, Bond { _job: job }))
    }
    #[cfg(target_os = "macos")]
    {
        let child = command.spawn()?;
        let watcher = child
            .id()
            .map(Watcher::start)
            .transpose()
            .inspect_err(|err| log::warn!("Soloist runs without its exit watcher: {err}"))
            .ok()
            .flatten();
        Ok((child, Bond { _watcher: watcher }))
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        Ok((command.spawn()?, Bond {}))
    }
}

/// Ends `child`, on Unix with a moment to put its things away.
pub async fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status().await;
        if tokio::time::timeout(Duration::from_millis(1500), child.wait()).await.is_ok() {
            return;
        }
    }
    let _ = child.kill().await;
}

/// Reaps any stale Soloist left behind in `data_dir` from an earlier crash.
pub async fn kill_stale(data_dir: &Path) {
    let pid_file = data_dir.join("soloist.pid");
    let Ok(raw_pid) = tokio::fs::read_to_string(&pid_file).await else {
        return;
    };
    let pid = raw_pid.trim();
    if pid.is_empty() || !pid.bytes().all(|b| b.is_ascii_digit()) {
        return;
    }

    #[cfg(unix)]
    {
        if !is_soloist_pid(pid).await {
            let _ = tokio::fs::remove_file(&pid_file).await;
            return;
        }
        log::warn!("Stopping stale Soloist process {pid}");
        let _ = Command::new("kill").args(["-TERM", pid]).status().await;
        for _ in 0..15 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if !is_soloist_pid(pid).await {
                let _ = tokio::fs::remove_file(&pid_file).await;
                return;
            }
        }
        let _ = Command::new("kill").args(["-KILL", pid]).status().await;
        for _ in 0..10 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if !is_soloist_pid(pid).await {
                break;
            }
        }
        let _ = tokio::fs::remove_file(&pid_file).await;
    }

    #[cfg(windows)]
    {
        let mut check = Command::new("tasklist");
        check
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .creation_flags(0x08000000);
        let alive = check.output().await.is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout)
                .to_ascii_lowercase()
                .contains("soloist")
        });
        if alive {
            log::warn!("Stopping stale Soloist process {pid}");
            let mut kill = Command::new("taskkill");
            kill.args(["/F", "/PID", pid]).creation_flags(0x08000000);
            let _ = kill.status().await;
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let _ = tokio::fs::remove_file(&pid_file).await;
    }
}

#[cfg(unix)]
async fn is_soloist_pid(pid: &str) -> bool {
    let out = Command::new("ps")
        .args(["-p", pid, "-o", "comm="])
        .output()
        .await;
    out.is_ok_and(|o| {
        o.status.success()
            && String::from_utf8_lossy(&o.stdout)
                .to_ascii_lowercase()
                .contains("soloist")
    })
}

#[cfg(target_os = "linux")]
fn die_with_parent(command: &mut Command) {
    let parent = libc::pid_t::try_from(std::process::id()).unwrap_or(0);
    unsafe {
        command.pre_exec(move || {
            let unused: libc::c_ulong = 0;
            if libc::prctl(
                libc::PR_SET_PDEATHSIG,
                libc::SIGKILL as libc::c_ulong,
                unused,
                unused,
                unused,
            ) == -1
            {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() != parent {
                return Err(io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
}

#[cfg(target_os = "linux")]
mod spawner {
    use std::io;
    use std::sync::{Mutex, mpsc};
    use tokio::process::{Child, Command};

    type Job = Box<dyn FnOnce() + Send>;

    fn queue() -> io::Result<mpsc::Sender<Job>> {
        static QUEUE: Mutex<Option<mpsc::Sender<Job>>> = Mutex::new(None);
        let mut queue = QUEUE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(queue) = &*queue {
            return Ok(queue.clone());
        }
        let (send, receive) = mpsc::channel::<Job>();
        std::thread::Builder::new()
            .name("soloist-spawner".into())
            .spawn(move || {
                for job in receive {
                    job();
                }
            })?;
        *queue = Some(send.clone());
        Ok(send)
    }

    pub async fn spawn(mut command: Command) -> io::Result<Child> {
        let runtime = tokio::runtime::Handle::current();
        let (reply, answer) = tokio::sync::oneshot::channel();
        queue()?
            .send(Box::new(move || {
                let _inside = runtime.enter();
                let _ = reply.send(command.spawn());
            }))
            .map_err(|_| io::Error::other("Soloist spawning thread stopped"))?;
        answer
            .await
            .map_err(|_| io::Error::other("Soloist spawning thread stopped"))?
    }
}

#[cfg(windows)]
mod job {
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    pub fn contain(process: RawHandle) -> io::Result<OwnedHandle> {
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = unsafe { OwnedHandle::from_raw_handle(job) };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let set = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        };
        if set == 0 {
            return Err(io::Error::last_os_error());
        }
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

#[cfg(target_os = "macos")]
struct Watcher {
    process: std::process::Child,
    _alive: std::io::PipeWriter,
}

#[cfg(target_os = "macos")]
impl Watcher {
    const SCRIPT: &str = r#"started=$(/bin/ps -o lstart= -p "$1") || exit 0
read -r _
[ "$(/bin/ps -o lstart= -p "$1")" = "$started" ] && kill -KILL "$1""#;

    fn start(child: u32) -> io::Result<Self> {
        use std::os::unix::process::CommandExt;
        let (read, write) = std::io::pipe()?;
        let process = std::process::Command::new("/bin/sh")
            .args(["-c", Self::SCRIPT, "sh", &child.to_string()])
            .stdin(read)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .process_group(0)
            .spawn()?;
        Ok(Self {
            process,
            _alive: write,
        })
    }
}

#[cfg(target_os = "macos")]
impl Drop for Watcher {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
