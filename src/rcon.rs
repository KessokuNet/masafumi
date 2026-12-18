//! Minimal Source-RCON client.
//!
//! This is how we talk to a detached Minecraft server's console: the
//! server process's stdin is not reachable through the Podman API
//! (exec sessions get their own shell, not PID 1's stdin), and the
//! itzg image's `mc-send-to-console` pipe helper needs
//! `CREATE_CONSOLE_IN_PIPE=true` at container creation. RCON is the
//! server's built-in remote console — itzg enables it with
//! `ENABLE_RCON=true` + `RCON_PASSWORD` (default port 25575).
//!
//! Wire format (all little-endian):
//! `length i32 | request id i32 | type i32 | body | NUL | NUL`
//! where `length` counts everything after itself.

use crate::error::ApiError;
use std::collections::HashMap;
use std::future::Future;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

#[cfg(test)]
const TYPE_RESPONSE: i32 = 0;
const TYPE_COMMAND: i32 = 2;
const TYPE_AUTH_RESPONSE: i32 = 2;
const TYPE_AUTH: i32 = 3;
const MAX_PACKET_LEN: i32 = 1 << 20; // sanity cap; real payloads are ~4 KiB

fn encode_packet(id: i32, typ: i32, body: &str) -> Vec<u8> {
    let mut buf = Vec::with_capacity(body.len() + 14);
    buf.extend_from_slice(&((body.len() + 10) as i32).to_le_bytes());
    buf.extend_from_slice(&id.to_le_bytes());
    buf.extend_from_slice(&typ.to_le_bytes());
    buf.extend_from_slice(body.as_bytes());
    buf.push(0);
    buf.push(0);
    buf
}

async fn write_packet<S: AsyncWrite + Unpin>(
    stream: &mut S,
    id: i32,
    typ: i32,
    body: &str,
) -> Result<(), ApiError> {
    stream
        .write_all(&encode_packet(id, typ, body))
        .await
        .map_err(|e| ApiError::Unavailable(format!("RCON write failed: {e}")))
}

async fn read_packet<S: AsyncRead + Unpin>(stream: &mut S) -> Result<(i32, i32, String), ApiError> {
    let mut len_buf = [0u8; 4];
    stream
        .read_exact(&mut len_buf)
        .await
        .map_err(|e| ApiError::Unavailable(format!("RCON read failed: {e}")))?;
    let len = i32::from_le_bytes(len_buf);
    if !(10..=MAX_PACKET_LEN).contains(&len) {
        return Err(ApiError::Internal(format!(
            "invalid RCON packet length {len}"
        )));
    }
    let mut rest = vec![0u8; len as usize];
    stream
        .read_exact(&mut rest)
        .await
        .map_err(|e| ApiError::Unavailable(format!("RCON read failed: {e}")))?;
    let id = i32::from_le_bytes(rest[0..4].try_into().unwrap());
    let typ = i32::from_le_bytes(rest[4..8].try_into().unwrap());
    let body = &rest[8..];
    let end = body.iter().position(|&b| b == 0).unwrap_or(body.len());
    Ok((id, typ, String::from_utf8_lossy(&body[..end]).into_owned()))
}

pub struct RconClient<S> {
    stream: S,
    next_id: i32,
}

impl<S: AsyncRead + AsyncWrite + Unpin> RconClient<S> {
    pub fn new(stream: S) -> Self {
        Self { stream, next_id: 1 }
    }

    fn alloc_id(&mut self) -> i32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    pub async fn authenticate(&mut self, password: &str) -> Result<(), ApiError> {
        let id = self.alloc_id();
        write_packet(&mut self.stream, id, TYPE_AUTH, password).await?;
        let (rid, typ, _) =
            tokio::time::timeout(Duration::from_secs(5), read_packet(&mut self.stream))
                .await
                .map_err(|_| ApiError::Unavailable("RCON authentication timed out".into()))??;
        if rid == -1 {
            return Err(ApiError::Conflict(
                "RCON authentication failed: check the RCON_PASSWORD set on the container".into(),
            ));
        }
        if typ != TYPE_AUTH_RESPONSE {
            return Err(ApiError::Internal(format!(
                "unexpected RCON auth response type {typ}"
            )));
        }
        Ok(())
    }

    /// Send one command; collects possibly several response packets with
    /// the matching id until the server goes quiet.
    pub async fn execute(&mut self, command: &str) -> Result<String, ApiError> {
        let id = self.alloc_id();
        write_packet(&mut self.stream, id, TYPE_COMMAND, command).await?;
        let mut out = String::new();
        let mut first = true;
        let mut received = false;
        loop {
            let wait = if first {
                Duration::from_secs(5)
            } else {
                Duration::from_millis(400)
            };
            match tokio::time::timeout(wait, read_packet(&mut self.stream)).await {
                Ok(Ok((rid, _typ, body))) => {
                    if rid == id {
                        received = true;
                        out.push_str(&body);
                    }
                    first = false;
                }
                // Server hung up after answering: success with what we got.
                Ok(Err(e)) if received => {
                    let _ = e;
                    break;
                }
                Ok(Err(e)) => return Err(e),
                Err(_) => {
                    if first {
                        return Err(ApiError::Unavailable(
                            "RCON command timed out waiting for a response".into(),
                        ));
                    }
                    break;
                }
            }
            if out.len() > MAX_PACKET_LEN as usize {
                break;
            }
        }
        Ok(out)
    }
}

