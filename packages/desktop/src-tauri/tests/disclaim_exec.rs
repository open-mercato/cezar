#![cfg(target_os = "macos")]

use std::io::{self, Write};
use std::net::Shutdown;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Command, Output, Stdio};

const GENERIC_EXEC: &str = "--cez-disclaim-exec";
const PROVIDER_EXEC: &str = "--cez-disclaim-provider-exec";

fn trampoline(flag: &str, script: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_cezar-desktop"));
    command
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("Cezar_Endpoint_Account", "ambient-account")
        .env("CEZAR_ENDPOINT_API_KEY", "ambient-key")
        .env("cezar_managed_anthropic_key", "1")
        .env("Anthropic_Auth_Token", "ambient-token")
        .env("ANTHROPIC_API_KEY", "ambient-key")
        .env("ANTHROPIC_BASE_URL", "https://ambient.invalid")
        .args([
            flag,
            "/bin/sh",
            "-ec",
            script,
            "--",
            "argument with spaces",
            "",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn with_handoff(mut command: Command, payload: &[u8]) -> (u32, Output) {
    let (mut writer, reader) = UnixStream::pair().unwrap();
    let read_fd = reader.as_raw_fd();
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(read_fd, 3) < 0 || libc::fcntl(3, libc::F_SETFD, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let child = command.spawn().unwrap();
    let pid = child.id();
    drop(reader);
    writer.write_all(payload).unwrap();
    writer.shutdown(Shutdown::Write).unwrap();
    drop(writer);
    (pid, child.wait_with_output().unwrap())
}

#[test]
fn ordinary_disclaim_filters_the_inherited_environment() {
    let output = trampoline(
        GENERIC_EXEC,
        r#"
test -z "${Cezar_Endpoint_Account+x}${CEZAR_ENDPOINT_API_KEY+x}${cezar_managed_anthropic_key+x}"
test -z "${Anthropic_Auth_Token+x}${ANTHROPIC_API_KEY+x}${ANTHROPIC_BASE_URL+x}"
test "$1" = 'argument with spaces'
test "$2" = ''
test "$PATH" = '/usr/bin:/bin'
"#,
    )
    .output()
    .unwrap();
    assert!(output.status.success());
}

#[test]
fn provider_disclaim_consumes_the_handoff_and_replaces_itself() {
    for (payload, script) in [
        (
            br#"{"provider":"claude","auth":"bearer","key":"selected-token","baseUrl":"https://selected.invalid"}"#.as_slice(),
            r#"test "$ANTHROPIC_AUTH_TOKEN" = 'selected-token'
test "${ANTHROPIC_API_KEY+x}$ANTHROPIC_API_KEY" = x
test "$ANTHROPIC_BASE_URL" = 'https://selected.invalid'
test "$CEZAR_MANAGED_ANTHROPIC_KEY" = 1
test -z "${CEZAR_ENDPOINT_API_KEY+x}"
"#,
        ),
        (
            br#"{"provider":"claude","auth":"x-api-key","key":"selected-key","baseUrl":"https://selected.invalid"}"#.as_slice(),
            r#"test "${ANTHROPIC_AUTH_TOKEN+x}$ANTHROPIC_AUTH_TOKEN" = x
test "$ANTHROPIC_API_KEY" = 'selected-key'
test "$ANTHROPIC_BASE_URL" = 'https://selected.invalid'
test "$CEZAR_MANAGED_ANTHROPIC_KEY" = 1
test -z "${CEZAR_ENDPOINT_API_KEY+x}"
"#,
        ),
        (
            br#"{"provider":"codex","key":"selected-key"}"#.as_slice(),
            r#"test "$CEZAR_ENDPOINT_API_KEY" = 'selected-key'
test -z "${ANTHROPIC_AUTH_TOKEN+x}${ANTHROPIC_API_KEY+x}${ANTHROPIC_BASE_URL+x}${CEZAR_MANAGED_ANTHROPIC_KEY+x}"
"#,
        ),
    ] {
        let script = format!(
            r#"test ! -e /dev/fd/3
test -z "${{Cezar_Endpoint_Account+x}}${{cezar_managed_anthropic_key+x}}${{Anthropic_Auth_Token+x}}"
test "$1" = 'argument with spaces'
test "$2" = ''
{script}
printf '%s' "$$"
"#,
        );
        let (pid, output) = with_handoff(trampoline(PROVIDER_EXEC, &script), payload);
        assert!(output.status.success());
        assert_eq!(output.stdout, pid.to_string().as_bytes());
    }
}

#[test]
fn provider_disclaim_rejects_an_arbitrary_environment_map() {
    let (_, output) = with_handoff(
        trampoline(PROVIDER_EXEC, "exit 0"),
        br#"{"provider":"codex","key":"selected-key","OTHER":"synthetic"}"#,
    );
    assert_eq!(output.status.code(), Some(127));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("invalid provider handoff"));
    assert!(!stderr.contains("synthetic"));
}
