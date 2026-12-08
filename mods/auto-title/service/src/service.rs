//! The launchd agent that runs the service at login: `install` copies this
//! binary to Application Support and loads the agent, `uninstall` unloads it and
//! removes everything it wrote, `status` says which of that is in place.

use crate::rpc::home;
use serde_json::json;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::PathBuf;
use std::process::Command;

pub const LABEL: &str = "local.herdr-app.auto-title";

pub fn data_dir() -> PathBuf {
    home().join("Library/Application Support/herdr-app-auto-title")
}

fn binary() -> PathBuf {
    data_dir().join("herdr-auto-title")
}

fn plist() -> PathBuf {
    home().join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
}

pub fn log_file() -> PathBuf {
    home().join("Library/Logs/herdr-app-auto-title.log")
}

fn domain() -> String {
    let uid = fs::metadata(home()).map(|m| m.uid()).unwrap_or(501);
    format!("gui/{uid}")
}

fn launchctl(args: &[&str]) -> (bool, String) {
    match Command::new("launchctl").args(args).output() {
        Ok(o) => (
            o.status.success(),
            format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)),
        ),
        Err(e) => (false, e.to_string()),
    }
}

fn running() -> bool {
    let (ok, out) = launchctl(&["print", &format!("{}/{LABEL}", domain())]);
    ok && out.contains("state = running")
}

fn plist_text() -> String {
    let esc = |p: PathBuf| p.display().to_string().replace('&', "&amp;").replace('<', "&lt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{}</string>
		<string>run</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>{}</string>
	<key>StandardErrorPath</key>
	<string>{}</string>
</dict>
</plist>
"#,
        esc(binary()),
        esc(log_file()),
        esc(log_file())
    )
}

pub fn status() -> serde_json::Value {
    json!({
        "installed": binary().is_file() && plist().is_file(),
        "running": running(),
        "version": env!("CARGO_PKG_VERSION"),
    })
}

/// Puts this binary in place and (re)starts the agent. Does nothing when the
/// same binary already runs, so it is safe to call on every start.
pub fn install() -> Result<bool, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let mine = fs::read(&me).map_err(|e| e.to_string())?;
    let same_binary = fs::read(binary()).is_ok_and(|b| b == mine);
    let same_plist = fs::read_to_string(plist()).is_ok_and(|p| p == plist_text());
    if same_binary && same_plist && running() {
        return Ok(false);
    }
    fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
    // Written beside and renamed over, so a running copy is never truncated.
    let tmp = data_dir().join("herdr-auto-title.new");
    fs::write(&tmp, &mine).map_err(|e| e.to_string())?;
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    fs::rename(&tmp, binary()).map_err(|e| e.to_string())?;
    // The binary was called `auto-title` before 0.1.1.
    let _ = fs::remove_file(data_dir().join("auto-title"));
    if let Some(dir) = plist().parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(plist(), plist_text()).map_err(|e| e.to_string())?;

    let target = format!("{}/{LABEL}", domain());
    launchctl(&["bootout", &target]);
    let plist_path = plist().display().to_string();
    let (ok, out) = launchctl(&["bootstrap", &domain(), &plist_path]);
    if !ok {
        return Err(format!("launchctl bootstrap: {}", out.trim()));
    }
    Ok(true)
}

/// Stops the agent and removes the binary, its state, the plist and the log.
pub fn uninstall() -> Result<(), String> {
    launchctl(&["bootout", &format!("{}/{LABEL}", domain())]);
    for file in [plist(), log_file()] {
        if file.exists() {
            fs::remove_file(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        }
    }
    if data_dir().exists() {
        fs::remove_dir_all(data_dir()).map_err(|e| e.to_string())?;
    }
    Ok(())
}
