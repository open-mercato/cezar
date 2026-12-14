//! The shell's own update state (spec 2026-09-25-desktop-distribution § Shell auto-update).
//!
//! The shell used to check once per launch and install for the launch AFTER that, so the first
//! restart following a release only fetched it and the second one ran it. Now the check repeats
//! while the app runs, the update is put in place in the background, and the page offers a
//! "Restart now"; a quit and relaunch picks it up as well.

use std::sync::Mutex;
use std::time::Duration;

use crate::version_newer;

/// How often a running shell asks the manifest again. Shell releases are rare; this only has to
/// beat the next time the user would restart anyway.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

/// An update that is downloaded and ready. `deferred` carries what still has to be installed:
/// `None` where the plugin installs in place (macOS, Linux AppImage), the verified bytes on
/// Windows, whose installer exits the app and so runs only on a restart or a quit.
pub struct Ready<T> {
    pub version: String,
    pub deferred: Option<T>,
}

enum Stage<T> {
    Idle,
    /// A newer version is downloading; the one ready before it (if any) stays usable meanwhile
    /// and comes back if this fetch fails.
    Fetching { version: String, previous: Option<Ready<T>>, phase: Phase },
    Ready(Ready<T>),
}

/// Where a fetch is. Only `Installing` touches the installed app (macOS and Linux replace it in
/// place); a restart gave up waiting on a download marks it `Abandoned`, so it never installs.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Downloading,
    Installing,
    Abandoned,
}

/// The one update the shell is fetching or holding.
pub struct Pending<T> {
    stage: Mutex<Stage<T>>,
}

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self { stage: Mutex::new(Stage::Idle) }
    }
}

impl<T> Stage<T> {
    fn ready(&self) -> Option<&Ready<T>> {
        match self {
            Stage::Ready(ready) | Stage::Fetching { previous: Some(ready), .. } => Some(ready),
            _ => None,
        }
    }

    fn ready_mut(&mut self) -> Option<&mut Ready<T>> {
        match self {
            Stage::Ready(ready) | Stage::Fetching { previous: Some(ready), .. } => Some(ready),
            _ => None,
        }
    }
}

impl<T> Pending<T> {
    /// Claim the fetch of `found`. False while another fetch runs, or when the ready one is
    /// already that version or newer — a check every few hours must not download it again.
    pub fn begin(&self, found: &str) -> bool {
        let mut stage = self.stage.lock().unwrap();
        let claim = match &*stage {
            Stage::Idle => true,
            Stage::Fetching { .. } => false,
            Stage::Ready(ready) => version_newer(found, &ready.version),
        };
        if claim {
            let previous = match std::mem::replace(&mut *stage, Stage::Idle) {
                Stage::Ready(ready) => Some(ready),
                _ => None,
            };
            *stage = Stage::Fetching { version: found.to_owned(), previous, phase: Phase::Downloading };
        }
        claim
    }

    /// End the fetch `begin` claimed. A failed one puts back what was ready before it (or idle),
    /// so the next check tries again and nothing already fetched is lost.
    pub fn finish(&self, ok: bool, deferred: Option<T>) -> Option<String> {
        let mut stage = self.stage.lock().unwrap();
        if !matches!(&*stage, Stage::Fetching { .. }) {
            return None;
        }
        let Stage::Fetching { version, previous, .. } = std::mem::replace(&mut *stage, Stage::Idle) else {
            unreachable!("checked above")
        };
        if ok {
            *stage = Stage::Ready(Ready { version: version.clone(), deferred });
            Some(version)
        } else {
            *stage = previous.map_or(Stage::Idle, Stage::Ready);
            None
        }
    }

    /// The version a restart would start, once it is in place.
    pub fn ready_version(&self) -> Option<String> {
        self.stage.lock().unwrap().ready().map(|ready| ready.version.clone())
    }

    /// Whether a background fetch is under way, downloading or installing — a second install
    /// must not run beside it.
    pub fn is_fetching(&self) -> bool {
        matches!(&*self.stage.lock().unwrap(), Stage::Fetching { .. })
    }

    #[cfg(test)]
    fn phase(&self) -> Option<Phase> {
        match &*self.stage.lock().unwrap() {
            Stage::Fetching { phase, .. } => Some(*phase),
            _ => None,
        }
    }

    /// The download is verified; the fetch may now replace the app. False when a restart gave up
    /// on it meanwhile (`wait_for_fetch`) — the fetch must then not install.
    pub fn start_install(&self) -> bool {
        let mut stage = self.stage.lock().unwrap();
        match &mut *stage {
            Stage::Fetching { phase, .. } if *phase == Phase::Downloading => {
                *phase = Phase::Installing;
                true
            }
            _ => false,
        }
    }

