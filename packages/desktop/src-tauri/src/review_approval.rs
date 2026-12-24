use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::{
    fmt::Write as _,
    io::{Read, Write},
    net::TcpStream,
    sync::Arc,
    time::Duration,
};

use tauri::{
    ipc::{CapabilityBuilder, CommandScope},
    AppHandle, Manager, State, WebviewWindow,
};

use super::Shell;

const UNVERIFIED: &str = "This review session could not be verified.";

#[derive(Clone)]
pub(super) struct Session {
    port: u16,
    pub(super) secret: String,
}

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub(super) struct ReviewPort {
    port: u16,
}

impl Session {
    pub(super) fn grant(&self, app: &AppHandle) -> tauri::Result<()> {
        app.add_capability(
            CapabilityBuilder::new(format!("review-receipt-{}", self.port))
                .local(false)
                .remote(format!("http://127.0.0.1:{}/*", self.port))
                .window("main")
                .permission_scoped(
                    "allow-review-receipt",
                    vec![ReviewPort { port: self.port }],
                    vec![],
                ),
        )
    }

    pub(super) fn new(port: u16) -> Option<Self> {
        Some(Self {
            port,
            secret: nonce()?,
        })
    }

    /// The listener must prove it received the launch secret before a webview there gets IPC.
    pub(super) fn verified_listener(&self) -> bool {
        self.listener_proof() == Some(true)
    }

    fn listener_proof(&self) -> Option<bool> {
        let address = ([127, 0, 0, 1], self.port).into();
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(500)).ok()?;
        stream
            .set_read_timeout(Some(Duration::from_millis(1500)))
            .ok()?;
        stream
            .set_write_timeout(Some(Duration::from_millis(500)))
            .ok()?;
        let challenge = nonce()?;
        write!(stream, "GET /api/v1/health HTTP/1.0\r\nHost: 127.0.0.1\r\nX-Cezar-Desktop-Challenge: {challenge}\r\nConnection: close\r\n\r\n").ok()?;
        let mut response = Vec::new();
        let _ = stream.take(32 * 1024).read_to_end(&mut response);
        let text = std::str::from_utf8(&response).ok()?;
        let (headers, _) = text.split_once("\r\n\r\n")?;
        let proof = headers
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find_map(|(name, value)| {
                name.eq_ignore_ascii_case("x-cezar-desktop-proof")
                    .then(|| value.trim())
            })?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, self.secret.as_bytes());
        let signed = hmac::sign(&key, challenge.as_bytes());
        Some(proof == hex(signed.as_ref()))
    }
}

fn hex(bytes: &[u8]) -> String {
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(result, "{byte:02x}");
    }
    result
}

fn nonce() -> Option<String> {
    let mut bytes = [0; 32];
    SystemRandom::new().fill(&mut bytes).ok()?;
    Some(hex(&bytes))
}

fn review_receipt_path(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    // Card ids may carry `/` and `:` (a task's question), so the cockpit percent-encodes them.
    // An escape keeps one segment; only an escaped dot could act as a path step, so it is refused.
    let safe_id = |id: &str| {
        let bytes = id.as_bytes();
        let mut index = 0;
        while index < bytes.len() {
            let c = bytes[index];
            if c == b'%' {
                let escaped = bytes.get(index + 1..index + 3);
                let Some(value) = escaped
                    .filter(|hex| hex.iter().all(u8::is_ascii_hexdigit))
                    .and_then(|hex| std::str::from_utf8(hex).ok())
                    .and_then(|hex| u8::from_str_radix(hex, 16).ok())
                else {
                    return false;
                };
                if value == b'.' || value == b'%' {
                    return false;
                }
                index += 3;
            } else if c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.') {
                index += 1;
            } else {
                return false;
            }
        }
        !id.is_empty() && id != "." && id != ".."
    };
    let number = |value: &str| {
        value.bytes().all(|c| c.is_ascii_digit())
            && value.parse::<u64>().is_ok_and(|value| value > 0)
    };
    match parts.as_slice() {
        ["", "api", "v1", "workspace", "managers", manager, "review-receipts", message] => {
            safe_id(manager) && safe_id(message)
        }
        ["", "api", "v1", "workspace", "managers", manager, "goals", goal, "review-receipts", message] => {
            safe_id(manager) && safe_id(goal) && safe_id(message)
        }
        // A cockpit Propose merge (#2984): under automatic merges it merges like an approval.
        ["", "api", "v1", "workspace", "managers", manager, "actions"] => safe_id(manager),
        ["", "api", "v1", "workspace", "managers", manager, "actions", action, "decision"] => {
            safe_id(manager) && safe_id(action)
        }
        ["", "api", "v1", "p", project, "runs", run, "review-receipts", request] => {
            safe_id(project) && safe_id(run) && safe_id(request)
        }
        ["", "api", "v1", "runs", run, "review-receipts", request] => {
            safe_id(run) && safe_id(request)
        }
        ["", "api", "v1", "p", project, "github", "prs", pr, "merge"] => {
            safe_id(project) && number(pr)
        }
        ["", "api", "v1", "github", "prs", pr, "merge"] => number(pr),
        _ => false,
    }
}

