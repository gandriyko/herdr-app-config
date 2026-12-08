//! The two sockets the service reads: the app's (one JSON line each way) and
//! herdr-core's (JSON-RPC 2.0, one message per line). Every request dials its
//! own connection, so a window that comes and goes needs no reconnect logic.

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(2);
/// A `terminal.list` with hundreds of terminals stays far below this.
const MAX_REPLY: usize = 16 << 20;

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// `~/.config/herdr-app/herdr-app.sock`, or under `$HERDR_APP_HOME`.
pub fn app_socket() -> PathBuf {
    let base = std::env::var_os("HERDR_APP_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config/herdr-app"));
    base.join("herdr-app.sock")
}

/// The core socket, chosen the way `hc` chooses it.
pub fn core_socket() -> PathBuf {
    if let Some(p) = std::env::var_os("HC_SOCKET") {
        return PathBuf::from(p);
    }
    let session = std::env::var("HC_SESSION").unwrap_or_else(|_| "default".into());
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR") {
        return PathBuf::from(dir).join("herdr-core").join(format!("{session}.sock"));
    }
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".local/state"));
    state.join("herdr-core").join(&session).join(format!("{session}.sock"))
}

fn ask(path: &Path, request: &Value) -> Result<Value, String> {
    let mut stream = UnixStream::connect(path).map_err(|e| format!("{}: {e}", path.display()))?;
    stream.set_read_timeout(Some(TIMEOUT)).ok();
    stream.set_write_timeout(Some(TIMEOUT)).ok();
    let mut line = request.to_string();
    line.push('\n');
    stream.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream).take(MAX_REPLY as u64);
    let mut reply = String::new();
    reader.read_line(&mut reply).map_err(|e| e.to_string())?;
    if reply.is_empty() {
        return Err("empty reply".into());
    }
    serde_json::from_str(&reply).map_err(|e| e.to_string())
}

/// One request to the app; an `{"error": …}` reply is an error.
pub fn app(request: Value) -> Result<Value, String> {
    let reply = ask(&app_socket(), &request)?;
    match reply.get("error").and_then(Value::as_str) {
        Some(e) => Err(e.to_string()),
        None => Ok(reply),
    }
}

/// One JSON-RPC call to the core; returns `result`.
pub fn core(method: &str) -> Result<Value, String> {
    let request = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": {} });
    let mut reply = ask(&core_socket(), &request)?;
    if let Some(e) = reply.get("error") {
        return Err(e.to_string());
    }
    Ok(reply.get_mut("result").map(Value::take).unwrap_or(Value::Null))
}