    /// Wait for a background fetch to end, so a restart never lands while the plugin is
    /// replacing the app in place. A download is waited on for up to `limit`, then abandoned (it
    /// never installs afterwards); an install is short and always waited out. True when the
    /// fetch ended; false when it was abandoned mid-download.
    pub fn wait_for_fetch(&self, limit: Duration, poll: Duration) -> bool {
        let deadline = std::time::Instant::now() + limit;
        loop {
            {
                let mut stage = self.stage.lock().unwrap();
                match &mut *stage {
                    Stage::Fetching { phase, .. } if *phase == Phase::Downloading => {
                        if std::time::Instant::now() >= deadline {
                            *phase = Phase::Abandoned;
                            return false;
                        }
                    }
                    Stage::Fetching { phase: Phase::Abandoned, .. } => return false,
                    Stage::Fetching { .. } => {}
                    _ => return true,
                }
            }
            std::thread::sleep(poll);
        }
    }

    /// What is still to be installed (Windows), taken once — by the restart or by the quit.
    pub fn take_deferred(&self) -> Option<Ready<T>> {
        let mut stage = self.stage.lock().unwrap();
        let ready = stage.ready_mut()?;
        let deferred = ready.deferred.take()?;
        Some(Ready { version: ready.version.clone(), deferred: Some(deferred) })
    }
}

/// One managed install as the rule below needs it.
pub struct Install {
    pub version: String,
    pub active: bool,
    /// From the registry — not a linked checkout or a PR build.
    pub registry: bool,
}

