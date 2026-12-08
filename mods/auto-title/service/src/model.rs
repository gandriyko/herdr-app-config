//! One poll's picture of the window: the app's spaces and tabs, each pane
//! joined to the core terminal it shows (title, foreground process, folder).

use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Default)]
pub struct Process {
    pub name: String,
    pub argv: Vec<String>,
    pub cwd: String,
    pub pid: i64,
}

#[derive(Debug, Clone, Default)]
pub struct Pane {
    pub id: String,
    /// What the app says runs here (`claude-code`, `codex`, …), if an agent.
    pub app: Option<String>,
    /// `working`, `blocked`, `done`, `idle`, or none.
    pub status: Option<String>,
    /// The terminal title, raw (spinners included).
    pub title: String,
    /// The argv the terminal was started with.
    pub argv: Vec<String>,
    pub cwd: String,
    pub foreground: Option<Process>,
}

#[derive(Debug, Clone)]
pub struct Tab {
    pub id: String,
    pub name: String,
    /// 1-based place in its space: the label an unnamed tab carries.
    pub position: usize,
    pub active: bool,
    pub panes: Vec<Pane>,
    /// Some pane of the app's could not be joined to a core terminal yet.
    pub incomplete: bool,
}

pub struct Snapshot {
    pub tabs: Vec<Tab>,
    pub focused_pane: Option<String>,
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

fn process(v: &Value) -> Option<Process> {
    if !v.is_object() {
        return None;
    }
    Some(Process {
        name: s(v, "name"),
        argv: strings(v.get("argv")),
        cwd: s(v, "cwd"),
        pid: v.get("pid").and_then(Value::as_i64).unwrap_or(0),
    })
}

/// Reads the app and the core. Spaces on other machines are left out: their
/// folders and processes are not on this computer.
pub fn read() -> Result<Snapshot, String> {
    let ls = crate::rpc::app(serde_json::json!({ "ls": true }))?;
    let status = crate::rpc::app(serde_json::json!({ "status": true }))?;
    let core = crate::rpc::core("terminal.list")?;

    let mut terminals: HashMap<String, &Value> = HashMap::new();
    for t in core.get("terminals").and_then(Value::as_array).into_iter().flatten() {
        terminals.insert(s(t, "address"), t);
    }

    let mut tabs = Vec::new();
    for space in ls.get("spaces").and_then(Value::as_array).into_iter().flatten() {
        if !space.get("machine").is_none_or(Value::is_null) {
            continue;
        }
        for (i, tab) in space.get("tabs").and_then(Value::as_array).into_iter().flatten().enumerate() {
            let mut panes = Vec::new();
            let mut incomplete = false;
            for entry in tab.get("terminals").and_then(Value::as_array).into_iter().flatten() {
                let Some(t) = terminals.get(&s(entry, "terminal")) else {
                    incomplete = true;
                    continue;
                };
                let core_status = t.get("status");
                let app = entry
                    .get("app")
                    .and_then(Value::as_str)
                    .or_else(|| core_status.and_then(|c| c.get("app")).and_then(Value::as_str))
                    .map(str::to_string);
                let status = entry
                    .get("status")
                    .and_then(Value::as_str)
                    .or_else(|| core_status.and_then(|c| c.get("state")).and_then(Value::as_str))
                    .map(str::to_string);
                panes.push(Pane {
                    id: s(entry, "pane"),
                    app,
                    status,
                    title: s(t, "title"),
                    argv: strings(t.get("argv")),
                    cwd: s(t, "cwd"),
                    foreground: t.get("foreground").and_then(process),
                });
            }
            tabs.push(Tab {
                id: s(tab, "id"),
                name: s(tab, "name"),
                position: i + 1,
                active: tab.get("active").and_then(Value::as_bool).unwrap_or(false),
                panes,
                incomplete,
            });
        }
    }
    let focused_pane = status.get("focused_pane").and_then(Value::as_str).map(str::to_string);
    Ok(Snapshot { tabs, focused_pane })
}
