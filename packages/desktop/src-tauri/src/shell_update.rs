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
    Fetching(String),
    Ready(Ready<T>),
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

impl<T> Pending<T> {
    /// Claim the fetch of `found`. False while another fetch runs, or when the ready one is
    /// already that version or newer — a check every few hours must not download it again.
    pub fn begin(&self, found: &str) -> bool {
        let mut stage = self.stage.lock().unwrap();
        let claim = match &*stage {
            Stage::Idle => true,
            Stage::Fetching(_) => false,
            Stage::Ready(ready) => version_newer(found, &ready.version),
        };
        if claim {
            *stage = Stage::Fetching(found.to_owned());
        }
        claim
    }

    /// End the fetch `begin` claimed. A failed one (`deferred` unused, `ok` false) goes back to
    /// idle, so the next check tries again; nothing ready before it is lost, because `begin`
    /// only claims over a ready update for a newer version, which then replaces it.
    pub fn finish(&self, ok: bool, deferred: Option<T>) -> Option<String> {
        let mut stage = self.stage.lock().unwrap();
        let Stage::Fetching(version) = &*stage else { return None };
        let version = version.clone();
        *stage = if ok { Stage::Ready(Ready { version: version.clone(), deferred }) } else { Stage::Idle };
        ok.then_some(version)
    }

    /// The version a restart would start, once it is in place.
    pub fn ready_version(&self) -> Option<String> {
        match &*self.stage.lock().unwrap() {
            Stage::Ready(ready) => Some(ready.version.clone()),
            _ => None,
        }
    }

    /// What is still to be installed (Windows), taken once — by the restart or by the quit.
    pub fn take_deferred(&self) -> Option<Ready<T>> {
        let mut stage = self.stage.lock().unwrap();
        match &mut *stage {
            Stage::Ready(ready) if ready.deferred.is_some() => {
                Some(Ready { version: ready.version.clone(), deferred: ready.deferred.take() })
            }
            _ => None,
        }
    }
}

/// Whether "Restart now" also brings the managed cezar to the channel's newer version, so one
/// restart picks up both. Only when the user runs the newest install they have: a version they
/// switched back to on purpose (the Versions menu) is never replaced behind their back.
pub fn cli_rides_along(running: Option<&str>, available: Option<&str>, installed: &[String]) -> bool {
    let (Some(running), Some(available)) = (running, available) else { return false };
    version_newer(available, running) && !installed.iter().any(|version| version_newer(version, running))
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
    fn the_cli_update_rides_along_only_on_the_newest_install() {
        let installed = vec!["0.20.0".to_string(), "0.19.2".to_string()];
        assert!(cli_rides_along(Some("0.20.0"), Some("0.21.0"), &installed));
        // Switched back to an older version on purpose: left alone.
        assert!(!cli_rides_along(Some("0.19.2"), Some("0.21.0"), &installed));
        assert!(!cli_rides_along(Some("0.21.0"), Some("0.21.0"), &installed));
        assert!(!cli_rides_along(Some("0.20.0"), None, &installed));
        assert!(!cli_rides_along(None, Some("0.21.0"), &installed));
        // A checkout's `-dev` reads as its release, so a linked build is not "older".
        assert!(!cli_rides_along(Some("0.21.0-dev"), Some("0.21.0"), &installed));
    }
}