/// Whether "Restart now" also brings the managed cezar to the channel's newer version, so one
/// restart picks up both. Only when the active install came from the registry (a linked checkout
/// stays linked) and is the newest the user has: a version they switched back to on purpose
/// (the Versions menu) is never replaced behind their back.
pub fn cli_rides_along(running: Option<&str>, available: Option<&str>, installed: &[Install]) -> bool {
    let (Some(running), Some(available)) = (running, available) else { return false };
    installed.iter().any(|install| install.active && install.registry)
        && version_newer(available, running)
        && !installed.iter().any(|install| version_newer(&install.version, running))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fetched_update_becomes_ready_once() {
        let pending: Pending<()> = Pending::default();
        assert!(pending.begin("0.1.19"));
        assert!(!pending.begin("0.1.19"), "a second check while fetching claims nothing");
        assert_eq!(pending.ready_version(), None);
        assert_eq!(pending.finish(true, None), Some("0.1.19".into()));
        assert_eq!(pending.ready_version(), Some("0.1.19".into()));
        assert!(!pending.begin("0.1.19"), "the ready version is not downloaded again");
        assert!(!pending.begin("0.1.18"));
    }

    #[test]
    fn a_newer_release_replaces_the_ready_one() {
        let pending: Pending<()> = Pending::default();
        pending.begin("0.1.19");
        pending.finish(true, None);
        assert!(pending.begin("0.1.20"));
        pending.finish(true, None);
        assert_eq!(pending.ready_version(), Some("0.1.20".into()));
    }

    #[test]
    fn a_failed_fetch_is_retried_on_the_next_check() {
        let pending: Pending<()> = Pending::default();
        pending.begin("0.1.19");
        assert_eq!(pending.finish(false, None), None);
        assert_eq!(pending.ready_version(), None);
        assert!(pending.begin("0.1.19"));
    }

    #[test]
    fn finish_without_a_claim_changes_nothing() {
        let pending: Pending<()> = Pending::default();
        assert_eq!(pending.finish(true, None), None);
        assert_eq!(pending.ready_version(), None);
        pending.begin("0.1.19");
        pending.finish(true, None);
        assert_eq!(pending.finish(false, None), None);
        assert_eq!(pending.ready_version(), Some("0.1.19".into()), "a stray finish keeps the ready update");
    }

    #[test]
    fn deferred_bytes_are_taken_once() {
        let pending: Pending<Vec<u8>> = Pending::default();
        pending.begin("0.1.19");
        pending.finish(true, Some(vec![1, 2, 3]));
        let taken = pending.take_deferred().expect("deferred install");
        assert_eq!(taken.version, "0.1.19");
        assert_eq!(taken.deferred, Some(vec![1, 2, 3]));
        assert!(pending.take_deferred().is_none(), "a restart and a quit never install twice");
    }

    #[test]
    fn an_in_place_install_has_nothing_deferred() {
        let pending: Pending<Vec<u8>> = Pending::default();
        pending.begin("0.1.19");
        pending.finish(true, None);
        assert!(pending.take_deferred().is_none());
        assert_eq!(pending.ready_version(), Some("0.1.19".into()));
    }

    #[test]
    fn a_failed_newer_fetch_keeps_the_ready_update() {
        let pending: Pending<Vec<u8>> = Pending::default();
        pending.begin("0.1.19");
        pending.finish(true, Some(vec![1]));
        assert!(pending.begin("0.1.20"));
        // Still usable while the newer one downloads.
        assert_eq!(pending.ready_version(), Some("0.1.19".into()));
        assert!(pending.is_fetching());
        assert_eq!(pending.finish(false, None), None);
        assert_eq!(pending.ready_version(), Some("0.1.19".into()));
        assert!(!pending.is_fetching());
        assert_eq!(pending.take_deferred().and_then(|ready| ready.deferred), Some(vec![1]));
    }

    #[test]
    fn held_bytes_are_installable_while_a_newer_fetch_runs() {
        let pending: Pending<Vec<u8>> = Pending::default();
        pending.begin("0.1.19");
        pending.finish(true, Some(vec![1]));
        pending.begin("0.1.20");
        let taken = pending.take_deferred().expect("the held installer");
        assert_eq!(taken.version, "0.1.19");
        assert!(pending.take_deferred().is_none());
    }

    #[test]
    fn a_fetch_in_flight_is_visible() {
        let pending: Pending<()> = Pending::default();
        assert!(!pending.is_fetching());
        pending.begin("0.1.19");
        assert!(pending.is_fetching(), "the failure page's restart must not start a second install");
        pending.finish(true, None);
        assert!(!pending.is_fetching());
    }

    #[test]
    fn a_restart_waits_for_the_fetch_in_flight() {
        let pending: std::sync::Arc<Pending<()>> = std::sync::Arc::new(Pending::default());
        pending.begin("0.1.19");
        pending.finish(true, None);
        pending.begin("0.1.20");
        let fetcher = pending.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            fetcher.finish(true, None);
        });
        assert!(pending.wait_for_fetch(Duration::from_secs(5), Duration::from_millis(5)));
        assert_eq!(pending.ready_version(), Some("0.1.20".into()), "the restart starts the newest ready one");
        worker.join().unwrap();
    }

    #[test]
    fn waiting_on_a_download_is_bounded_and_abandons_it() {
        let pending: Pending<()> = Pending::default();
        assert!(pending.wait_for_fetch(Duration::ZERO, Duration::from_millis(1)), "nothing in flight");
        pending.begin("0.1.19");
        assert!(!pending.wait_for_fetch(Duration::from_millis(20), Duration::from_millis(5)));
        assert_eq!(pending.phase(), Some(Phase::Abandoned));
        assert!(!pending.start_install(), "a download the restart gave up on never installs");
        assert!(pending.is_fetching(), "restart_app keeps its guard until the fetch ends");
        assert_eq!(pending.finish(false, None), None);
        assert!(!pending.is_fetching());
    }

    #[test]
    fn a_restart_past_the_cap_still_waits_for_an_install() {
        let pending: std::sync::Arc<Pending<()>> = std::sync::Arc::new(Pending::default());
        pending.begin("0.1.19");
        assert!(pending.start_install());
        assert!(pending.is_fetching());
        let fetcher = pending.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            fetcher.finish(true, None);
        });
        // The cap is already spent: an install is waited out regardless.
        assert!(pending.wait_for_fetch(Duration::ZERO, Duration::from_millis(5)));
        assert_eq!(pending.ready_version(), Some("0.1.19".into()));
        worker.join().unwrap();
    }

    #[test]
    fn an_install_starts_only_from_a_download() {
        let pending: Pending<()> = Pending::default();
        assert!(!pending.start_install());
        pending.begin("0.1.19");
        assert!(pending.start_install());
        assert!(!pending.start_install());
    }

    fn install(version: &str, active: bool, registry: bool) -> Install {
        Install { version: version.into(), active, registry }
    }

    #[test]
    fn the_cli_update_rides_along_only_on_the_newest_install() {
        let installed = vec![install("0.20.0", true, true), install("0.19.2", false, true)];
        assert!(cli_rides_along(Some("0.20.0"), Some("0.21.0"), &installed));
        assert!(!cli_rides_along(Some("0.21.0"), Some("0.21.0"), &installed));
        assert!(!cli_rides_along(Some("0.20.0"), None, &installed));
        assert!(!cli_rides_along(None, Some("0.21.0"), &installed));
        // Switched back to an older version on purpose: left alone.
        let pinned = vec![install("0.20.0", false, true), install("0.19.2", true, true)];
        assert!(!cli_rides_along(Some("0.19.2"), Some("0.21.0"), &pinned));
    }

    #[test]
    fn a_linked_checkout_is_never_replaced() {
        // A linked checkout's `-dev` reads as an OLDER version than the channel's, so only the
        // registry check keeps it linked.
        let linked = vec![install("0.20.0-dev", true, false), install("0.19.2", false, true)];
        assert!(!cli_rides_along(Some("0.20.0-dev"), Some("0.21.0"), &linked));
        assert!(!cli_rides_along(Some("0.20.0"), Some("0.21.0"), &[]), "no active install, nothing to replace");
    }
}