/// Open a TCP connection to an RCON endpoint (no auth yet — the pool
/// authenticates after connecting).
pub async fn connect_tcp(addr: &str) -> Result<RconClient<TcpStream>, ApiError> {
    let stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr))
        .await
        .map_err(|_| ApiError::Unavailable(format!("timed out connecting to RCON at {addr}")))?
        .map_err(|e| ApiError::Unavailable(format!("cannot connect to RCON at {addr}: {e}")))?;
    Ok(RconClient::new(stream))
}

/// How long a pooled connection may sit idle before it is dropped and
/// re-established on next use.
pub const RCON_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

struct Pooled<S> {
    addr: String,
    password: String,
    client: RconClient<S>,
    last_used: Instant,
}

/// Persistent, authenticated RCON connections keyed by container id, so
/// the console doesn't reconnect + re-authenticate for every command.
///
/// Semantics:
/// - Commands are serialized: the caller holds the pool lock across
///   `execute`, which is fine here (RCON request/response is sequential
///   and console use is low-frequency human input).
/// - A pooled connection is discarded (and re-established) when its
///   container's endpoint/password changed, or after `idle_timeout`.
/// - If executing on a reused connection fails (server restarted,
///   connection dropped), it is evicted, reconnected, authenticated,
///   and the command retried exactly once.
pub struct RconPool<S> {
    conns: HashMap<String, Pooled<S>>,
    idle_timeout: Duration,
}

impl<S: AsyncRead + AsyncWrite + Unpin> RconPool<S> {
    pub fn new() -> Self {
        Self::with_idle_timeout(RCON_IDLE_TIMEOUT)
    }

