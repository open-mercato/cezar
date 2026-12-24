//! The desktop shell's launch boundary. Keep this policy in sync with Node's
//! `inheritedEndpointEnvFilter` in `packages/cezar/src/core/agent-env.ts`.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::Path;
#[cfg(any(windows, test))]
use std::process::ExitStatus;
use std::process::{Child, Command, Output, Stdio};

#[cfg(target_os = "macos")]
use crate::provider_handoff::{ClaudeAuth, ProviderAuth};

const MANAGED_ANTHROPIC: &str = "CEZAR_MANAGED_ANTHROPIC_KEY";
type Environment = [(OsString, OsString)];

fn managed_anthropic(env: &Environment) -> bool {
    let marked = env.iter().any(|(name, value)| {
        name.to_string_lossy().to_uppercase() == MANAGED_ANTHROPIC && value == "1"
    });
    let lookup = |key| {
        env.iter()
            .rev()
            .find(|(name, _)| name.to_string_lossy().to_uppercase() == key)
            .map(|(_, value)| value)
            .filter(|value| !value.is_empty())
    };
    marked
        || (lookup("CEZAR_ENDPOINT_ACCOUNT").is_some()
            && lookup("CEZAR_ENDPOINT_URL")
                .is_some_and(|url| Some(url) == lookup("ANTHROPIC_BASE_URL")))
}

fn endpoint_filter(managed_anthropic: bool) -> impl Fn(&OsStr) -> bool {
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
    ChildCommand(Command::new(program))
}

/// Keep the raw builder private so env overrides can be checked at the point of launch.
pub(crate) struct ChildCommand(Command);

impl ChildCommand {
    pub(crate) fn arg(&mut self, arg: impl AsRef<OsStr>) -> &mut Self {
        self.0.arg(arg);
        self
    }

    pub(crate) fn args(&mut self, args: impl IntoIterator<Item = impl AsRef<OsStr>>) -> &mut Self {
        self.0.args(args);
        self
    }

    pub(crate) fn env(&mut self, name: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
        self.0.env(name, value);
        self
    }

    pub(crate) fn env_remove(&mut self, name: impl AsRef<OsStr>) -> &mut Self {
        self.0.env_remove(name);
        self
    }

    #[cfg(test)]
    pub(crate) fn get_envs(&self) -> impl Iterator<Item = (&OsStr, Option<&OsStr>)> {
        self.0.get_envs()
    }

    pub(crate) fn current_dir(&mut self, path: impl AsRef<Path>) -> &mut Self {
        self.0.current_dir(path);
        self
    }

    pub(crate) fn stdin(&mut self, io: Stdio) -> &mut Self {
        self.0.stdin(io);
        self
    }

    pub(crate) fn stdout(&mut self, io: Stdio) -> &mut Self {
        self.0.stdout(io);
        self
    }

    pub(crate) fn stderr(&mut self, io: Stdio) -> &mut Self {
        self.0.stderr(io);
        self
    }

    #[cfg(unix)]
    pub(crate) fn process_group(&mut self, group: i32) {
        use std::os::unix::process::CommandExt;
        self.0.process_group(group);
    }

    #[cfg(windows)]
    pub(crate) fn creation_flags(&mut self, flags: u32) {
        use std::os::windows::process::CommandExt;
        self.0.creation_flags(flags);
    }

    pub(crate) fn spawn(&mut self) -> io::Result<Child> {
        self.safe_command().spawn()
    }

    pub(crate) fn output(&mut self) -> io::Result<Output> {
        self.safe_command().output()
    }

    #[cfg(any(windows, test))]
    pub(crate) fn status(&mut self) -> io::Result<ExitStatus> {
        self.safe_command().status()
    }

    fn safe_command(&mut self) -> &mut Command {
        strip_command_env(&mut self.0, std::env::vars_os().collect());
        &mut self.0
    }
}

fn strip_command_env(command: &mut Command, inherited: Vec<(OsString, OsString)>) {
    let overrides = command
        .get_envs()
        .filter_map(|(name, value)| Some((name.to_owned(), value?.to_owned())))
        .collect::<Vec<_>>();
    let already_managed = managed_anthropic(&inherited) || managed_anthropic(&overrides);
    let env = inherited.into_iter().chain(overrides).collect::<Vec<_>>();
    let is_endpoint_var = endpoint_filter(already_managed || managed_anthropic(&env));
    for (name, _) in &env {
        if is_endpoint_var(name) {
            command.env_remove(name);
        }
    }
}

/// Tauri's updater, relaunch and webview helpers inherit the process environment.
/// Give Tauri the filtered environment before it can start any of them.
pub(crate) fn prepare_tauri_environment() -> io::Result<()> {
    let env = std::env::vars_os().collect::<Vec<_>>();
    let is_endpoint_var = endpoint_filter(managed_anthropic(&env));
    if !env.iter().any(|(name, _)| is_endpoint_var(name)) {
        return Ok(());
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;

        // Re-exec in place rather than mutating the process environment on Unix.
        let mut args = std::env::args_os();
        let mut command = command(std::env::current_exe()?);
        if let Some(argv0) = args.next() {
            command.0.arg0(argv0);
        }
        Err(command.args(args).safe_command().exec())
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
    let is_endpoint_var = endpoint_filter(
        managed_anthropic(env) || matches!(auth, Some(ProviderAuth::Claude { .. })),
    );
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

    command(program).args(args).safe_command().exec()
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
            let mut command = Command::new("synthetic-program");
            command.args(["a b", ""]);
            strip_command_env(&mut command, fixture(marker));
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

    #[test]
    fn launch_combines_inherited_metadata_and_filters_builder_overrides() {
        let endpoint = "https://example.invalid";
        let inherited = vec![
            ("CEZAR_ENDPOINT_ACCOUNT".into(), "fixture".into()),
            ("CEZAR_ENDPOINT_URL".into(), endpoint.into()),
        ];
        let mut child = command("synthetic-program");
        child
            .env("ANTHROPIC_BASE_URL", endpoint)
            .env("ANTHROPIC_AUTH_TOKEN", "synthetic-token")
            .env("CEZAR_ENDPOINT_API_KEY", "synthetic-key")
            .env("ORDINARY_FIXTURE", "preserved");
        strip_command_env(&mut child.0, inherited);
        for (name, value) in child.0.get_envs() {
            if name == "ORDINARY_FIXTURE" {
                assert_eq!(value, Some(OsStr::new("preserved")));
            } else {
                assert!(value.is_none());
            }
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
            env.push(("CEZAR_ENDPOıNT_REVISION".into(), "synthetic".into()));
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
