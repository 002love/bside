//! Discord's local RPC v1 transport. All reads and writes have a deadline. Idle connections
//! wait for either a change or an incoming frame (including a disconnect during a long song).
use std::io;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

use super::{APPLICATION_ID, Activity};

const DEADLINE: Duration = Duration::from_secs(1);
const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const PING: u32 = 3;
const PONG: u32 = 4;
type Changes = watch::Receiver<Option<Activity>>;

#[cfg(unix)]
pub(super) async fn connect() -> io::Result<tokio::net::UnixStream> {
    let mut dirs = Vec::new();
    for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
        if let Some(dir) = std::env::var_os(var).map(std::path::PathBuf::from)
            && dir.is_absolute()
            && !dirs.contains(&dir)
        {
            dirs.push(dir);
        }
    }
    dirs.push("/tmp".into());
    for dir in dirs {
        for prefix in ["", "app/com.discordapp.Discord", "snap.discord"] {
            for index in 0..10 {
                let path = dir.join(prefix).join(format!("discord-ipc-{index}"));
                // In shared directories another account may also have Discord open.
                if let Ok(stream) = tokio::net::UnixStream::connect(path).await
                    && stream.peer_cred()?.uid() == rustix::process::geteuid().as_raw()
                {
                    return Ok(stream);
                }
            }
        }
    }
    Err(io::ErrorKind::NotFound.into())
}

#[cfg(windows)]
pub(super) async fn connect() -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;
    for index in 0..10 {
        if let Ok(pipe) = ClientOptions::new().open(format!(r"\\.\pipe\discord-ipc-{index}")) {
            return Ok(pipe);
        }
    }
    Err(io::ErrorKind::NotFound.into())
}

pub(super) async fn run<S, F>(mut changes: Changes, connect: impl Fn() -> F)
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: Future<Output = io::Result<S>>,
{
    let mut delay = DEADLINE;
    while changes.wait_for(Option::is_some).await.is_ok() {
        if changes.has_changed().is_err() {
            break;
        }
        if let Ok(Ok(stream)) = timeout(DEADLINE, connect()).await
            && session(stream, &mut changes, &mut delay).await.is_ok()
        {
            continue;
        }
        // Track changes cannot defeat backoff. Stop waiting on pause, disable or shutdown.
        tokio::select! {
            _ = sleep(delay) => delay = (delay * 2).min(Duration::from_secs(30)),
            cleared = changes.wait_for(Option::is_none) => {
                if cleared.is_err() { break; }
                delay = DEADLINE;
            }
        }
    }
}

async fn session(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    changes: &mut Changes,
    delay: &mut Duration,
) -> io::Result<()> {
    let mut stream = BufReader::new(stream);
    timeout(DEADLINE, async {
        send(
            &mut stream,
            HANDSHAKE,
            &json!({"v": 1, "client_id": APPLICATION_ID}),
        )
        .await?;
        if receive(&mut stream).await?["evt"] != "READY" {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok::<_, io::Error>(())
    })
    .await??;

    let mut nonce = 0u64;
    loop {
        let activity = if changes.has_changed().is_err() {
            None
        } else {
            changes.borrow_and_update().clone()
        };
        nonce += 1;
        let command = json!({
            "cmd": "SET_ACTIVITY", "nonce": nonce.to_string(),
            "args": {"pid": std::process::id(), "activity": activity}
        });
        timeout(DEADLINE, async {
            send(&mut stream, FRAME, &command).await?;
            loop {
                let reply = receive(&mut stream).await?;
                if reply["nonce"] == command["nonce"] {
                    return Ok::<_, io::Error>(());
                }
            }
        })
        .await??;
        *delay = DEADLINE;
        if activity.is_none() {
            return Ok(());
        }

        loop {
            tokio::select! {
                _ = changes.changed() => break,
                // fill_buf is cancellation-safe. Once a frame starts, finish reading it.
                ready = stream.fill_buf() => {
                    if ready?.is_empty() { return Err(io::ErrorKind::UnexpectedEof.into()); }
                    timeout(DEADLINE, receive(&mut stream)).await??;
                }
            }
        }
    }
}

async fn send(stream: &mut (impl AsyncWrite + Unpin), opcode: u32, body: &Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(body)?;
    stream.write_u32_le(opcode).await?;
    stream.write_u32_le(bytes.len() as u32).await?;
    stream.write_all(&bytes).await?;
    stream.flush().await
}

async fn receive(stream: &mut (impl AsyncRead + AsyncWrite + Unpin)) -> io::Result<Value> {
    let opcode = stream.read_u32_le().await?;
    let size = stream.read_u32_le().await?;
    if size > 64 * 1024 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; size as usize];
    stream.read_exact(&mut bytes).await?;
    let body: Value = serde_json::from_slice(&bytes)?;
    match opcode {
        FRAME if body["evt"] != "ERROR" => Ok(body),
        PING => {
            send(stream, PONG, &body).await?;
            Ok(Value::Null)
        }
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}
