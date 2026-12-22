//! A tab's name from the one pane that speaks for it, as a path from the
//! general to the particular: `folder › branch › activity`.
//!
//! The activity comes from the first source that says something: the agent's
//! terminal title, then (Claude Code) its session transcript, then the
//! foreground program. The folder is the program's working directory, the
//! branch what that folder has checked out.

use crate::claude;
use crate::git;
use crate::model::{Pane, Tab};
use std::path::Path;

pub const SEPARATOR: &str = " › ";
const MAX_LEN: usize = 50;
const MAX_BRANCH: usize = 20;

const SHELLS: &[&str] = &["zsh", "bash", "fish", "sh", "dash", "ksh", "tcsh", "nu", "login"];
const EDITORS: &[&str] = &[
    "nvim", "vim", "vi", "hx", "helix", "nano", "micro", "emacs", "kak", "less", "more", "bat", "man",
];
const REMOTE: &[&str] = &["ssh", "mosh", "mosh-client", "et"];
/// Tools whose first plain argument says what they are doing (`cargo › build`).
const SUBCOMMANDS: &[&str] = &[
    "cargo", "npm", "pnpm", "yarn", "bun", "make", "go", "just", "docker", "kubectl", "gh", "uv",
];

/// The pane a tab is named after: the one focused in it, else an agent that is
/// working or blocked, else the first.
pub fn context_pane<'a>(tab: &'a Tab, focused: Option<&str>) -> Option<&'a Pane> {
    if let Some(f) = focused
        && let Some(p) = tab.panes.iter().find(|p| p.id == f)
    {
        return Some(p);
    }
    tab.panes
        .iter()
        .find(|p| p.app.is_some() && matches!(p.status.as_deref(), Some("working" | "blocked")))
        .or_else(|| tab.panes.first())
}

