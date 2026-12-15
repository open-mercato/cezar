//! One-shot credential handoff from the managed Node provider launcher.
//! The macOS trampoline consumes fd 3 before replacing itself with the provider.

use serde::Deserialize;
use std::fs::File;
use std::io::{self, Read};
use std::mem::MaybeUninit;
use std::os::fd::{FromRawFd, OwnedFd};
use std::time::{Duration, Instant};

const FD: libc::c_int = 3;
const MAX_BYTES: usize = 64 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum ProviderAuth {
    Claude {
        auth: ClaudeAuth,
        key: String,
        #[serde(rename = "baseUrl")]
        base_url: String,
    },
    Codex {
        key: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ClaudeAuth {
    Bearer,
    XApiKey,
}

impl ProviderAuth {
    pub(crate) fn read() -> io::Result<Self> {
        let mut stat = MaybeUninit::uninit();
        if unsafe { libc::fstat(FD, stat.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let mode = unsafe { stat.assume_init() }.st_mode & libc::S_IFMT;
        if mode != libc::S_IFSOCK && mode != libc::S_IFIFO {
            return Err(invalid_handoff());
        }
        // After validating fd 3, take ownership so it closes on success or any read/parse error.
        let mut pipe = File::from(unsafe { OwnedFd::from_raw_fd(FD) });
        let bytes = read_packet(&mut pipe)?;
        Self::decode(&bytes)
    }

    fn decode(bytes: &[u8]) -> io::Result<Self> {
        // Serde errors can include the invalid value. Never report them from this protocol.
        let auth: Self = serde_json::from_slice(bytes).map_err(|_| invalid_handoff())?;
        let key = match &auth {
            Self::Claude { key, base_url, .. } => {
                if base_url.is_empty() || base_url.chars().any(char::is_control) {
                    return Err(invalid_handoff());
                }
                key
            }
            Self::Codex { key } => key,
        };
        if key.is_empty() || key.len() > 8192 || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(invalid_handoff());
        }
        Ok(auth)
    }
}

fn invalid_handoff() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid provider handoff")
}

fn read_packet(pipe: &mut File) -> io::Result<Vec<u8>> {
    let deadline = Instant::now() + READ_TIMEOUT;
    let mut packet = Vec::new();
    let mut chunk = [0; 4096];
    let mut ready = libc::pollfd {
        fd: FD,
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::from(io::ErrorKind::TimedOut));
        }
        let status = unsafe { libc::poll(&mut ready, 1, remaining.as_millis() as libc::c_int) };
        if status < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if status == 0 {
            return Err(io::Error::from(io::ErrorKind::TimedOut));
        }
        if ready.revents & (libc::POLLIN | libc::POLLHUP) == 0 {
            return Err(invalid_handoff());
        }
        match pipe.read(&mut chunk) {
            Ok(0) => return Ok(packet),
            Ok(read) if packet.len() + read <= MAX_BYTES => {
                packet.extend_from_slice(&chunk[..read])
            }
            Ok(_) => return Err(invalid_handoff()),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                ) =>
            {
                continue
            }
            Err(error) => return Err(error),
        }
    }
}
