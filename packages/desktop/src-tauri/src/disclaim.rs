//! `<this exe> --cez-disclaim-exec <program> <args…>`: become `program`, disclaiming the app.
//!
//! macOS privacy (TCC) prompts name the RESPONSIBLE process, and everything the app starts —
//! the cockpit server, the agents it runs, the tools they call — inherits the app as that
//! process. So an agent listing `~/Documents` asked in Cezar's name, and one Allow granted every
//! agent. cezar (`CEZ_DISCLAIM_EXEC`, set by `spawn_sidecar`) starts agents through this
//! trampoline instead: `posix_spawn` with `POSIX_SPAWN_SETEXEC` replaces this process in place
//! — same pid, same stdio, so cezar's process handle stays valid — and the disclaim attribute
//! makes the new image its own responsible process. The prompt then names the agent.
//!
//! The provider-only entry point also consumes a one-shot auth handoff before exec.
//! Both run before Tauri initializes anything, and never return on success.

pub const FLAG: &str = "--cez-disclaim-exec";
const PROVIDER_FLAG: &str = "--cez-disclaim-provider-exec";

#[cfg(target_os = "macos")]
pub(crate) fn uses_legacy_provider_launch(entry: &std::path::Path) -> bool {
    use std::io::Read;

    let Some(dist) = entry.parent() else { return false };
    let transport = dist.join("core/codex-app-server-transport.js");
    let Ok(file) = std::fs::File::open(transport) else { return false };
    let mut head = Vec::new();
    if file.take(8192).read_to_end(&mut head).is_err() {
        return false;
    }
    // #2642 configured the endpoint but called the generic trampoline with auth in env.
    // Match that launch in the loaded module so stale files in dist cannot opt an older build in.
    let source = String::from_utf8_lossy(&head);
    source.contains("codexEndpointConfig(endpoint)") && source.contains("return nodeSpawn(file, argv, { cwd, env });")
}

/// Exec the requested program when invoked as the trampoline; return otherwise.
pub fn disclaim_exec_if_asked() {
    let mut args = std::env::args_os().skip(1);
    let Some(flag) = args.next() else { return };
    if flag != FLAG && flag != PROVIDER_FLAG {
        return;
    }
    let rest: Vec<std::ffi::OsString> = args.collect();
    let Some(program) = rest.first() else {
        eprintln!("{}: no program given", flag.to_string_lossy());
        std::process::exit(127);
    };
    let error = if flag == PROVIDER_FLAG {
        #[cfg(target_os = "macos")]
        {
            crate::provider_handoff::ProviderAuth::read().map_or_else(
                |error| error,
                |auth| crate::child_process::exec_disclaimed_provider(program, &rest[1..], auth),
            )
        }
        #[cfg(not(target_os = "macos"))]
        std::io::Error::from(std::io::ErrorKind::Unsupported)
    } else {
        crate::child_process::exec_disclaimed(program, &rest[1..])
    };
    eprintln!(
        "{}: could not start {}: {error}",
        flag.to_string_lossy(),
        program.to_string_lossy()
    );
    std::process::exit(127);
}
