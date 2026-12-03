//! The desktop shell's launch boundary. Keep this policy in sync with Node's
//! `inheritedEndpointEnvFilter` in `packages/cezar/src/core/agent-env.ts`.

use std::ffi::{OsStr, OsString};
use std::io;

#[cfg(target_os = "macos")]
use crate::provider_handoff::{ClaudeAuth, ProviderAuth};

pub(crate) use std::process::Command as ChildCommand;

const MANAGED_ANTHROPIC: &str = "CEZAR_MANAGED_ANTHROPIC_KEY";
type Environment = [(OsString, OsString)];

fn endpoint_filter(env: &Environment, replace_anthropic_auth: bool) -> impl Fn(&OsStr) -> bool {
    let marker = env
        .iter()
        .find(|(name, _)| name == MANAGED_ANTHROPIC)
        .or_else(|| {
            env.iter()
                .find(|(name, _)| name.to_string_lossy().to_uppercase() == MANAGED_ANTHROPIC)
        });
    let managed_anthropic = replace_anthropic_auth || marker.is_some_and(|(_, value)| value == "1");
    move |name| {
        let name = name.to_string_lossy().to_uppercase();
        name.starts_with("CEZAR_ENDPOINT_")
            || name == MANAGED_ANTHROPIC
            || (managed_anthropic
                && matches!(
                    name.as_str(),
                    "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | "ANTHROPIC_BASE_URL"
                ))
    }
}

pub(crate) fn command(program: impl AsRef<OsStr>) -> ChildCommand {
    command_with_env(program, &std::env::vars_os().collect::<Vec<_>>())
}

fn command_with_env(program: impl AsRef<OsStr>, env: &Environment) -> ChildCommand {
    let mut command = ChildCommand::new(program);
    let is_endpoint_var = endpoint_filter(env, false);
    for (name, _) in env {
        if is_endpoint_var(name) {
            command.env_remove(name);
        }
    }
    command
}

