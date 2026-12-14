//! Manager notifications posted as Cezar. cezar's own fallback, `osascript display notification`,
//! belongs to Script Editor: a click opened Script Editor's file dialog instead of cezar. In the
//! app bundle the sidecar gets `CEZ_DESKTOP_NOTIFY=1` and prints `MARKER` + JSON on stdout
//! instead; this posts it through `UNUserNotificationCenter`, and a click opens the chat it names.

use serde::Deserialize;

/// Must match `DESKTOP_NOTIFY_MARKER` in `packages/cezar/src/managers/system-notify.ts`.
pub const MARKER: &str = "__CEZ_NOTIFY__ ";
const TITLE_CAP: usize = 256;
const BODY_CAP: usize = 1024;

#[derive(Debug, PartialEq, Deserialize)]
pub struct Request {
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub path: Option<String>,
}

/// A marker line's notification; `None` for every other line.
pub fn parse_line(line: &str) -> Option<Request> {
    let mut request: Request = serde_json::from_str(line.strip_prefix(MARKER)?).ok()?;
    request.title = request.title.chars().take(TITLE_CAP).collect();
    request.body = request.body.chars().take(BODY_CAP).collect();
    request.path = request.path.filter(|path| manager_id(path).is_some());
    Some(request)
}

/// The id in `/manager/<id>`, the only page a notification opens.
pub fn manager_id(path: &str) -> Option<&str> {
    let id = path.strip_prefix("/manager/")?;
    let valid = !id.is_empty() && id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    valid.then_some(id)
}

/// The request identifier carries the page, so a click after a shell restart still knows it.
/// `launch` keeps ids unique across restarts: macOS replaces a delivered notification that
/// shares an id, which would drop an unread one from the previous session.
fn request_id(launch: u64, seq: u64, path: Option<&str>) -> String {
    match path {
        Some(path) => format!("cezar-{launch}-{seq} {path}"),
        None => format!("cezar-{launch}-{seq}"),
    }
}

fn path_of(identifier: &str) -> Option<&str> {
    identifier.split_once(' ').map(|(_, path)| path).filter(|path| manager_id(path).is_some())
}

/// `UNUserNotificationCenter` needs an app bundle; a bare `cargo run` binary has none (it raises).
fn bundled() -> bool {
    cfg!(target_os = "macos") && std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains(".app/Contents/MacOS/"))
}

/// Whether the sidecar should hand its notifications here (`CEZ_DESKTOP_NOTIFY=1`). Not when the
/// user denied Cezar notifications: cezar then keeps its own notifier rather than lose them.
pub fn available() -> bool {
    #[cfg(target_os = "macos")]
    {
        bundled() && !native::denied()
    }
    #[cfg(not(target_os = "macos"))]
    {
        bundled()
    }
}

/// True when the sidecar line was a notification: it is posted here and kept out of the log.
pub fn consume(line: &str) -> bool {
    if !line.starts_with(MARKER) {
        return false;
    }
    #[cfg(target_os = "macos")]
    if let Some(request) = parse_line(line) {
        native::post(request);
    }
    true
}

#[cfg(target_os = "macos")]
pub use native::{cockpit_loaded, start};