fn base(path: &str) -> String {
    Path::new(path).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A title with its status glyphs and spinners gone: everything before the
/// first letter, digit, opening bracket or quote, and a `[ ! ] ` mark.
pub fn clean(title: &str) -> String {
    let t = title.trim_start_matches(|c: char| !(c.is_alphanumeric() || "([{\"'«“".contains(c)));
    let t = t.strip_prefix("[ ! ] ").or_else(|| t.strip_prefix("[ . ] ")).unwrap_or(t);
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_version(s: &str) -> bool {
    s.split('.').count() > 1 && s.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

/// A UUID (`01a25cb3-1304-7c22-af1d-6f99d1fc376f`): Codex shows its thread id
/// until the thread gets a name from the first prompt.
fn is_uuid(s: &str) -> bool {
    let groups: Vec<&str> = s.split('-').collect();
    groups.iter().map(|g| g.len()).eq([8, 4, 4, 4, 12])
        && groups.iter().all(|g| g.chars().all(|c| c.is_ascii_hexdigit()))
}

/// What an agent's terminal title says it is doing, or "" when it says only
/// the agent's name, a path, a host or the folder.
fn agent_title(pane: &Pane, app: &str, folder: &str) -> String {
    let t = clean(&pane.title);
    let names = ["claude code", "claude", "codex", app];
    let fg = pane.foreground.as_ref().map(|f| f.name.to_lowercase()).unwrap_or_default();
    let telling = |t: &str| {
        let lower = t.to_lowercase();
        !t.is_empty()
            && !names.contains(&lower.as_str())
            && lower != fg
            && !lower.eq_ignore_ascii_case(folder)
            && !t.starts_with(['~', '/'])
            && !t.contains('@')
            && !is_version(t)
            && !is_uuid(t)
    };
    // Codex joins its `[tui] terminal_title` items with ` | ` in the order the
    // user set (default `thread | project`): the first item that says
    // something is the activity, whatever the order.
    let parts: Vec<&str> = if app == "codex" { t.split(" | ").map(str::trim).collect() } else { vec![t.as_str()] };
    parts.into_iter().find(|p| telling(p)).unwrap_or_default().to_string()
}

/// The last argument that is not a flag.
fn last_plain(argv: &[String]) -> Option<&str> {
    argv.iter().skip(1).rev().map(String::as_str).find(|a| !a.starts_with('-'))
}

/// What the foreground program says: `nvim › file.rs`, `ssh › host`, `cargo › build`.
fn program(pane: &Pane) -> String {
    let Some(fg) = &pane.foreground else { return String::new() };
    let name = base(fg.name.trim_start_matches('-'));
    if name.is_empty() || SHELLS.contains(&name.as_str()) {
        return String::new();
    }
    if EDITORS.contains(&name.as_str()) {
        return match last_plain(&fg.argv) {
            Some(f) => format!("{name}{SEPARATOR}{}", base(f)),
            None => name,
        };
    }
    if REMOTE.contains(&name.as_str()) {
        let host = last_plain(&fg.argv).map(|h| h.rsplit('@').next().unwrap_or(h).to_string());
        return match host {
            Some(h) => format!("{}{SEPARATOR}{h}", name.trim_end_matches("-client")),
            None => name,
        };
    }
    if SUBCOMMANDS.contains(&name.as_str())
        && let Some(sub) = fg.argv.iter().skip(1).find(|a| !a.starts_with('-'))
    {
        return format!("{name}{SEPARATOR}{sub}");
    }
    name
}

fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out = out.trim_end().to_string();
    out.push('…');
    out
}

/// Whether the (shortened) branch goes in the name. An agent's topic says enough
/// by itself, and a branch in front makes it too long to read: only a ticket
/// key, which is short, stays there.
fn keeps_branch(agent: bool, activity: &str, branch: &str) -> bool {
    !agent || activity.is_empty() || git::starts_with_key(branch)
}

/// The name for a tab, or None when its pane has nothing to go on yet.
pub fn name(tab: &Tab, focused: Option<&str>, claude: &mut claude::Reader) -> Option<String> {
    let pane = context_pane(tab, focused)?;
    let dir = pane
        .foreground
        .as_ref()
        .map(|f| f.cwd.as_str())
        .filter(|c| !c.is_empty())
        .unwrap_or(&pane.cwd);
    let home = crate::rpc::home();
    let at_home = Path::new(dir) == home;
    let folder = if at_home { String::new() } else { base(dir) };

    let activity = match pane.app.as_deref() {
        Some(app) => {
            let mut a = agent_title(pane, app, &folder);
            if app == "claude-code"
                && let Some(fg) = &pane.foreground
            {
                // After `/clear` Claude Code keeps the old name as its terminal title.
                if !a.is_empty() && a == clean(&claude.inherited(fg.pid)) {
                    a.clear();
                }
                if a.is_empty() {
                    a = clean(&claude.topic(fg.pid));
                }
            }
            a
        }
        None => program(pane),
    };

    // An activity that starts with a ticket key names the task itself; the
    // branch's key in front would be a second, maybe other, task.
    let branch = git::branch(dir)
        .filter(|_| !git::starts_with_key(&activity))
        .map(|b| git::short(&b))
        .filter(|b| keeps_branch(pane.app.is_some(), &activity, b))
        .map(|b| cut(&b, MAX_BRANCH));
    // The folder names a tab only when nothing else does: with an activity it is
    // noise (every tab of one project would start with it).
    let folder = if activity.is_empty() { folder } else { String::new() };
    let mut parts: Vec<String> = Vec::new();
    for part in [Some(folder), branch, Some(activity)].into_iter().flatten() {
        let low = part.to_lowercase();
        // A worktree named after its branch, or an activity that repeats the
        // part before it, is said once.
        if part.is_empty() || parts.iter().any(|p| p.to_lowercase() == low) {
            continue;
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return Some("Shell".into());
    }
    Some(cut(&parts.join(SEPARATOR), MAX_LEN))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Process;

    fn pane(app: Option<&str>, title: &str, fg: &str, argv: &[&str]) -> Pane {
        Pane {
            id: "p".into(),
            app: app.map(str::to_string),
            status: None,
            title: title.into(),
            argv: vec![],
            cwd: "/tmp/nowhere-repo".into(),
            foreground: Some(Process {
                name: fg.into(),
                argv: argv.iter().map(|s| s.to_string()).collect(),
                cwd: "/tmp/nowhere-repo".into(),
                pid: 0,
            }),
        }
    }

    #[test]
    fn cleans_spinners() {
        assert_eq!(clean("⠋ Fix login"), "Fix login");
        assert_eq!(clean("✳ Улюблений колір"), "Улюблений колір");
        assert_eq!(clean("[ ! ] (draft) x"), "(draft) x");
    }

    #[test]
    fn agent_titles() {
        let p = pane(Some("claude-code"), "✳ Claude Code", "claude", &["claude"]);
        assert_eq!(agent_title(&p, "claude-code", "repo"), "");
        let p = pane(Some("codex"), "Reply with ok | herdr", "codex", &["codex"]);
        assert_eq!(agent_title(&p, "codex", "herdr"), "Reply with ok");
        let p = pane(Some("codex"), "⠋ herdr | Reply with ok | codex", "codex", &["codex"]);
        assert_eq!(agent_title(&p, "codex", "herdr"), "Reply with ok");
        let p = pane(Some("codex"), "01a25cb3-1304-7c22-af1d-6f99d1fc376f | herdr-app | codex", "codex", &["codex"]);
        assert_eq!(agent_title(&p, "codex", "herdr-app"), "");
        let p = pane(Some("codex"), "herdr-app | codex", "codex", &["codex"]);
        assert_eq!(agent_title(&p, "codex", "herdr-app"), "");
        let p = pane(Some("claude-code"), "2.1.314", "2.1.314", &["claude"]);
        assert_eq!(agent_title(&p, "claude-code", "repo"), "");
    }

    #[test]
    fn programs() {
        assert_eq!(program(&pane(None, "", "nvim", &["nvim", "src/auth.ts"])), "nvim › auth.ts");
        assert_eq!(program(&pane(None, "", "ssh", &["ssh", "-p", "22", "me@prod-01"])), "ssh › prod-01");
        assert_eq!(program(&pane(None, "", "cargo", &["cargo", "build", "--release"])), "cargo › build");
        assert_eq!(program(&pane(None, "", "zsh", &["-zsh"])), "");
    }

    #[test]
    fn agent_branches() {
        assert!(!keeps_branch(true, "Fix login", "upgrade-django-5.2"));
        assert!(keeps_branch(true, "Fix login", "MC-13675"));
        assert!(keeps_branch(true, "", "upgrade-django-5.2"));
        assert!(keeps_branch(false, "nvim › a.rs", "upgrade-django-5.2"));
    }

    #[test]
    fn names() {
        let tab = Tab {
            id: "t".into(),
            name: "1".into(),
            position: 1,
            active: true,
            panes: vec![pane(None, "", "nvim", &["nvim", "a.rs"])],
            incomplete: false,
        };
        let mut r = claude::Reader::default();
        assert_eq!(name(&tab, None, &mut r).unwrap(), "nvim › a.rs");
    }
}
