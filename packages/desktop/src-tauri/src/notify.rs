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
fn request_id(seq: u64, path: Option<&str>) -> String {
    match path {
        Some(path) => format!("cezar-{seq} {path}"),
        None => format!("cezar-{seq}"),
    }
}

fn path_of(identifier: &str) -> Option<&str> {
    identifier.split_once(' ').map(|(_, path)| path).filter(|path| manager_id(path).is_some())
}

/// Whether this shell can post as Cezar: `UNUserNotificationCenter` needs an app bundle, and a
/// bare `cargo run` binary has none (it raises instead).
pub fn available() -> bool {
    cfg!(target_os = "macos") && std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains(".app/Contents/MacOS/"))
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
pub use native::start;

#[cfg(target_os = "macos")]
mod native {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread};
    use objc2_foundation::{NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::{AppHandle, Manager};

    use super::{path_of, request_id, Request};
    use crate::Shell;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static SEQ: AtomicU64 = AtomicU64::new(0);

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
        if !super::available() || APP.set(app.clone()).is_err() {
            return;
        }
        let delegate: Retained<Delegate> = unsafe { msg_send![super(Delegate::alloc().set_ivars(())), init] };
        UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center holds its delegate weakly; this one lives as long as the app.
        std::mem::forget(delegate);
    }

    pub fn post(request: Request) {
        let Some(app) = APP.get() else { return };
        let _ = app.run_on_main_thread(move || {
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(&request.title));
            content.setBody(&NSString::from_str(&request.body));
            let identifier = request_id(SEQ.fetch_add(1, Ordering::SeqCst), request.path.as_deref());
            let pending = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&identifier), &content, None);
            // macOS asks the user once, on the first notification; later calls answer at once.
            let granted = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
                if granted.as_bool() {
                    UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&pending, None);
                }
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
        let Some(script) = path.and_then(super::manager_id).and_then(crate::notch::open_manager_script) else { return };
        let port = app.state::<Arc<Shell>>().port.load(Ordering::SeqCst);
        if main.url().is_ok_and(|url| url.scheme() == "http" && crate::is_own_origin(&url, port)) {
            let _ = main.eval(script);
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
        assert_eq!(path_of(&request_id(3, Some("/manager/abc-1"))), Some("/manager/abc-1"));
        assert_eq!(path_of(&request_id(4, None)), None);
        assert_eq!(path_of("cezar-5 /settings"), None);
    }

    #[test]
    fn consumes_marker_lines_and_nothing_else() {
        assert!(consume(&format!("{MARKER}garbage")));
        assert!(!consume("an ordinary log line"));
    }
}