#[cfg(target_os = "macos")]
mod native {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Condvar, Mutex, OnceLock};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread};
    use objc2_foundation::{NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::{AppHandle, Manager, WebviewWindow};

    use super::{path_of, request_id, Request};
    use crate::Shell;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static SEQ: AtomicU64 = AtomicU64::new(0);
    static LAUNCH: OnceLock<u64> = OnceLock::new();
    static DENIED: AtomicBool = AtomicBool::new(false);
    /// Set once the first settings answer arrived, so a sidecar spawn can wait for it briefly.
    static SETTLED: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
    /// A clicked chat waiting for the cockpit: a click that launched the app lands on the splash.
    static PENDING: Mutex<Option<String>> = Mutex::new(None);
    const SETTINGS_WAIT: Duration = Duration::from_secs(1);

    fn log(text: &str) {
        crate::persist_sidecar_line(&format!("--- notifications: {text}"));
    }

    fn settle(denied: bool) {
        DENIED.store(denied, Ordering::SeqCst);
        let (lock, wake) = &SETTLED;
        *lock.lock().unwrap() = true;
        wake.notify_all();
    }

    /// Never called on the main thread (the supervisor spawns the sidecar), so it may wait.
    pub fn denied() -> bool {
        if APP.get().is_some() {
            let (lock, wake) = &SETTLED;
            let guard = lock.lock().unwrap();
            let _ = wake.wait_timeout_while(guard, SETTINGS_WAIT, |settled| !*settled);
        }
        DENIED.load(Ordering::SeqCst)
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "CezarNotificationDelegate"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// Shown even while Cezar is in front: the server only raises what the chat has not seen.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification, handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                handler.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, handler: &DynBlock<dyn Fn()>) {
                let identifier = response.notification().request().identifier().to_string();
                let path = path_of(&identifier).map(str::to_owned);
                if let Some(app) = APP.get() {
                    let app_for_main = app.clone();
                    let _ = app.run_on_main_thread(move || open(&app_for_main, path.as_deref()));
                }
                handler.call(());
            }
        }
    );

    /// Installs the click handler. Called once, from setup; asks no permission until a post.
    pub fn start(app: &AppHandle) {
        if !super::bundled() || APP.set(app.clone()).is_err() {
            return;
        }
        let _ = LAUNCH.set(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64));
        let delegate: Retained<Delegate> = unsafe { msg_send![super(Delegate::alloc().set_ivars(())), init] };
        UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center holds its delegate weakly; this one lives as long as the app.
        std::mem::forget(delegate);
        let answered = RcBlock::new(|settings: std::ptr::NonNull<UNNotificationSettings>| {
            let denied = unsafe { settings.as_ref() }.authorizationStatus() == UNAuthorizationStatus::Denied;
            if denied {
                log("Cezar may not post notifications (System Settings → Notifications); cezar keeps its own notifier");
            }
            settle(denied);
        });
        UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&answered);
    }

    pub fn post(request: Request) {
        let Some(app) = APP.get() else { return };
        let _ = app.run_on_main_thread(move || {
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(&request.title));
            content.setBody(&NSString::from_str(&request.body));
            let identifier = request_id(LAUNCH.get().copied().unwrap_or(0), SEQ.fetch_add(1, Ordering::SeqCst), request.path.as_deref());
            let pending = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&identifier), &content, None);
            // macOS asks the user once, on the first notification; later calls answer at once.
            let granted = RcBlock::new(move |granted: Bool, error: *mut NSError| {
                if let Some(error) = unsafe { error.as_ref() } {
                    log(&format!("permission request failed: {}", error.localizedDescription()));
                }
                if !granted.as_bool() {
                    // This one is lost; the next sidecar start falls back to cezar's own notifier.
                    DENIED.store(true, Ordering::SeqCst);
                    log("permission denied; dropped one notification, cezar's own notifier takes over after a restart");
                    return;
                }
                let added = RcBlock::new(|error: *mut NSError| {
                    if let Some(error) = unsafe { error.as_ref() } {
                        log(&format!("could not post: {}", error.localizedDescription()));
                    }
                });
                UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&pending, Some(&added));
            });
            UNUserNotificationCenter::currentNotificationCenter()
                .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &granted);
        });
    }

    fn open(app: &AppHandle, path: Option<&str>) {
        let Some(main) = app.get_webview_window("main") else { return };
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        let Some(path) = path else { return };
        let port = app.state::<Arc<Shell>>().port.load(Ordering::SeqCst);
        if main.url().is_ok_and(|url| url.scheme() == "http" && crate::is_own_origin(&url, port)) {
            navigate(&main, path);
        } else {
            // The splash, or a sidecar still booting: `cockpit_loaded` finishes the click.
            *PENDING.lock().unwrap() = Some(path.to_owned());
        }
    }

    /// The main window finished loading the cockpit: open a chat a click asked for meanwhile.
    pub fn cockpit_loaded(window: &WebviewWindow) {
        let pending = PENDING.lock().unwrap().take();
        if let Some(path) = pending {
            navigate(window, &path);
        }
    }

    fn navigate(window: &WebviewWindow, path: &str) {
        if let Some(script) = super::manager_id(path).and_then(crate::notch::open_manager_script) {
            let _ = window.eval(script);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_marker_lines() {
        assert_eq!(parse_line("cezar listening on 127.0.0.1"), None);
        assert_eq!(parse_line(&format!("{MARKER}not json")), None);
        assert_eq!(
            parse_line(&format!(r#"{MARKER}{{"title":"Synthetic","body":"two\nlines","path":"/manager/abc-1"}}"#)),
            Some(Request { title: "Synthetic".into(), body: "two\nlines".into(), path: Some("/manager/abc-1".into()) })
        );
    }

    #[test]
    fn drops_a_path_that_is_not_a_manager_chat() {
        for path in ["/settings", "/manager/../x", "/manager/", "https://example.com/manager/a", "/manager/A"] {
            let line = format!(r#"{MARKER}{{"title":"t","body":"b","path":{path:?}}}"#);
            assert_eq!(parse_line(&line).unwrap().path, None, "{path}");
        }
    }

    #[test]
    fn caps_the_text() {
        let line = format!(r#"{MARKER}{{"title":"{}","body":"{}"}}"#, "t".repeat(1000), "b".repeat(5000));
        let request = parse_line(&line).unwrap();
        assert_eq!((request.title.len(), request.body.len()), (TITLE_CAP, BODY_CAP));
    }

    #[test]
    fn the_request_id_carries_the_page() {
        assert_eq!(path_of(&request_id(1_765_000_000_000, 3, Some("/manager/abc-1"))), Some("/manager/abc-1"));
        assert_eq!(path_of(&request_id(1_765_000_000_000, 4, None)), None);
        assert_ne!(request_id(1, 0, Some("/manager/a")), request_id(2, 0, Some("/manager/a")), "a restart must not reuse ids");
        assert_eq!(path_of("cezar-5 /settings"), None);
    }

    #[test]
    fn consumes_marker_lines_and_nothing_else() {
        assert!(consume(&format!("{MARKER}garbage")));
        assert!(!consume("an ordinary log line"));
    }

    /// The same file cezar's `system-notify.test.ts` reads: drift on either side fails a suite.
    #[test]
    fn agrees_with_cezar_on_the_contract() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../fixtures/notify-contract.json")).unwrap();
        for entry in contract["lines"].as_array().unwrap() {
            let expected = Request {
                title: entry["title"].as_str().unwrap().into(),
                body: entry["body"].as_str().unwrap().into(),
                path: entry["path"].as_str().map(Into::into),
            };
            assert_eq!(parse_line(entry["line"].as_str().unwrap()), Some(expected));
        }
        for id in contract["managerIds"]["valid"].as_array().unwrap() {
            let id = id.as_str().unwrap();
            assert_eq!(manager_id(&format!("/manager/{id}")), Some(id));
        }
        for id in contract["managerIds"]["invalid"].as_array().unwrap() {
            assert_eq!(manager_id(&format!("/manager/{}", id.as_str().unwrap())), None, "{id}");
        }
    }
}