/// Tauri's updater, relaunch and webview helpers inherit the process environment.
/// Give Tauri the filtered environment before it can start any of them.
pub(crate) fn prepare_tauri_environment() -> io::Result<()> {
    let env = std::env::vars_os().collect::<Vec<_>>();
    let is_endpoint_var = endpoint_filter(&env, false);
    if !env.iter().any(|(name, _)| is_endpoint_var(name)) {
        return Ok(());
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;

        // Re-exec in place rather than mutating the process environment on Unix.
        let mut args = std::env::args_os();
        let mut command = command_with_env(std::env::current_exe()?, &env);
        if let Some(argv0) = args.next() {
            command.arg0(argv0);
        }
        Err(command.args(args).exec())
    }

    #[cfg(windows)]
    {
        // Windows supports concurrent environment mutations. Keep the GUI process
        // and its original arguments, including the Tauri installer's relaunch path.
        for (name, _) in env {
            if is_endpoint_var(&name) {
                std::env::remove_var(name);
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn native_env(env: &Environment, auth: Option<ProviderAuth>) -> io::Result<Vec<std::ffi::CString>> {
    let is_endpoint_var = endpoint_filter(env, matches!(auth, Some(ProviderAuth::Claude { .. })));
    let provider_env = match auth {
        Some(ProviderAuth::Claude {
            auth,
            key,
            base_url,
        }) => {
            let (token, api_key) = match auth {
                ClaudeAuth::Bearer => (key, String::new()),
                ClaudeAuth::XApiKey => (String::new(), key),
            };
            vec![
                (MANAGED_ANTHROPIC.into(), "1".into()),
                ("ANTHROPIC_BASE_URL".into(), base_url.into()),
                ("ANTHROPIC_AUTH_TOKEN".into(), token.into()),
                ("ANTHROPIC_API_KEY".into(), api_key.into()),
            ]
        }
        Some(ProviderAuth::Codex { key }) => vec![("CEZAR_ENDPOINT_API_KEY".into(), key.into())],
        None => Vec::new(),
    };
    env.iter()
        .filter(|(name, _)| !is_endpoint_var(name))
        .chain(provider_env.iter())
        .map(|(name, value)| {
            let mut entry = name.clone();
            entry.push("=");
            entry.push(value);
            std::ffi::CString::new(entry.as_encoded_bytes())
                .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
        })
        .collect()
}

#[cfg(target_os = "macos")]
pub(crate) fn exec_disclaimed(program: &OsStr, args: &[OsString]) -> io::Error {
    exec_native(program, args, None)
}

#[cfg(target_os = "macos")]
pub(crate) fn exec_disclaimed_provider(
    program: &OsStr,
    args: &[OsString],
    auth: ProviderAuth,
) -> io::Error {
    exec_native(program, args, Some(auth))
}

#[cfg(target_os = "macos")]
fn exec_native(program: &OsStr, args: &[OsString], auth: Option<ProviderAuth>) -> io::Error {
    use std::ffi::CString;

    // Private but stable since macOS 10.14 (Chromium, LLDB and VS Code's terminal rely on it).
    // Look it up at runtime so a system without it still runs the program.
    type SetDisclaim =
        unsafe extern "C" fn(*mut libc::posix_spawnattr_t, libc::c_int) -> libc::c_int;

    let to_c = |value: &OsStr| {
        CString::new(value.as_encoded_bytes())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
    };
    let path = match to_c(program) {
        Ok(path) => path,
        Err(error) => return error,
    };
    let args = match args
        .iter()
        .map(|arg| to_c(arg))
        .collect::<Result<Vec<_>, _>>()
    {
        Ok(args) => args,
        Err(error) => return error,
    };
    let env = match native_env(&std::env::vars_os().collect::<Vec<_>>(), auth) {
        Ok(env) => env,
        Err(error) => return error,
    };

    let mut argv = vec![path.as_ptr().cast_mut()];
    argv.extend(args.iter().map(|arg| arg.as_ptr().cast_mut()));
    argv.push(std::ptr::null_mut());
    let mut envp: Vec<_> = env.iter().map(|entry| entry.as_ptr().cast_mut()).collect();
    envp.push(std::ptr::null_mut());

    unsafe {
        let mut attr: libc::posix_spawnattr_t = std::ptr::null_mut();
        let status = libc::posix_spawnattr_init(&mut attr);
        if status != 0 {
            return io::Error::from_raw_os_error(status);
        }
        libc::posix_spawnattr_setflags(&mut attr, libc::POSIX_SPAWN_SETEXEC as libc::c_short);
        let symbol = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"responsibility_spawnattrs_setdisclaim".as_ptr(),
        );
        if !symbol.is_null() {
            let set_disclaim: SetDisclaim = std::mem::transmute(symbol);
            set_disclaim(&mut attr, 1);
        }
        let status = libc::posix_spawn(
            std::ptr::null_mut(),
            path.as_ptr(),
            std::ptr::null(),
            &attr,
            argv.as_ptr(),
            envp.as_ptr(),
        );
        libc::posix_spawnattr_destroy(&mut attr);
        io::Error::from_raw_os_error(status)
    }
}

/// Other Unix platforms have no responsible process to disclaim.
#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn exec_disclaimed(program: &OsStr, args: &[OsString]) -> io::Error {
    use std::os::unix::process::CommandExt;

    command(program).args(args).exec()
}

#[cfg(windows)]
pub(crate) fn exec_disclaimed(program: &OsStr, args: &[OsString]) -> io::Error {
    match command(program).args(args).status() {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(error) => error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(marker: Option<&str>) -> Vec<(OsString, OsString)> {
        [
            ("PATH", Some("synthetic-path")),
            ("Other", Some("preserved")),
            ("Cezar_Endpoint_Api_Key", Some("synthetic-endpoint")),
            ("CEZAR_ENDPOINT_URL", Some("https://example.invalid")),
            ("cEZAR_mANAGED_aNTHROPIC_kEY", marker),
            ("aNthropic_auth_token", Some("synthetic-token")),
            ("Anthropic_Api_Key", Some("synthetic-key")),
            ("ANTHROPIC_BASE_URL", Some("https://example.invalid")),
        ]
        .into_iter()
        .filter_map(|(name, value)| Some((name.into(), value?.into())))
        .collect()
    }

    #[test]
    fn command_removes_the_managed_environment_before_launch() {
        for marker in [None, Some("0"), Some("1")] {
            let mut command = command_with_env("synthetic-program", &fixture(marker));
            command.args(["a b", ""]);
            assert_eq!(command.get_program(), OsStr::new("synthetic-program"));
            assert!(command.get_args().eq(["a b", ""].map(OsStr::new)));

            let mut removed = command
                .get_envs()
                .map(|(name, value)| {
                    assert!(value.is_none());
                    name.to_str().unwrap().to_ascii_uppercase()
                })
                .collect::<Vec<_>>();
            removed.sort();
            let mut expected = vec!["CEZAR_ENDPOINT_API_KEY", "CEZAR_ENDPOINT_URL"];
            if marker.is_some() {
                expected.push("CEZAR_MANAGED_ANTHROPIC_KEY");
            }
            if marker == Some("1") {
                expected.splice(
                    0..0,
                    [
                        "ANTHROPIC_API_KEY",
                        "ANTHROPIC_AUTH_TOKEN",
                        "ANTHROPIC_BASE_URL",
                    ],
                );
            }
            assert_eq!(removed, expected);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_exec_environment_preserves_unmanaged_values() {
        for marker in [None, Some("1")] {
            let mut env = fixture(marker);
            // Unix environment names and values need not be UTF-8.
            use std::os::unix::ffi::OsStringExt;
            env.push((
                OsString::from_vec(b"CEZAR_ENDPOINT_\xff".to_vec()),
                "synthetic".into(),
            ));
            env.push(("CEZAR_ENDPOıNT_ACCOUNT".into(), "synthetic".into()));
            env.push(("RAW".into(), OsString::from_vec(b"a=\xff".to_vec())));

            let entries = native_env(&env, None).unwrap();
            let mut expected = vec![b"PATH=synthetic-path".as_slice(), b"Other=preserved"];
            if marker.is_none() {
                expected.extend([
                    b"aNthropic_auth_token=synthetic-token".as_slice(),
                    b"Anthropic_Api_Key=synthetic-key",
                    b"ANTHROPIC_BASE_URL=https://example.invalid",
                ]);
            }
            expected.push(b"RAW=a=\xff");
            assert!(entries.iter().map(|entry| entry.as_bytes()).eq(expected));
        }
    }
}
