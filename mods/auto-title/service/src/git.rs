//! The branch a folder has checked out, read from the files git keeps (no git
//! process): `.git/HEAD`, or a worktree's `gitdir:` file.

use std::fs;
use std::path::{Path, PathBuf};

/// The git dir for `dir` and the common dir it shares with other worktrees.
fn git_dirs(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut cur = Some(dir);
    while let Some(d) = cur {
        let dot = d.join(".git");
        if dot.is_dir() {
            return Some((dot.clone(), dot));
        }
        if let Ok(text) = fs::read_to_string(&dot) {
            let gitdir = text.strip_prefix("gitdir:")?.trim();
            let gitdir = d.join(gitdir);
            let common = fs::read_to_string(gitdir.join("commondir"))
                .map(|c| gitdir.join(c.trim()))
                .unwrap_or_else(|_| gitdir.clone());
            return Some((gitdir, common));
        }
        cur = d.parent();
    }
    None
}

/// The branch checked out in `dir`, or None when detached, outside a repo or
/// on the repo's default branch (origin/HEAD, else main or master).
pub fn branch(dir: &str) -> Option<String> {
    if dir.is_empty() {
        return None;
    }
    let (gitdir, common) = git_dirs(Path::new(dir))?;
    let head = fs::read_to_string(gitdir.join("HEAD")).ok()?;
    let branch = head.trim().strip_prefix("ref: refs/heads/")?.to_string();
    let default = fs::read_to_string(common.join("refs/remotes/origin/HEAD"))
        .ok()
        .and_then(|t| t.trim().strip_prefix("ref: refs/remotes/origin/").map(str::to_string));
    let is_default = match default {
        Some(d) => d == branch,
        None => branch == "main" || branch == "master",
    };
    (!is_default).then_some(branch)
}

/// A branch cut to what identifies it: the last ticket key in it
/// (`bugfix-cpanel-mc-13675` → `MC-13675`), else the name itself.
pub fn short(branch: &str) -> String {
    let parts: Vec<&str> = branch.split(['-', '_', '/']).collect();
    for i in (1..parts.len()).rev() {
        let (key, num) = (parts[i - 1], parts[i]);
        if key_pair(key, num) {
            return format!("{}-{num}", key.to_ascii_uppercase());
        }
    }
    branch.rsplit('/').next().unwrap_or(branch).to_string()
}

fn key_pair(key: &str, num: &str) -> bool {
    !key.is_empty()
        && key.len() <= 10
        && key.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && key.chars().all(|c| c.is_ascii_alphanumeric())
        && !num.is_empty()
        && num.chars().all(|c| c.is_ascii_digit())
}

/// Whether a text starts with a ticket key (`DA-20743 Fix links`, `DA-20743:`).
pub fn starts_with_key(text: &str) -> bool {
    let word = text.split_whitespace().next().unwrap_or("");
    let word = word.trim_end_matches(|c: char| !c.is_ascii_alphanumeric());
    word.split_once('-').is_some_and(|(k, n)| key_pair(k, n))
}

#[cfg(test)]
mod tests {
    use super::{short, starts_with_key};

    #[test]
    fn keyed_texts() {
        assert!(starts_with_key("DA-20743 Comsigntrust invoice link"));
        assert!(starts_with_key("DA-20743: fix"));
        assert!(!starts_with_key("Fix DA-20743"));
        assert!(!starts_with_key("login-page"));
    }

    #[test]
    fn ticket_keys() {
        assert_eq!(short("bugfix-asa-cpanel-uapi-mc-13675"), "MC-13675");
        assert_eq!(short("feature/MC-13200"), "MC-13200");
        assert_eq!(short("feature/login-page"), "login-page");
        assert_eq!(short("fix-2"), "FIX-2");
    }
}
