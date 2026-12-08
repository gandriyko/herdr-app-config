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
        let key_ok = !key.is_empty()
            && key.len() <= 10
            && key.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
            && key.chars().all(|c| c.is_ascii_alphanumeric());
        if key_ok && !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
            return format!("{}-{num}", key.to_ascii_uppercase());
        }
    }
    branch.rsplit('/').next().unwrap_or(branch).to_string()
}

#[cfg(test)]
mod tests {
    use super::short;

    #[test]
    fn ticket_keys() {
        assert_eq!(short("bugfix-asa-cpanel-uapi-mc-13675"), "MC-13675");
        assert_eq!(short("feature/MC-13200"), "MC-13200");
        assert_eq!(short("feature/login-page"), "login-page");
        assert_eq!(short("fix-2"), "FIX-2");
    }
}