#[derive(serde::Serialize)]
pub(super) struct Reply {
    status: u16,
    body: String,
}

/// A capability on the cockpit webview, scoped to this shell's own live sidecar
/// and the forge action routes. The authority never crosses IPC back into JavaScript.
#[tauri::command]
pub(super) async fn review_receipt(
    window: WebviewWindow,
    shell: State<'_, Arc<Shell>>,
    scope: CommandScope<ReviewPort>,
    path: String,
    body: String,
) -> Result<Reply, String> {
    let session = shell
        .review_session
        .lock()
        .unwrap()
        .clone()
        .ok_or(UNVERIFIED)?;
    let origin = format!("http://127.0.0.1:{}", session.port);
    if window.label() != "main"
        || !window
            .url()
            .is_ok_and(|url| url.origin().ascii_serialization() == origin)
        || !scope
            .allows()
            .iter()
            .any(|allowed| allowed.port == session.port)
        || !review_receipt_path(&path)
    {
        return Err(UNVERIFIED.into());
    }
    let unavailable =
        |_| "The desktop cockpit did not answer. Check the card before trying again.".to_string();
    let key = hmac::Key::new(hmac::HMAC_SHA256, session.secret.as_bytes());
    let mut signature = hmac::Context::with_key(&key);
    signature.update(b"review-receipt\n");
    signature.update(path.as_bytes());
    signature.update(b"\n");
    signature.update(body.as_bytes());
    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(75))
        .build()
        .map_err(unavailable)?
        .post(format!("{origin}{path}"))
        .header("origin", origin)
        .header("content-type", "application/json")
        .header("x-cezar-desktop-review", hex(signature.sign().as_ref()))
        .body(body)
        .send()
        .await
        .map_err(unavailable)?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(unavailable)?;
    Ok(Reply { status, body })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
        thread,
    };

    #[test]
    fn native_boot_rejects_an_unverified_listener() {
        for verified in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let session = Session::new(listener.local_addr().unwrap().port()).unwrap();
            let secret = session.secret.clone();
            let fixture = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let challenge = BufReader::new(&stream)
                    .lines()
                    .map_while(Result::ok)
                    .take_while(|line| !line.is_empty())
                    .find_map(|line| {
                        line.strip_prefix("X-Cezar-Desktop-Challenge: ")
                            .map(str::to_owned)
                    })
                    .expect("native challenge");
                let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
                let proof = if verified {
                    hex(hmac::sign(&key, challenge.as_bytes()).as_ref())
                } else {
                    "wrong".into()
                };
                write!(
                    stream,
                    "HTTP/1.0 200 OK\r\nX-Cezar-Desktop-Proof: {proof}\r\n\r\n{{}}"
                )
                .unwrap();
            });
            assert_eq!(session.verified_listener(), verified);
            fixture.join().unwrap();
        }
    }

    #[test]
    fn native_post_is_scoped_to_forge_actions() {
        assert!(review_receipt_path(
            "/api/v1/workspace/managers/manager-1/review-receipts/msg-1"
        ));
        assert!(review_receipt_path(
            "/api/v1/workspace/managers/m/goals/g/review-receipts/msg"
        ));
        assert!(review_receipt_path("/api/v1/p/project/github/prs/42/merge"));
        assert!(review_receipt_path(
            "/api/v1/workspace/managers/m/actions/a/decision"
        ));
        assert!(review_receipt_path("/api/v1/workspace/managers/m/actions"));
        assert!(review_receipt_path(
            "/api/v1/runs/run-1/review-receipts/draft"
        ));
        assert!(review_receipt_path(
            "/api/v1/p/project/runs/run-1/review-receipts/draft"
        ));
        assert!(review_receipt_path(
            "/api/v1/workspace/managers/m/goals/g/review-receipts/task-report%3Aproject%2Frun-1%3Aasked"
        ));
        for path in [
            "https://example.invalid/api/v1/workspace/managers/m/review-receipts/msg",
            "/api/v1/workspace/managers/m/goals/../review-receipts/msg",
            "/api/v1/workspace/managers/m/review-receipts/%2e%2e",
            "/api/v1/workspace/managers/m/review-receipts/%2E",
            "/api/v1/workspace/managers/m/review-receipts/%252e%252e",
            "/api/v1/workspace/managers/m/review-receipts/msg%2",
            "/api/v1/workspace/managers/m/review-receipts/msg%zz",
            "/api/v1/workspace/managers/m/review-receipts/msg%+5",
            "/api/v1/workspace/managers/m/review-receipts/msg?redirect=1",
            "/api/v1/workspace/managers/m/messages",
            "/api/v1/workspace/managers/../actions",
            "/api/v1/p/../github/prs/42/merge",
            "/api/v1/p/project/github/prs/+42/merge",
            "/api/v1/p/project/github/prs/42/merge-state",
            "/api/v1/runs/../review-receipts/draft",
            "/api/v1/p/../runs/run/review-receipts/draft",
        ] {
            assert!(!review_receipt_path(path));
        }
    }
}
