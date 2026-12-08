//! Who a tab's name belongs to. A rename is not an event the service gets, so
//! it is a name that changed between two polls into something the service
//! neither set nor would set. Such a tab is the user's ("locked") until its
//! name is cleared, which gives it back its position as a label.
//!
//! What the service set and what it locked are kept on disk, so a restart
//! neither takes a user's name for its own nor its own for a user's. A tab
//! never seen before that already carries a name was named by whoever made it.

use crate::model::Tab;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

/// What the app's `+` menu and our start tab name a tab they start an agent
/// in. Nobody chose them, so such a tab counts as unnamed while it runs a
/// program.
const LAUNCHER_NAMES: &[&str] = &[
    "Claude Code", "Codex", "Pi", "PiG", "OpenCode", "Cursor", "Copilot", "Amp", "Grok",
    "DeepSeek Harness", "Antigravity", "Kimi", "Kiro", "Hermes", "Qoder", "Crush", "Gemini",
];

pub struct Labels {
    path: PathBuf,
    /// The name the service last set or accepted per tab.
    seen: HashMap<String, String>,
    /// Tabs the user named, with the name.
    locked: HashMap<String, String>,
    dirty: bool,
}

/// Whether the tab carries no name of anyone's: its position, nothing, or a
/// launcher's name on a tab that starts a program.
fn unnamed(tab: &Tab) -> bool {
    if tab.name.is_empty() || tab.name == tab.position.to_string() {
        return true;
    }
    LAUNCHER_NAMES.contains(&tab.name.as_str())
        && tab.panes.iter().any(|p| {
            p.app.is_some() || (p.argv.len() > 1 && p.argv[1..].iter().any(|a| !a.starts_with('-')))
        })
}

fn read_map(v: &Value, key: &str) -> HashMap<String, String> {
    v.get(key)
        .and_then(Value::as_object)
        .map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default()
}

impl Labels {
    pub fn load(path: PathBuf) -> Self {
        let v: Value = fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(Value::Null);
        Labels { seen: read_map(&v, "seen"), locked: read_map(&v, "locked"), path, dirty: false }
    }

    /// Forgets tabs that no longer exist. Call only with a complete snapshot.
    pub fn prune(&mut self, tabs: &[Tab]) {
        let ids: HashSet<&str> = tabs.iter().map(|t| t.id.as_str()).collect();
        let before = self.seen.len() + self.locked.len();
        self.seen.retain(|k, _| ids.contains(k.as_str()));
        self.locked.retain(|k, _| ids.contains(k.as_str()));
        self.dirty |= before != self.seen.len() + self.locked.len();
    }

    /// Whether the service may name `tab` `desired` now. Records a user's
    /// rename as a lock, and a cleared name as the tab given back.
    pub fn may_name(&mut self, tab: &Tab, desired: &str) -> bool {
        if unnamed(tab) {
            if self.locked.remove(&tab.id).is_some() {
                self.dirty = true;
                log(&format!("tab {} given back", tab.id));
            }
            return true;
        }
        if let Some(name) = self.locked.get_mut(&tab.id) {
            if *name != tab.name {
                *name = tab.name.clone();
                self.dirty = true;
            }
            return false;
        }
        if tab.name == desired || self.seen.get(&tab.id) == Some(&tab.name) {
            return true;
        }
        log(&format!("tab {} named {:?} by the user: left alone", tab.id, tab.name));
        self.locked.insert(tab.id.clone(), tab.name.clone());
        self.seen.remove(&tab.id);
        self.dirty = true;
        false
    }

    /// Records a name the service set.
    pub fn applied(&mut self, tab_id: &str, name: &str) {
        if self.seen.get(tab_id).map(String::as_str) != Some(name) {
            self.seen.insert(tab_id.to_string(), name.to_string());
            self.dirty = true;
        }
    }

    /// Writes the state when it changed since the last save.
    pub fn save(&mut self) {
        if !self.dirty {
            return;
        }
        let map = |m: &HashMap<String, String>| {
            Value::Object(m.iter().map(|(k, v)| (k.clone(), json!(v))).collect::<Map<_, _>>())
        };
        let text = json!({ "seen": map(&self.seen), "locked": map(&self.locked) }).to_string();
        let tmp = self.path.with_extension("tmp");
        if fs::write(&tmp, text).is_ok() && fs::rename(&tmp, &self.path).is_ok() {
            self.dirty = false;
        }
    }
}

pub fn log(msg: &str) {
    println!("{} {msg}", crate::now());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Pane;

    fn tab(name: &str) -> Tab {
        Tab {
            id: "t1".into(),
            name: name.into(),
            position: 2,
            active: false,
            panes: vec![Pane::default()],
            incomplete: false,
        }
    }

    fn labels() -> Labels {
        Labels {
            path: std::env::temp_dir().join("auto-title-test.json"),
            seen: HashMap::new(),
            locked: HashMap::new(),
            dirty: false,
        }
    }

    #[test]
    fn protects_user_names() {
        let mut l = labels();
        assert!(l.may_name(&tab("2"), "repo"));
        l.applied("t1", "repo");
        assert!(l.may_name(&tab("repo"), "repo › x"));
        l.applied("t1", "repo › x");
        // The user renamed it.
        assert!(!l.may_name(&tab("mine"), "repo › y"));
        assert!(!l.may_name(&tab("mine"), "repo › y"));
        // Cleared: handed back.
        assert!(l.may_name(&tab("2"), "repo"));
    }

    #[test]
    fn a_new_named_tab_is_the_users() {
        let mut l = labels();
        assert!(!l.may_name(&tab("deploy"), "repo"));
    }
}
