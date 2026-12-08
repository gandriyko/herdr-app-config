//! What a Claude Code session is about, from its transcript. The session id
//! comes from `~/.claude/sessions/<pid>.json`, which Claude Code writes per
//! process and rewrites on `/clear`. The transcript is append-only, so each poll
//! reads only the bytes added since the last one.

use crate::rpc::home;
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// How long a pid's session file is trusted before it is read again.
const SESSION_REFRESH: Duration = Duration::from_secs(5);
/// How long a transcript that was not found is left before searching again.
const LOCATE_RETRY: Duration = Duration::from_secs(10);
/// At most this much of a transcript is read in one poll.
const MAX_READ: u64 = 8 << 20;
/// Sessions kept at once; the oldest beyond this are dropped.
const MAX_SESSIONS: usize = 64;

#[derive(Default, Clone)]
struct Topic {
    custom: String,
    ai: String,
    opening: String,
}

impl Topic {
    fn text(&self) -> &str {
        [&self.custom, &self.ai, &self.opening]
            .into_iter()
            .find(|s| !s.is_empty())
            .map(String::as_str)
            .unwrap_or("")
    }
}

struct Followed {
    path: Option<PathBuf>,
    looked: Instant,
    offset: u64,
    partial: Vec<u8>,
    topic: Topic,
    used: u64,
}

struct PidSession {
    id: String,
    cwd: String,
    read: Instant,
}

#[derive(Default)]
pub struct Reader {
    pids: HashMap<i64, PidSession>,
    sessions: HashMap<String, Followed>,
    poll: u64,
}

fn claude_dir() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".claude"))
}

/// Claude Code's project folder name for a directory: every character that is
/// not a letter or digit becomes `-`.
fn project_dir(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn locate(id: &str, cwd: &str) -> Option<PathBuf> {
    let projects = claude_dir().join("projects");
    let file = format!("{id}.jsonl");
    let direct = projects.join(project_dir(cwd)).join(&file);
    if direct.is_file() {
        return Some(direct);
    }
    fs::read_dir(&projects)
        .ok()?
        .flatten()
        .map(|e| e.path().join(&file))
        .find(|p| p.is_file())
}

/// The first line of a user prompt, unless it is something Claude Code put
/// there itself (a command, a caveat, a system reminder, a tool result).
fn opening(message: &Value) -> Option<String> {
    let content = message.get("content")?;
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .find(|p| p.get("type").and_then(Value::as_str) == Some("text"))
            .and_then(|p| p.get("text").and_then(Value::as_str))
            .map(str::to_string)?,
        _ => return None,
    };
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    if line.starts_with('<') || line.starts_with("Caveat:") || line.starts_with('/') {
        return None;
    }
    Some(line.to_string())
}

impl Followed {
    fn read_new(&mut self) {
        let Some(path) = &self.path else { return };
        let Ok(mut file) = File::open(path) else { return };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        if len < self.offset {
            // Rewritten from the start: read it again.
            self.offset = 0;
            self.partial.clear();
            self.topic = Topic::default();
        }
        if len == self.offset || file.seek(SeekFrom::Start(self.offset)).is_err() {
            return;
        }
        let mut buf = Vec::new();
        let n = file.take(MAX_READ).read_to_end(&mut buf).unwrap_or(0);
        self.offset += n as u64;
        self.partial.extend_from_slice(&buf[..n]);
        let Some(end) = self.partial.iter().rposition(|&b| b == b'\n') else { return };
        let complete: Vec<u8> = self.partial.drain(..=end).collect();
        for line in complete.split(|&b| b == b'\n') {
            self.line(line);
        }
    }

    fn line(&mut self, line: &[u8]) {
        // Most lines are messages and tool output; parse only the three kinds read.
        let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
        let title = has(b"\"custom-title\"") || has(b"\"ai-title\"");
        let user = self.topic.opening.is_empty() && has(b"\"type\":\"user\"");
        if !title && !user {
            return;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return };
        let get = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        match v.get("type").and_then(Value::as_str) {
            Some("custom-title") => self.topic.custom = get("customTitle"),
            Some("ai-title") => self.topic.ai = get("aiTitle"),
            Some("user") if self.topic.opening.is_empty() => {
                if let Some(o) = v.get("message").and_then(opening) {
                    self.topic.opening = o;
                }
            }
            _ => {}
        }
    }
}

impl Reader {
    /// Call once per poll before `topic`; drops sessions not asked about lately.
    pub fn begin_poll(&mut self) {
        self.poll += 1;
        let stale = self.poll.saturating_sub(10);
        self.sessions.retain(|_, f| f.used >= stale);
        self.pids.retain(|_, p| p.read.elapsed() < SESSION_REFRESH * 4);
        if self.sessions.len() > MAX_SESSIONS {
            let mut by_use: Vec<(String, u64)> =
                self.sessions.iter().map(|(k, f)| (k.clone(), f.used)).collect();
            by_use.sort_by_key(|(_, u)| *u);
            for (k, _) in by_use.into_iter().take(self.sessions.len() - MAX_SESSIONS) {
                self.sessions.remove(&k);
            }
        }
    }

    fn session_of(&mut self, pid: i64) -> Option<(String, String)> {
        let fresh = self.pids.get(&pid).is_some_and(|p| p.read.elapsed() < SESSION_REFRESH);
        if !fresh {
            let path = claude_dir().join("sessions").join(format!("{pid}.json"));
            let v: Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
            let id = v.get("sessionId")?.as_str()?.to_string();
            let cwd = v.get("cwd").and_then(Value::as_str).unwrap_or_default().to_string();
            self.pids.insert(pid, PidSession { id, cwd, read: Instant::now() });
        }
        self.pids.get(&pid).map(|p| (p.id.clone(), p.cwd.clone()))
    }

    /// The topic of the Claude Code session held by process `pid`, or "".
    pub fn topic(&mut self, pid: i64) -> String {
        let Some((id, cwd)) = self.session_of(pid) else { return String::new() };
        let poll = self.poll;
        let f = self.sessions.entry(id.clone()).or_insert_with(|| Followed {
            path: None,
            looked: Instant::now() - LOCATE_RETRY,
            offset: 0,
            partial: Vec::new(),
            topic: Topic::default(),
            used: poll,
        });
        f.used = poll;
        if f.path.is_none() && f.looked.elapsed() >= LOCATE_RETRY {
            f.looked = Instant::now();
            f.path = locate(&id, &cwd);
        }
        f.read_new();
        f.topic.text().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_dir_matches_claude() {
        assert_eq!(project_dir("/Users/a/.config/herdr-app"), "-Users-a--config-herdr-app");
    }

    #[test]
    fn titles_and_opening() {
        let mut f = Followed {
            path: None,
            looked: Instant::now(),
            offset: 0,
            partial: Vec::new(),
            topic: Topic::default(),
            used: 0,
        };
        f.line(br#"{"type":"user","message":{"role":"user","content":"<command-name>/clear</command-name>"}}"#);
        assert_eq!(f.topic.text(), "");
        f.line(br#"{"type":"user","message":{"role":"user","content":"Fix the login page\nmore"}}"#);
        assert_eq!(f.topic.text(), "Fix the login page");
        f.line(br#"{"type":"ai-title","aiTitle":"Login fix","sessionId":"x"}"#);
        assert_eq!(f.topic.text(), "Login fix");
        f.line(br#"{"type":"custom-title","customTitle":"Mine","sessionId":"x"}"#);
        assert_eq!(f.topic.text(), "Mine");
    }
}