    pub fn with_idle_timeout(idle_timeout: Duration) -> Self {
        Self {
            conns: HashMap::new(),
            idle_timeout,
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.conns.len()
    }

    pub async fn execute<F, Fut>(
        &mut self,
        key: &str,
        addr: &str,
        password: &str,
        command: &str,
        connect: F,
    ) -> Result<String, ApiError>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<RconClient<S>, ApiError>>,
    {
        self.evict_expired();
        let stale = match self.conns.get(key) {
            Some(p) => p.addr != addr || p.password != password,
            None => false,
        };
        if stale {
            self.conns.remove(key);
        }
        if !self.conns.contains_key(key) {
            let mut client = connect().await?;
            client.authenticate(password).await?;
            tracing::info!(key, addr, "rcon: connected");
            self.conns.insert(
                key.to_string(),
                Pooled {
                    addr: addr.to_string(),
                    password: password.to_string(),
                    client,
                    last_used: Instant::now(),
                },
            );
        }
        let first = {
            let pooled = self.conns.get_mut(key).expect("connection present");
            pooled.client.execute(command).await
        };
        match first {
            Ok(out) => {
                if let Some(p) = self.conns.get_mut(key) {
                    p.last_used = Instant::now();
                }
                Ok(out)
            }
            Err(first_err) => {
                tracing::debug!(key, addr, error = %first_err, "rcon: pooled connection failed, reconnecting");
                self.conns.remove(key);
                let mut client = connect().await?;
                client.authenticate(password).await?;
                let out = client.execute(command).await?;
                tracing::info!(key, addr, "rcon: reconnected");
                self.conns.insert(
                    key.to_string(),
                    Pooled {
                        addr: addr.to_string(),
                        password: password.to_string(),
                        client,
                        last_used: Instant::now(),
                    },
                );
                Ok(out)
            }
        }
    }

    fn evict_expired(&mut self) {
        let now = Instant::now();
        self.conns
            .retain(|_, p| now.duration_since(p.last_used) < self.idle_timeout);
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Default for RconPool<S> {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::duplex;

    #[test]
    fn packet_encoding_roundtrip() {
        let bytes = encode_packet(7, TYPE_COMMAND, "list");
        assert_eq!(i32::from_le_bytes(bytes[0..4].try_into().unwrap()), 14);
        assert_eq!(i32::from_le_bytes(bytes[4..8].try_into().unwrap()), 7);
        assert_eq!(
            i32::from_le_bytes(bytes[8..12].try_into().unwrap()),
            TYPE_COMMAND
        );
        assert_eq!(&bytes[12..16], b"list");
        assert_eq!(&bytes[16..], &[0, 0]);
    }

    #[tokio::test]
    async fn auth_and_command_over_duplex() {
        let (mut client_io, mut server_io) = duplex(4096);
        let server = tokio::spawn(async move {
            // auth request
            let (id, typ, body) = read_packet(&mut server_io).await.unwrap();
            assert_eq!((typ, body.as_str()), (TYPE_AUTH, "hunter2"));
            write_packet(&mut server_io, id, TYPE_AUTH_RESPONSE, "")
                .await
                .unwrap();
            // command request -> two response chunks, same id
            let (id, typ, body) = read_packet(&mut server_io).await.unwrap();
            assert_eq!((typ, body.as_str()), (TYPE_COMMAND, "list"));
            write_packet(
                &mut server_io,
                id,
                TYPE_RESPONSE,
                "There are 2 players online: ",
            )
            .await
            .unwrap();
            write_packet(&mut server_io, id, TYPE_RESPONSE, "alex, steve")
                .await
                .unwrap();
        });
        let mut client = RconClient::new(&mut client_io);
        client.authenticate("hunter2").await.unwrap();
        let out = client.execute("list").await.unwrap();
        assert_eq!(out, "There are 2 players online: alex, steve");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn auth_failure_is_conflict() {
        let (mut client_io, mut server_io) = duplex(4096);
        tokio::spawn(async move {
            let (id, _, _) = read_packet(&mut server_io).await.unwrap();
            write_packet(&mut server_io, -1, TYPE_AUTH_RESPONSE, "")
                .await
                .unwrap();
            let _ = id;
        });
        let mut client = RconClient::new(&mut client_io);
        match client.authenticate("wrong").await {
            Err(ApiError::Conflict(_)) => {}
            other => panic!("expected Conflict, got {other:?}"),
        }
    }

    fn fake_server_stream(close_after_first: bool) -> tokio::io::DuplexStream {
        let (client_io, mut server_io) = duplex(4096);
        tokio::spawn(async move {
            loop {
                let (id, typ, body) = match read_packet(&mut server_io).await {
                    Ok(v) => v,
                    Err(_) => break,
                };
                match typ {
                    TYPE_AUTH => {
                        let _ = write_packet(&mut server_io, id, TYPE_AUTH_RESPONSE, "").await;
                    }
                    _ => {
                        let resp = if body == "list" {
                            "There are 0 players online"
                        } else {
                            "ran"
                        };
                        if write_packet(&mut server_io, id, TYPE_RESPONSE, resp)
                            .await
                            .is_err()
                        {
                            break;
                        }
                        if close_after_first {
                            break;
                        }
                    }
                }
            }
        });
        client_io
    }

    #[tokio::test]
    async fn pool_reuses_one_connection() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let connects = Arc::new(AtomicUsize::new(0));
        let connect = {
            let connects = connects.clone();
            move || {
                let connects = connects.clone();
                async move {
                    connects.fetch_add(1, Ordering::SeqCst);
                    Ok(RconClient::new(fake_server_stream(false)))
                }
            }
        };
        let mut pool = RconPool::new();
        let out1 = pool
            .execute("mc", "10.0.0.2:25575", "pw", "list", &connect)
            .await
            .unwrap();
        let out2 = pool
            .execute("mc", "10.0.0.2:25575", "pw", "say hi", &connect)
            .await
            .unwrap();
        assert_eq!(out1, "There are 0 players online");
        assert_eq!(out2, "ran");
        assert_eq!(connects.load(Ordering::SeqCst), 1);
        assert_eq!(pool.len(), 1);
    }

    #[tokio::test]
    async fn pool_reconnects_after_server_close() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let connects = Arc::new(AtomicUsize::new(0));
        let connect = {
            let connects = connects.clone();
            move || {
                let connects = connects.clone();
                async move {
                    connects.fetch_add(1, Ordering::SeqCst);
                    Ok(RconClient::new(fake_server_stream(true)))
                }
            }
        };
        let mut pool = RconPool::new();
        let out1 = pool
            .execute("mc", "10.0.0.2:25575", "pw", "list", &connect)
            .await
            .unwrap();
        assert_eq!(out1, "There are 0 players online");
        // Server closed after answering; the pool must reconnect and retry.
        let out2 = pool
            .execute("mc", "10.0.0.2:25575", "pw", "list", &connect)
            .await
            .unwrap();
        assert_eq!(out2, "There are 0 players online");
        assert_eq!(connects.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pool_evicts_idle_connections() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let connects = Arc::new(AtomicUsize::new(0));
        let connect = {
            let connects = connects.clone();
            move || {
                let connects = connects.clone();
                async move {
                    connects.fetch_add(1, Ordering::SeqCst);
                    Ok(RconClient::new(fake_server_stream(false)))
                }
            }
        };
        let mut pool = RconPool::with_idle_timeout(Duration::from_millis(30));
        pool.execute("mc", "10.0.0.2:25575", "pw", "list", &connect)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        pool.execute("mc", "10.0.0.2:25575", "pw", "list", &connect)
            .await
            .unwrap();
        assert_eq!(connects.load(Ordering::SeqCst), 2);
    }
}
