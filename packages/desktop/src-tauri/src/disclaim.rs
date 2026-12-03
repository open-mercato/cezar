//! `<this exe> --cez-disclaim-exec <program> <args…>`: become `program`, disclaiming the app.
//!
//! macOS privacy (TCC) prompts name the RESPONSIBLE process, and everything the app starts —
//! the cockpit server, the agents it runs, the tools they call — inherits the app as that
//! process. So an agent listing `~/Documents` asked in Cezar's name, and one Allow granted every
//! agent. Compatible cezar builds (`CEZ_DISCLAIM_EXEC`, set by `spawn_sidecar`) use this
//! trampoline instead: `posix_spawn` with `POSIX_SPAWN_SETEXEC` replaces this process in place
//! — same pid, same stdio, so cezar's process handle stays valid — and the disclaim attribute
//! makes the new image its own responsible process. The prompt then names the agent.
//!
//! The provider-only entry point also consumes a one-shot auth handoff before exec.
//! Both run before Tauri initializes anything, and never return on success.

pub const FLAG: &str = "--cez-disclaim-exec";
const PROVIDER_FLAG: &str = "--cez-disclaim-provider-exec";

#[cfg(target_os = "macos")]
pub(crate) fn apply_sidecar_env(
    command: &mut crate::child_process::ChildCommand,
    pinned_entry: Option<&std::path::Path>,
) {
    const TRAMPOLINE: &str = "CEZ_DISCLAIM_EXEC";
    const CAPABILITY: &str = "CEZAR_DISCLAIM_PROVIDER_EXEC";
    command.env_remove(TRAMPOLINE).env_remove(CAPABILITY);

    let Some(dist) = pinned_entry.and_then(std::path::Path::parent) else { return };
    let core = dist.join("core");
    let provider_handoff = sidecar_module_supports(&core.join("process-launch.js"), CAPABILITY, PROVIDER_FLAG);
    // The #2642 build sends managed keys through the generic trampoline, which strips them.
    // Builds from before API-key sign-in can still use the generic trampoline as before.
    let generic_only = !provider_handoff
        && matches!(core.join("api-key-endpoint.js").try_exists(), Ok(false))
        && sidecar_module_supports(&core.join("disclaim-spawn.js"), TRAMPOLINE, FLAG);
    if provider_handoff || generic_only {
        if let Ok(exe) = std::env::current_exe() {
            command.env(TRAMPOLINE, exe);
            if provider_handoff {
                command.env(CAPABILITY, "1");
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn sidecar_module_supports(path: &std::path::Path, capability: &str, flag: &str) -> bool {
    use std::io::Read;

    let Ok(module) = std::fs::File::open(path) else { return false };
    let mut source = String::new();
    module.take(32 * 1024).read_to_string(&mut source).is_ok()
        && source.contains(capability)
        && (source.contains(&format!("'{flag}'")) || source.contains(&format!("\"{flag}\"")))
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
