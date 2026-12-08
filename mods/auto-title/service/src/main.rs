//! Auto Title for the Herdr desktop app: names each tab from what it is doing.
//!
//!   herdr-auto-title run         the poll loop (what launchd starts)
//!   herdr-auto-title once        one poll, printing the name each tab would get
//!   herdr-auto-title install     copy this binary into place and start it at login
//!   herdr-auto-title uninstall   stop it and remove everything it wrote
//!   herdr-auto-title status      {"installed", "running", "version"} as JSON
//!
//! Ported in spirit from kryptamine/herdr-auto-title (MIT), desktop mode only.

mod claude;
mod git;
mod labels;
mod model;
mod resolve;
mod rpc;
mod service;

use labels::{Labels, log};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How often the window is read while it is open. One rename per tab per poll
/// at most, so this is also how fast a name follows its tab. Slow on purpose:
/// until a new tab is named, tabs-copy shows its program or agent topic itself.
const POLL: Duration = Duration::from_secs(10);
/// How often the socket is tried while the app is closed.
const IDLE_POLL: Duration = Duration::from_secs(30);
/// The log is cut back to nothing past this size (checked hourly).
const MAX_LOG: u64 = 1 << 20;

/// UTC time as `2026-12-08T10:59:51Z`, for log lines.
pub fn now() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

struct App {
    labels: Labels,
    claude: claude::Reader,
    /// The pane each tab last had focused: the app reports focus only for the
    /// tab on screen, and a tab keeps its name when it is switched away from.
    focused: HashMap<String, String>,
}

impl App {
    fn poll(&mut self, dry_run: bool) -> Result<(), String> {
        let snap = model::read()?;
        self.claude.begin_poll();
        if let Some(f) = &snap.focused_pane
            && let Some(tab) = snap.tabs.iter().find(|t| t.active && t.panes.iter().any(|p| &p.id == f))
        {
            self.focused.insert(tab.id.clone(), f.clone());
        }
        self.focused.retain(|id, _| snap.tabs.iter().any(|t| &t.id == id));
        if !dry_run {
            self.labels.prune(&snap.tabs);
        }

        for tab in &snap.tabs {
            if tab.panes.is_empty() || tab.incomplete {
                continue;
            }
            let focused = self.focused.get(&tab.id).map(String::as_str);
            let Some(desired) = resolve::name(tab, focused, &mut self.claude) else { continue };
            if dry_run {
                println!("{:>3} {:<40} -> {desired}", tab.position, tab.name);
                continue;
            }
            if !self.labels.may_name(tab, &desired) {
                continue;
            }
            if tab.name == desired {
                self.labels.applied(&tab.id, &desired);
                continue;
            }
            let request = serde_json::json!({ "do": "tab.rename", "args": { "id": tab.id, "name": desired } });
            match rpc::app(request) {
                Ok(_) => {
                    log(&format!("tab {} renamed {:?} -> {desired:?}", tab.id, tab.name));
                    self.labels.applied(&tab.id, &desired);
                }
                Err(e) if e.starts_with("no tab ") => {}
                Err(e) => log(&format!("tab {} rename failed: {e}", tab.id)),
            }
        }
        if !dry_run {
            self.labels.save();
        }
        Ok(())
    }
}

fn new_app() -> App {
    let _ = fs::create_dir_all(service::data_dir());
    App {
        labels: Labels::load(service::data_dir().join("labels.json")),
        claude: claude::Reader::default(),
        focused: HashMap::new(),
    }
}

fn trim_log() {
    let path = service::log_file();
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_LOG)
        && let Ok(f) = OpenOptions::new().write(true).open(&path)
    {
        let _ = f.set_len(0);
    }
}

fn run() -> Result<(), String> {
    // One instance at a time: two would each take the other's renames for the user's.
    let _ = fs::create_dir_all(service::data_dir());
    let lock = File::create(service::data_dir().join("run.lock")).map_err(|e| e.to_string())?;
    if lock.try_lock().is_err() {
        return Err("another herdr-auto-title is running".into());
    }
    log(&format!("starting herdr-auto-title {}", env!("CARGO_PKG_VERSION")));
    let mut app = new_app();
    let mut failing = 0u32;
    let mut trimmed = Instant::now() - Duration::from_secs(3600);
    loop {
        if trimmed.elapsed() >= Duration::from_secs(3600) {
            trim_log();
            trimmed = Instant::now();
        }
        let wait = match app.poll(false) {
            Ok(()) => {
                if failing > 0 {
                    log(&format!("window back after {failing} failed polls"));
                }
                failing = 0;
                POLL
            }
            Err(e) => {
                failing += 1;
                // The first failure, then only as the run of them doubles.
                if failing.is_power_of_two() {
                    log(&format!("poll failed ({failing}): {e}"));
                }
                IDLE_POLL
            }
        };
        std::thread::sleep(wait);
    }
}

fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_default();
    let result = match cmd.as_str() {
        "run" => run(),
        "once" => new_app().poll(true),
        "install" => service::install().map(|changed| {
            let mut s = service::status();
            s["changed"] = changed.into();
            println!("{s}");
        }),
        "uninstall" => service::uninstall().map(|()| println!("{}", service::status())),
        "status" => {
            println!("{}", service::status());
            Ok(())
        }
        _ => Err("usage: herdr-auto-title run | once | install | uninstall | status".into()),
    };
    if let Err(e) = result {
        eprintln!("herdr-auto-title: {e}");
        std::process::exit(1);
    }
}
