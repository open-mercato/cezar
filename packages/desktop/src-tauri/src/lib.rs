//! cezar desktop (PoC): a native window around the managed cezar install.
//!
//! The shell is deliberately thin. It resolves the entry file of the ACTIVE managed version
//! (`~/.cezar/versions/current`), runs it as a sidecar through the user's login shell (so the
//! `node`, `claude`, `gh` on their PATH are the ones cezar sees — a GUI app inherits none of
//! that), waits for `/api/v1/health`, and points the webview at the cockpit. Everything the
//! cockpit does — including updating cezar — happens in the sidecar: an update ends with the
//! sidecar exiting `75` (`CEZ_SUPERVISED=1`), and the supervisor loop below relaunches it,
//! which picks up the freshly activated version.
//!
//! The one thing the shell does on its own is the SUPERVISOR's job: put a cezar in place when
//! there is none (first launch) and put the newest one in place on request (the app menu's
//! "Update cezar to latest…"), so a downgrade into a version that predates the cockpit's own
//! updater is never a dead end. That is `npm install --prefix` into the same layout the
//! cockpit's updater uses — no cezar code needed, any version recoverable.
//!
//! Commands exposed over Tauri IPC — `update_cezar_command`, `restart_app`, `restart_to_update`, `send_error_report` and
//! `show_versions_menu` — beside window dragging. The capability has to name loopback with a
//! port wildcard (the cockpit's port is picked at launch), so the narrowing happens HERE: every
//! command refuses a caller that is not the splash or the cockpit on the port this shell
//! spawned (`caller_is_trusted`) — the failure page's `restart_app` and `send_error_report` the
//! splash alone (`caller_is_splash`) — and the window itself never stays on another local server
//! (`is_own_origin`, enforced at page load: the navigation hook also sees the Preview's iframes). A dev server on `localhost:3000` is somebody else's page.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

mod child_process;
#[cfg(unix)]
mod cli_command;
mod disclaim;
mod node_runtime;
mod notify;
mod review_approval;
mod shell_update;
#[cfg(target_os = "macos")]
mod notch;
#[cfg(any(target_os = "macos", test))]
mod notch_geometry;
#[cfg(any(target_os = "macos", test))]
mod notch_model;
#[cfg(target_os = "macos")]
mod provider_handoff;
mod telemetry;
pub use disclaim::disclaim_exec_if_asked;

use child_process::{command, ChildCommand};
use telemetry::Failure;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Exit status the sidecar uses to say "relaunch me" after a self-update (EX_TEMPFAIL).
const RESTART_EXIT_CODE: i32 = 75;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(60);
/// How often the splash asks a starting cockpit for health: each miss is a refused loopback
/// connect, so a short interval costs nothing and opens the cockpit as soon as it answers.
const HEALTH_POLL: Duration = Duration::from_millis(50);
/// The splash's line under "Starting cezar…" — a step, never a local path.
const STARTING_DETAIL: &str = "Launching the local cockpit.";
const LOG_TAIL: usize = 60;
/// The sidecar's whole output, kept on disk: the failure page's tail is gone with the page.
const SIDECAR_LOG_FILE: &str = "cockpit.log";
/// Past this size the log moves to `cockpit.log.1` (one generation kept) and starts afresh.
const SIDECAR_LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// The cockpit's conventional port, tried first so `http://localhost:4321` works in a browser
/// beside the app whenever it can; a busy one falls through to the next few, then to any.
const PREFERRED_PORTS: std::ops::Range<u16> = 4321..4331;
const PACKAGE: &str = "@open-mercato/cezar";
/// System-wide: bring the cockpit forward on its new-task composer from any app. Never Ctrl+Alt+key
/// off macOS: there Ctrl+Alt is AltGr, and a global hotkey on it steals typed characters (Alt+N is
/// "ń" on a Polish layout) from every app (#2409). Win/Super+Shift+N is unused by the OSes.
#[cfg(target_os = "macos")]
const NEW_TASK_SHORTCUT: &str = "Cmd+Alt+N";
#[cfg(not(target_os = "macos"))]
const NEW_TASK_SHORTCUT: &str = "Super+Shift+N";

/// True when a chord pairs Ctrl and Alt (AltGr on Windows/Linux) with a key.
#[cfg(test)]
fn is_altgr_chord(chord: &str) -> bool {
    let parts: Vec<String> = chord.split('+').map(|p| p.trim().to_ascii_lowercase()).collect();
    let has = |names: &[&str]| parts.iter().any(|p| names.contains(&p.as_str()));
    has(&["ctrl", "control", "cmdorctrl", "commandorcontrol"]) && has(&["alt", "option"])
}

/// Everything the supervisor thread and the menu handler share.
struct Shell {
    child: Mutex<Option<Child>>,
    review_session: Mutex<Option<review_approval::Session>>,
    port: AtomicU16,
    /// Set by the menu's update flow before it kills the sidecar: the supervisor loop treats the
    /// resulting exit as "relaunch" instead of "crashed".
    restart_requested: AtomicBool,
    updating: AtomicBool,
    open_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// "Versions" submenu — one check item per managed install, rebuilt whenever the set or the
    /// active one changes. Switching is the recovery path from ANY version, however old.
    versions_menu: Mutex<Option<Submenu<tauri::Wry>>>,
    /// Set on every move/resize; a background writer persists the geometry shortly after.
    geometry_dirty: AtomicBool,
    /// The running sidecar's version (from health) and the channel's newest when it is newer —
    /// what the title strip's "Update cezar" button (legacy cockpits) is driven by.
    running_version: Mutex<Option<String>>,
    update_available: Mutex<Option<String>>,
    /// True while a supervisor thread is alive.
    supervising: AtomicBool,
    /// Set once the failure page's "Restart cezar" is under way; a second click does nothing.
    restarting: AtomicBool,
    /// The last page of ours the window finished loading — where it returns after a foreign page.
    cockpit_url: Mutex<Option<url::Url>>,
    /// The shell's own update, fetched in the background and waiting for a restart or a quit.
    shell_update: shell_update::Pending<(tauri_plugin_updater::Update, Vec<u8>)>,
}

/// Runs at document start on EVERY page the window loads — the splash and, after navigation,
/// the cockpit. The cockpit reads `data-cez-desktop` to paint the title band the traffic lights
/// sit in (see `packages/web/src/components/app-shell.tsx`); a browser tab on the same server
/// never sees it.
const INIT_SCRIPT: &str = r#"
  (function () {
    var platform = "__PLATFORM__";
    // `microphone`: this shell is entitled to it — an older macOS one refuses every dictation
    // (telemetry c55c7b0b), so the cockpit disables the mic there instead.
    // `notch`: this shell has the Manager notch, so Settings offers its toggle.
    window.__CEZ_DESKTOP__ = { platform: platform, microphone: true, notch: platform === "macos" };
    // At document start the root element may not exist yet; the flag is a convenience, the
    // rest of this script is not.
    if (document.documentElement) document.documentElement.dataset.cezDesktop = platform;
    if (window === window.top && location.protocol === "http:") {
      window.__CEZ_DESKTOP__.reviewReceipt = function (path, body) {
        return window.__TAURI_INTERNALS__.invoke("review_receipt", { path: path, body: body });
      };
      // The shell's own update, already fetched (`offer_shell_update`): one card, every platform
      // and every cockpit version. "Later" leaves it to the next quit and launch.
      window.__CEZ_DESKTOP__.showShellUpdate = function (version) {
        if (!version) return;
        try { if (sessionStorage.getItem('cez-shell-update-later') === version) return; } catch (e) {}
        if (!document.body) {
          document.addEventListener('DOMContentLoaded', function () { window.__CEZ_DESKTOP__.showShellUpdate(version); }, { once: true });
          return;
        }
        var card = document.querySelector('[data-cez-shell-update]');
        if (card) card.remove();
        card = document.createElement('div');
        card.setAttribute('data-cez-shell-update', '');
        card.setAttribute('role', 'status');
        card.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483002;max-width:320px;padding:12px 14px;' +
          'border-radius:10px;background:#18181b;color:#fafafa;border:1px solid rgba(255,255,255,.12);' +
          'box-shadow:0 8px 24px rgba(0,0,0,.35);font:13px/1.4 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;';
        var title = document.createElement('div');
        title.style.cssText = 'font-weight:600;margin-bottom:2px';
        title.textContent = 'Update ready: cezar desktop v' + version;
        var detail = document.createElement('div');
        detail.style.cssText = 'opacity:.7;margin-bottom:10px';
        detail.textContent = 'Restart to use it, or it applies the next time you quit.';
        var actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
        function button(label, primary) {
          var b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.style.cssText = 'appearance:none;cursor:pointer;padding:4px 10px;border-radius:6px;font:inherit;font-weight:500;' +
            (primary ? 'background:#a8f372;color:#18181b;border:0' : 'background:transparent;color:inherit;border:1px solid rgba(255,255,255,.2)');
          actions.appendChild(b);
          return b;
        }
        button('Later', false).onclick = function () {
          try { sessionStorage.setItem('cez-shell-update-later', version); } catch (e) {}
          card.remove();
        };
        var restart = button('Restart now', true);
        restart.onclick = function () {
          restart.disabled = true;
          restart.style.opacity = '.6';
          function failed() {
            restart.disabled = false;
            restart.style.opacity = '';
            detail.textContent = 'Could not restart into the update. Try again, or quit and reopen cezar.';
          }
          if (!window.__TAURI_INTERNALS__) { failed(); return; }
          window.__TAURI_INTERNALS__.invoke('restart_to_update').catch(failed);
        };
        card.appendChild(title);
        card.appendChild(detail);
        card.appendChild(actions);
        document.body.appendChild(card);
      };
    }
    if (platform !== "macos" || location.protocol !== "http:") return;

    // What the shell adds to the title strip of a cockpit that predates the desktop-aware build
    // (a desktop-aware one paints its own from health): a VERSION chip that opens the list of
    // installed versions — always there, so no version is ever a dead end — and, when the channel
    // has something newer, the "Update cezar" pill. Both live in one row after the traffic lights.
    var pendingVersion = null, pendingUpdate = null;
    function items() {
      var strip = document.querySelector('[data-cez-legacy-titlebar]');
      if (!strip) return null;
      var row = document.querySelector('[data-cez-titlebar-items]');
      if (row) return row;
      row = document.createElement('div');
      row.setAttribute('data-cez-titlebar-items', '');
      row.style.cssText = 'position:fixed;top:5px;left:80px;height:18px;z-index:2147483001;display:flex;' +
        'align-items:center;gap:6px;color:inherit;' +
        'font:600 11px/1 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;';
      var style = document.createElement('style');
      style.textContent = '@keyframes cezPulse{0%,100%{opacity:1}50%{opacity:.35}}' +
        '[data-cez-titlebar-items] button{appearance:none;height:18px;display:inline-flex;align-items:center;' +
        'gap:6px;padding:0 8px;border-radius:999px;color:inherit;font:inherit;cursor:pointer;-webkit-app-region:no-drag}' +
        '[data-cez-version-chip]{border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;opacity:.75}' +
        '[data-cez-version-chip]:hover{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent)}' +
        '[data-cez-update-pill]{border:1px solid rgba(168,243,114,.45);background:rgba(168,243,114,.16)}' +
        '[data-cez-update-pill]:hover{background:rgba(168,243,114,.3)}';
      document.head.appendChild(style);
      (document.querySelector('[data-slot="app-shell"]') || document.body).appendChild(row);
      return row;
    }
    function invoke(command) {
      if (window.__TAURI_INTERNALS__) window.__TAURI_INTERNALS__.invoke(command);
    }
    function renderVersion(version) {
      var row = items();
      if (!row) { pendingVersion = version; return; }
      var chip = row.querySelector('[data-cez-version-chip]');
      if (!chip) {
        chip = document.createElement('button');
        chip.type = 'button';
        chip.setAttribute('data-cez-version-chip', '');
        chip.title = 'Switch cezar version';
        chip.onclick = function () { invoke('show_versions_menu'); };
        row.insertBefore(chip, row.firstChild);
      }
      chip.innerHTML = '<span style="font-family:ui-monospace,Menlo,monospace;font-weight:500">v' + version +
        '</span><span style="font-size:8px;opacity:.7">▼</span>';
    }
    function renderPill(version) {
      var row = items();
      if (!row) { pendingUpdate = version; return; }
      if (row.querySelector('[data-cez-update-pill]')) return;
      var pill = document.createElement('button');
      pill.type = 'button';
      pill.setAttribute('data-cez-update-pill', '');
      pill.title = 'Update cezar to v' + version + ' and restart';
      pill.innerHTML = '<span style="width:5px;height:5px;border-radius:50%;background:#fbbf24;animation:cezPulse 1.6s ease-in-out infinite"></span>' +
        'Update cezar <span style="font-family:ui-monospace,Menlo,monospace;font-weight:500;opacity:.7">v' + version + '</span>';
      pill.onclick = function () {
        pill.disabled = true;
        pill.style.opacity = '.6';
        invoke('update_cezar_command');
      };
      row.appendChild(pill);
    }
    function legacy() {
      // A desktop-aware cockpit shows its own controls — never two sets.
      return !document.querySelector('[data-slot="desktop-titlebar"]');
    }
    // `offer_update` / `offer_version` (Rust) call these once the shell knows.
    window.__CEZ_DESKTOP__.showUpdate = function (version) {
      if (version && legacy()) renderPill(version);
    };
    window.__CEZ_DESKTOP__.showVersion = function (version) {
      if (version && legacy()) renderVersion(version);
    };

    // A cockpit that knows about the shell paints its own transparent title strip
    // (`data-slot="desktop-titlebar"`). One that predates it does not, and the traffic lights
    // would land on its brand row — so once the page has rendered, give it a transparent strip
    // and inset its columns 28px, so they paint the band in their own (live) theme colours.
    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      if (document.querySelector('[data-slot="desktop-titlebar"]')) { clearInterval(timer); return; }
      var shell = document.querySelector('[data-slot="app-shell"]');
      if (!shell) { if (attempts > 40) clearInterval(timer); return; }
      clearInterval(timer);
      // Transparent strip + each column padded 28px: the columns paint the band in their OWN
      // theme colours, so a light/dark switch in the cockpit changes the band with it — a
      // colour read once here would not.
      var strip = document.createElement('div');
      strip.setAttribute('data-tauri-drag-region', '');
      strip.setAttribute('data-cez-legacy-titlebar', '');
      strip.style.cssText = 'position:fixed;top:0;left:0;right:0;height:28px;z-index:2147483000;' +
        '-webkit-user-select:none;user-select:none;';
      shell.appendChild(strip);
      var style = document.createElement('style');
      style.textContent =
        // The cockpit's columns — never the strip and the row this script adds beside them,
        // which are `div`s under the same parent: inset too, the row grew to 28px and pushed
        // the version chip out of the band, onto the brand row.
        '[data-slot="app-shell"]>aside[data-slot="sidebar"],' +
        '[data-slot="app-shell"]>div:not([data-cez-legacy-titlebar]):not([data-cez-titlebar-items]){padding-top:28px!important}' +
        '[data-slot="sidebar-content"]>div:first-child{padding-top:6px!important}';
      document.head.appendChild(style);
      if (pendingVersion) { var v = pendingVersion; pendingVersion = null; renderVersion(v); }
      if (pendingUpdate) { var u = pendingUpdate; pendingUpdate = null; renderPill(u); }
    }, 100);
  })();
"#;

/// Runs in every frame; acts only in a DIRECT child of the cockpit — the task Preview's page. It
/// reports where that page is after it moves without a load (`pushState`, `replaceState`, a hash
/// change), so the Preview's address bar and Reload follow it. Same protocol as the Design Mode
/// picker's copy (`packages/cezar/src/server/preview/location-reporter.ts`); it only reports,
/// to the parent's own origin, and only when that parent is a cockpit origin.
const FRAME_SCRIPT: &str = r#"
  (function () {
    if (window.parent === window || window.parent !== window.top || window.__cezarLocation) return;
    var ancestors = location.ancestorOrigins;
    var parentOrigin = ancestors && ancestors.length > 0 ? ancestors[0] : null;
    if (!parentOrigin || !/^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/.test(parentOrigin)) return;
    window.__cezarLocation = true;
    var last = null;
    var length = history.length;
    function report(how) {
      var url = location.href;
      if (url === last) return;
      last = url;
      length = history.length;
      try { window.parent.postMessage({ source: 'cezar-preview', type: 'location', url: url, how: how }, parentOrigin); } catch (e) {}
    }
    function wrap(name, how) {
      var original = history[name];
      if (typeof original !== 'function') return;
      history[name] = function () {
        var result = original.apply(this, arguments);
        report(how);
        return result;
      };
    }
    wrap('pushState', 'push');
    wrap('replaceState', 'replace');
    function moved() { report(history.length > length ? 'push' : 'pop'); }
    window.addEventListener('popstate', moved);
    window.addEventListener('hashchange', moved);
    report('load');
  })();
"#;

/// Client-side navigation to the active project's `/new` (react-router follows `popstate`), so
/// the cockpit keeps its state instead of reloading. A legacy flat `/new` redirects to the boot
/// project. The composer focuses itself on mount.
const OPEN_NEW_TASK_SCRIPT: &str = r#"
  (function () {
    var scope = location.pathname.match(/^\/p\/[^/]+/);
    var to = (scope ? scope[0] : '') + '/new';
    if (location.pathname === to) {
      var box = document.querySelector('[data-slot="composer"] textarea');
      if (box) box.focus();
      return;
    }
    history.pushState(null, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: null }));
  })();
"#;

fn platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

fn build_main_window(app: &AppHandle, shell: &Arc<Shell>) -> tauri::Result<WebviewWindow> {
    let shell_for_navigation = shell.clone();
    let shell_for_page_load = shell.clone();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Cezar")
        .inner_size(1360.0, 900.0)
        .min_inner_size(720.0, 480.0)
        .center()
        // Hidden until the saved geometry is applied, so the window never flashes at the
        // default size and position before jumping to where the user left it.
        .visible(false)
        .initialization_script(INIT_SCRIPT.replace("__PLATFORM__", platform_name()))
        .initialization_script_for_all_frames(FRAME_SCRIPT)
        // The cockpit's own drag-and-drop (view tabs onto the workspace, column headers, files into
        // the composer) is HTML5; Tauri's native file-drop handler swallows those events on macOS.
        .disable_drag_drop_handler()
        // One window, on purpose. Anything that asks for another — `target="_blank"` links (the
        // cockpit's PR and tracker links), `window.open`, the context menu's "Open Link in New
        // Window" — goes to the default browser instead of silently doing nothing.
        .on_new_window(|url, _features| {
            open_url(url.as_str());
            tauri::webview::NewWindowResponse::Deny
        })
        // wry asks this for EVERY frame on macOS and Linux, with no way to tell which one — so a
        // web address must pass here, or the task Preview's iframe can never load. A web page
        // reaching the WINDOW itself is caught at `on_page_load` below instead.
        .on_navigation(move |url| {
            if is_own_origin(url, shell_for_navigation.port.load(Ordering::SeqCst)) || may_be_a_frame(url) {
                return true;
            }
            open_url(url.as_str());
            false
        })
        // Main frame only. The window stays the cockpit (and the splash): any other page —
        // another server on this machine included — is handed to the browser and the window goes
        // back to where it was. The shell is not a general browser.
        .on_page_load(move |window, payload| {
            let url = payload.url();
            if is_own_origin(url, shell_for_page_load.port.load(Ordering::SeqCst)) {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    *shell_for_page_load.cockpit_url.lock().unwrap() = Some(url.clone());
                    // A reload or a sidecar restart must not lose the "Update ready" card.
                    if let Some(version) = shell_for_page_load.shell_update.ready_version() {
                        offer_shell_update(&window, &version);
                    }
                    #[cfg(target_os = "macos")]
                    notify::cockpit_loaded(&window);
                }
                return;
            }
            open_url(url.as_str());
            let back = shell_for_page_load.cockpit_url.lock().unwrap().clone();
            if let Some(back) = back.or_else(|| url::Url::parse(app_origin()).ok()) {
                let _ = window.navigate(back);
            }
        });
    // macOS: no title text; the traffic lights keep their NATIVE placement (a standard title bar
    // is 28pt tall and puts them at the system offset) and float over the 28px band the cockpit
    // paints at the top (`data-slot="desktop-titlebar"`). Native geometry, not ours — the
    // lights then sit exactly where every other app's do.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let window = builder.build()?;
    let restored = apply_saved_geometry(&window);
    let _ = window.show();
    // macOS resolves a hidden window's screen lazily; re-assert the position once it is on
    // screen so the first paint lands where it should, not where AppKit cascaded it.
    if let Some((x, y)) = restored {
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
    if cfg!(debug_assertions) {
        let probe = window.clone();
        std::thread::spawn(move || {
            for delay in [0u64, 500, 1500, 4000] {
                std::thread::sleep(Duration::from_millis(delay));
                if let (Ok(position), Ok(size), Ok(scale)) = (probe.outer_position(), probe.inner_size(), probe.scale_factor()) {
                    let position = position.to_logical::<f64>(scale);
                    let size = size.to_logical::<f64>(scale);
                    eprintln!("[geometry] +{delay}ms at ({}, {}) {}x{} scale {scale}", position.x, position.y, size.width, size.height);
                }
            }
        });
    }
    Ok(window)
}

/// The global shortcut lands here: the main window comes forward, on the new-task composer once
/// the cockpit is up (before that, on the splash that says why it is not).
fn open_new_task(app: &AppHandle, shell: &Shell) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let on_cockpit = window
        .url()
        .map(|url| url.scheme() == "http" && is_own_origin(&url, shell.port.load(Ordering::SeqCst)))
        .unwrap_or(false);
    if on_cockpit {
        let _ = window.eval(OPEN_NEW_TASK_SCRIPT);
    }
}

fn build_menu(app: &AppHandle, shell: &Shell) -> tauri::Result<()> {
    let update_item = MenuItem::with_id(app, "update-cezar", "Update cezar to latest…", true, None::<&str>)?;
    let open_item = MenuItem::with_id(app, "open-browser", "Open view in browser", true, Some("CmdOrCtrl+Shift+O"))?;
    *shell.open_item.lock().unwrap() = Some(open_item.clone());
    let versions_menu = Submenu::with_id(app, "versions", "Versions", true)?;
    *shell.versions_menu.lock().unwrap() = Some(versions_menu.clone());
    refresh_versions_menu(app, shell);
    let about = PredefinedMenuItem::about(app, None, None)?;
    let separators = [PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?];
    let (hide, hide_others, quit) = (PredefinedMenuItem::hide(app, None)?, PredefinedMenuItem::hide_others(app, None)?, PredefinedMenuItem::quit(app, None)?);
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&about, &separators[0], &update_item, &versions_menu, &open_item];
    // The terminal command (`cli_command.rs`): the bundle's shim linked onto the PATH, like VS Code's `code`.
    #[cfg(target_os = "macos")]
    let cli_items = (
        PredefinedMenuItem::separator(app)?,
        MenuItem::with_id(app, "install-cli", "Install 'cez' command in PATH…", true, None::<&str>)?,
        MenuItem::with_id(app, "uninstall-cli", "Uninstall 'cez' command", true, None::<&str>)?,
    );
    #[cfg(target_os = "macos")]
    items.extend([&cli_items.0 as &dyn IsMenuItem<tauri::Wry>, &cli_items.1, &cli_items.2]);
    items.extend([&separators[1] as &dyn IsMenuItem<tauri::Wry>, &hide, &hide_others, &separators[2], &quit]);
    let app_menu = Submenu::with_items(app, "Cezar", true, &items)?;
    // Without an Edit menu the webview has no Cmd+C / Cmd+V on macOS.
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])?)?;
    Ok(())
}

/// One installed managed version, as the Versions submenu lists it.
struct InstalledVersion {
    id: String,
    label: String,
    active: bool,
    version: String,
    /// Installed from the registry, not a linked checkout or a PR build.
    registry: bool,
}

/// Every complete install under `~/.cezar/versions` (a manifest AND an entry file), newest
/// install first — the same rule as cezar's own `listInstalled`.
fn installed_versions() -> Vec<InstalledVersion> {
    let dir = cezar_home().join("versions");
    let active = active_id(&dir);
    let mut rows: Vec<(String, InstalledVersion)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if id == "current" || id.starts_with('.') {
                continue;
            }
            let manifest = std::fs::read_to_string(entry.path().join(".cezar-install.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
            let Some(manifest) = manifest else { continue };
            if !entry.path().join("node_modules").join("@open-mercato").join("cezar").join("dist").join("index.js").is_file() {
                continue;
            }
            let version = manifest.get("version").and_then(|v| v.as_str()).unwrap_or(&id).to_string();
            let source = manifest.get("source").and_then(|v| v.as_str()).unwrap_or("registry");
            let installed_at = manifest.get("installedAt").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let label = version_label(&version, source, manifest.get("branch").and_then(|v| v.as_str()));
            let registry = source == "registry";
            rows.push((installed_at, InstalledVersion { active: active.as_deref() == Some(id.as_str()), id, label, version, registry }));
        }
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0));
    rows.into_iter().map(|(_, row)| row).collect()
}

/// How the Versions submenu names an install: a local build says so, and a linked checkout
/// (`cezar link`, a worktree run in place) reads as its branch — that is what a developer
/// switching between task worktrees is looking for.
fn version_label(version: &str, source: &str, branch: Option<&str>) -> String {
    match (source, branch) {
        ("local", _) => format!("{version} (local build)"),
        ("link", Some(branch)) => format!("{branch} — {version} (worktree)"),
        ("link", None) => format!("{version} (worktree)"),
        _ => version.to_string(),
    }
}

/// Rebuild the Versions submenu from disk: a check item per install, the active one checked.
fn refresh_versions_menu(app: &AppHandle, shell: &Shell) {
    let guard = shell.versions_menu.lock().unwrap();
    let Some(menu) = guard.as_ref() else { return };
    if let Ok(items) = menu.items() {
        for item in items {
            let _ = menu.remove(&item);
        }
    }
    let versions = installed_versions();
    if versions.is_empty() {
        if let Ok(item) = MenuItem::with_id(app, "versions-none", "No versions installed", false, None::<&str>) {
            let _ = menu.append(&item);
        }
        return;
    }
    for version in versions {
        if let Ok(item) = CheckMenuItem::with_id(app, format!("use-version:{}", version.id), &version.label, !version.active, version.active, None::<&str>) {
            let _ = menu.append(&item);
        }
    }
}

/// How long a stopping sidecar gets to run its own shutdown before it is killed. cezar's SIGTERM
/// handler flushes run state and sends its `app_stop` telemetry, bounded at 1.5 s.
#[cfg(target_os = "macos")]
const SIDECAR_STOP_GRACE: Duration = Duration::from_secs(2);

/// Stop the sidecar the way Ctrl-C in a terminal would: SIGTERM first, so cezar's own shutdown
/// runs (`store.flush()`, the `app_stop` event), then SIGKILL if it is still there after
/// `SIDECAR_STOP_GRACE`. A bare `kill()` is SIGKILL — it skipped all of that. Only macOS links
/// `libc` (Cargo.toml); elsewhere this keeps the hard kill.
fn stop_sidecar(child: &mut Child) {
    stop_sidecar_with(child, |pid| persist_sidecar_line(&stopped_by_app_line(pid)));
}

fn stop_sidecar_with(child: &mut Child, on_stop: impl FnOnce(u32)) {
    // If the cockpit already exited (e.g. SIGKILL just before Quit), do not claim the app stopped
    // it — the next boot should still report the unclean shutdown.
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    on_stop(child.id());
    #[cfg(target_os = "macos")]
    {
        // SAFETY: `kill(2)` on our own child's pid; a pid that already exited is a harmless ESRCH.
        if unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) } == 0 {
            let deadline = Instant::now() + SIDECAR_STOP_GRACE;
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    let _ = child.kill();
}

/// Point `current` at an installed id (atomic rename over the old link) and relaunch.
fn switch_version(shell: &Shell, id: &str) -> bool {
    let dir = cezar_home().join("versions");
    if !dir.join(id).join("node_modules").join("@open-mercato").join("cezar").join("dist").join("index.js").is_file() {
        return false;
    }
    if activate(&dir, id).is_err() {
        return false;
    }
    let mut guard = shell.child.lock().unwrap();
    if let Some(child) = guard.as_mut() {
        shell.restart_requested.store(true, Ordering::SeqCst);
        stop_sidecar(child);
    }
    true
}

/// The legacy strip's "Update cezar" button lands here (capability: `allow-update-cezar` for
/// the cockpit's origin). Same flow as the menu item.
#[tauri::command]
fn update_cezar_command(app: AppHandle, window: WebviewWindow, shell: tauri::State<'_, Arc<Shell>>) {
    if !caller_is_trusted(&window, &shell) {
        return;
    }
    let app = app.clone();
    let shell = shell.inner().clone();
    std::thread::spawn(move || update_cezar(&app, &shell, "Updating cezar…"));
}

/// semver-ish ordering for what cezar publishes (`0.11.1`, `0.11.1-nightly.20260924.49`):
/// numeric core, a release above any prerelease of the same core, then identifiers. A
/// checkout's `0.15.2-dev` (#1530, display only) reads as its release, never as older.
fn version_newer(candidate: &str, current: &str) -> bool {
    fn parse(raw: &str) -> Option<([u64; 3], Vec<String>)> {
        let raw = raw.trim().trim_start_matches('v').split('+').next()?;
        let (core, pre) = match raw.split_once('-') {
            Some((core, "dev")) => (core, Vec::new()),
            Some((core, pre)) => (core, pre.split('.').map(str::to_owned).collect::<Vec<_>>()),
            None => (raw, Vec::new()),
        };
        let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
        Some(([parts.next()??, parts.next()??, parts.next()??], pre))
    }
    let (Some((a, pa)), Some((b, pb))) = (parse(candidate), parse(current)) else { return false };
    if a != b {
        return a > b;
    }
    match (pa.is_empty(), pb.is_empty()) {
        (true, true) => false,
        (true, false) => true,
        (false, true) => false,
        (false, false) => {
            for (x, y) in pa.iter().zip(pb.iter()) {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                    (Ok(_), Err(_)) => std::cmp::Ordering::Less,
                    (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
                    _ => x.cmp(y),
                };
                if ord != std::cmp::Ordering::Equal {
                    return ord == std::cmp::Ordering::Greater;
                }
            }
            pa.len() > pb.len()
        }
    }
}

/// Ask npm (through the login shell, so registry config and auth apply) what the channel's
/// dist-tag points at, and remember it when it is newer than the running sidecar. Silent on
/// any failure — offline is "nothing to offer".
fn check_cezar_update(app: &AppHandle, shell: &Shell) {
    let running = shell.running_version.lock().unwrap().clone();
    let Some(running) = running else { return };
    let Some(tag) = release_tag() else { return };
    let Some(latest) = channel_latest(tag) else { return };
    let newer = version_newer(&latest, &running).then_some(latest);
    *shell.update_available.lock().unwrap() = newer.clone();
    if let (Some(version), Some(window)) = (newer, app.get_webview_window("main")) {
        offer_update(&window, &version);
    }
}

/// What the channel's dist-tag points at, through npm (so registry config and auth apply).
fn channel_latest(tag: &str) -> Option<String> {
    let mut command = tool_command(npm_program(), &["view", &format!("{PACKAGE}@{tag}"), "version", "--json"]);
    command.stdin(Stdio::null());
    let (_, raw) = output_with_timeout(&mut command, RESTART_CHECK_TIMEOUT)?;
    serde_json::from_str::<serde_json::Value>(raw.trim()).ok().and_then(|value| match value {
        serde_json::Value::String(v) => Some(v),
        serde_json::Value::Array(items) => items.into_iter().filter_map(|v| v.as_str().map(str::to_owned)).last(),
        _ => None,
    })
}

/// Whether the legacy strip's version chip has anything to offer.
fn switcher_has_choices(installed: usize) -> bool {
    installed > 1
}

/// Tell the page which version runs. The desktop-aware cockpit ignores this (it paints its own
/// chip); a legacy one grows the switcher in its strip.
fn offer_version(window: &WebviewWindow, version: &str) {
    let _ = window.eval(&format!(
        "window.__CEZ_DESKTOP__ && window.__CEZ_DESKTOP__.showVersion && window.__CEZ_DESKTOP__.showVersion({})",
        js_string(version)
    ));
}

/// The title strip's version chip (legacy cockpits) lands here: pop the Versions list up as a
/// native menu at the pointer. Menus are main-thread objects, commands are not.
#[tauri::command]
fn show_versions_menu(app: AppHandle, window: WebviewWindow, shell: tauri::State<'_, Arc<Shell>>) {
    if !caller_is_trusted(&window, &shell) {
        return;
    }
    use tauri::menu::ContextMenu;
    let shell = shell.inner().clone();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        refresh_versions_menu(&handle, &shell);
        if let Some(menu) = shell.versions_menu.lock().unwrap().as_ref() {
            let _ = menu.popup(window.as_ref().window().clone());
        }
    });
}

fn offer_update(window: &WebviewWindow, version: &str) {
    let _ = window.eval(&format!(
        "window.__CEZ_DESKTOP__ && window.__CEZ_DESKTOP__.showUpdate && window.__CEZ_DESKTOP__.showUpdate({})",
        js_string(version)
    ));
}

/// The chords that reach the window from ANY app: ⌃⌥↑ / ⌃⌥↓ step to the previous / next task
/// that needs you (spec 2026-10-17-task-palette § Switching by arrow). ⌃⌥ because ⌥-arrows alone
/// are every text field's paragraph jump, and a global registration takes them from every app.
const TASK_SWITCH_SHORTCUTS: [(Code, &str); 2] = [(Code::ArrowUp, "previous"), (Code::ArrowDown, "next")];

/// What the shell runs in the page on a press: the cockpit does the stepping
/// (`use-task-switch-shortcut.ts` listens); a cockpit that predates the event ignores it.
fn task_switch_script(direction: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('cezar:switch-task', {{ detail: {} }}))",
        js_string(direction)
    )
}

/// Registers the global task-switch chords. Another app may already own one — then that chord
/// is logged and skipped; the in-window ⌥-arrows still work.
fn register_task_switch_shortcuts(app: &AppHandle) {
    for (code, direction) in TASK_SWITCH_SHORTCUTS {
        let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), code);
        let registered = app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.eval(&task_switch_script(direction));
            }
        });
        if let Err(error) = registered {
            eprintln!("[shortcut] ctrl+alt+{direction} task switch not registered: {error}");
        }
    }
}

pub fn run() {
    if let Err(error) = child_process::prepare_tauri_environment() {
        eprintln!("could not start desktop with a filtered environment: {error}");
        std::process::exit(1);
    }
    telemetry::install_panic_hook();
    let shell = Arc::new(Shell {
        child: Mutex::new(None),
        review_session: Mutex::new(None),
        port: AtomicU16::new(0),
        restart_requested: AtomicBool::new(false),
        updating: AtomicBool::new(false),
        open_item: Mutex::new(None),
        versions_menu: Mutex::new(None),
        geometry_dirty: AtomicBool::new(false),
        running_version: Mutex::new(None),
        update_available: Mutex::new(None),
        supervising: AtomicBool::new(false),
        restarting: AtomicBool::new(false),
        cockpit_url: Mutex::new(None),
        shell_update: shell_update::Pending::default(),
    });
    let shell_for_setup = shell.clone();
    let shell_for_menu = shell.clone();
    let shell_for_run = shell.clone();
    let shell_for_events = shell.clone();
    // SIGTERM/SIGINT (a `kill`, a logout, a supervisor of our own) never reach Tauri's Exit
    // event, and a cezar older than the parent watch would then outlive us — take the sidecar
    // down here, then leave.
    let shell_for_signal = shell.clone();
    let _ = ctrlc::set_handler(move || {
        if let Some(mut child) = shell_for_signal.child.lock().unwrap().take() {
            stop_sidecar(&mut child);
            let _ = child.wait();
        }
        std::process::exit(0);
    });

    let shell_for_state = shell.clone();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(notch::on_page_crashed);
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            update_cezar_command,
            restart_app,
            restart_to_update,
            show_versions_menu,
            send_error_report,
            review_approval::review_receipt,
            #[cfg(target_os = "macos")]
            notch::notch_ready,
            #[cfg(target_os = "macos")]
            notch::notch_report_shape,
            #[cfg(target_os = "macos")]
            notch::notch_expand,
            #[cfg(target_os = "macos")]
            notch::notch_open_manager,
            #[cfg(target_os = "macos")]
            notch::notch_enabled,
            #[cfg(target_os = "macos")]
            notch::set_notch_enabled,
        ])
        .setup(move |app| {
            app.manage(shell_for_state.clone());
            let handle = app.handle().clone();
            build_main_window(&handle, &shell_for_setup)?;
            build_menu(&handle, &shell_for_setup)?;
            register_global_shortcuts(&handle, &shell_for_setup);
            #[cfg(target_os = "macos")]
            notch::start(&handle, shell_for_setup.clone());
            #[cfg(target_os = "macos")]
            notify::start(&handle);
            let shell = shell_for_setup.clone();
            let supervisor_handle = handle.clone();
            std::thread::spawn(move || supervise(supervisor_handle, shell));
            // Geometry writer: coalesces the burst of move/resize events into one file write.
            let shell = shell_for_setup.clone();
            let writer_handle = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(400));
                if shell.geometry_dirty.swap(false, Ordering::SeqCst) {
                    if let Some(window) = writer_handle.get_webview_window("main") {
                        save_geometry(&window);
                    }
                }
            });
            // The shell updates ITSELF rarely (spec 2026-09-25-desktop-distribution): check the
            // release manifest at launch and every few hours, fetch in the background, then offer
            // a restart. Never blocks startup; offline is a no-op.
            let shell = shell_for_setup.clone();
            std::thread::spawn(move || shell_update_loop(handle, shell));
            Ok(())
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            id if id.starts_with("use-version:") => {
                let target = id["use-version:".len()..].to_string();
                let app = app.clone();
                let shell = shell_for_menu.clone();
                std::thread::spawn(move || {
                    if let Some(window) = app.get_webview_window("main") {
                        splash_reset(&window, "Switching cezar…", &format!("Activating {target}."));
                    }
                    if !switch_version(&shell, &target) {
                        refresh_versions_menu(&app, &shell);
                    }
                });
            }
            #[cfg(target_os = "macos")]
            id @ ("install-cli" | "uninstall-cli") => {
                let Ok(resources) = app.path().resource_dir() else { return };
                let shim_dir = resources.join("bin");
                let install = id == "install-cli";
                // osascript dialogs block until answered: never on the main thread.
                std::thread::spawn(move || if install { cli_command::install(shim_dir) } else { cli_command::uninstall(shim_dir) });
            }
            "update-cezar" => {
                let app = app.clone();
                let shell = shell_for_menu.clone();
                std::thread::spawn(move || update_cezar(&app, &shell, "Updating cezar…"));
            }
            "open-browser" => {
                // The page the window is showing right now — route and all — so the browser tab
                // lands on the same task, not the cockpit's front door. The splash (a
                // `tauri://` page) falls back to the cockpit root on the live port.
                let current = app
                    .get_webview_window("main")
                    .and_then(|window| window.url().ok())
                    .filter(|url| url.scheme() == "http")
                    .map(browser_url);
                let port = shell_for_menu.port.load(Ordering::SeqCst);
                match current {
                    Some(url) => open_url(&url),
                    None if port != 0 => open_url(&format!("http://localhost:{port}")),
                    None => {}
                }
            }
            _ => {}
        })
        .on_window_event(move |window, event| {
            // Everything below is the main window's; the notch panel never moves on its own account.
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(position) => {
                    if cfg!(debug_assertions) {
                        eprintln!("[geometry] moved to physical ({}, {}) scale {:?}", position.x, position.y, window.scale_factor().ok());
                    }
                    shell_for_events.geometry_dirty.store(true, Ordering::SeqCst);
                }
                WindowEvent::Resized(size) => {
                    if cfg!(debug_assertions) {
                        eprintln!("[geometry] resized to physical {}x{}", size.width, size.height);
                    }
                    shell_for_events.geometry_dirty.store(true, Ordering::SeqCst);
                }
                // `cezar link` / `cezar use` in a terminal change what is installed behind the
                // app's back; coming back to the window is the moment the list must be true.
                WindowEvent::Focused(true) => {
                    let app = window.app_handle().clone();
                    let shell = shell_for_events.clone();
                    let _ = window.app_handle().run_on_main_thread(move || refresh_versions_menu(&app, &shell));
                }
                WindowEvent::CloseRequested { .. } => {
                    if let Some(webview) = window.get_webview_window("main") {
                        save_geometry(&webview);
                    }
                }
                _ => {}
            }
            // macOS convention: closing the window keeps the app (and the agents it is running)
            // alive in the Dock; Cmd+Q quits.
            #[cfg(target_os = "macos")]
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build the cezar desktop shell")
        .run(move |app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            RunEvent::Exit => {
                if let Some(window) = app.get_webview_window("main") {
                    save_geometry(&window);
                }
                if let Some(mut child) = shell_for_run.child.lock().unwrap().take() {
                    stop_sidecar(&mut child);
                    let _ = child.wait();
                }
                // A plain quit applies a fetched update the platform could not install in place
                // (Windows), so the next launch runs it. The installer must not relaunch us.
                install_deferred_shell_update(&shell_for_run, false);
            }
            _ => {}
        });
}

/// The shell's system-wide chords: new task and the task switch. Another app may already own a
/// combination; the shell then runs without it rather than failing to start.
fn register_global_shortcuts(app: &AppHandle, shell: &Arc<Shell>) {
    if let Err(error) = app.plugin(tauri_plugin_global_shortcut::Builder::new().build()) {
        eprintln!("[shortcut] global shortcuts unavailable: {error}");
        return;
    }
    let shell = shell.clone();
    let registered = app.global_shortcut().on_shortcut(NEW_TASK_SHORTCUT, move |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            open_new_task(app, &shell);
        }
    });
    if let Err(error) = registered {
        eprintln!("[shortcut] {NEW_TASK_SHORTCUT} is taken by another app: {error}");
    }
    register_task_switch_shortcuts(app);
}

/// Whether this shell updates itself: never a debug build, nor one run with
/// `CEZ_DESKTOP_NO_UPDATE=1` (development builds point at a checkout and must not replace
/// themselves).
fn shell_updates_enabled() -> bool {
    std::env::var_os("CEZ_DESKTOP_NO_UPDATE").is_none() && !cfg!(debug_assertions)
}

/// The shell's self-update: at launch, then every `CHECK_INTERVAL` while the app runs. Checking
/// only at launch is what took two restarts — the first one merely fetched the release (spec
/// 2026-09-25-desktop-distribution § Shell auto-update). It never restarts under the user: a
/// running task is never interrupted by the shell; the page offers "Restart now" instead.
fn shell_update_loop(app: AppHandle, shell: Arc<Shell>) {
    if !shell_updates_enabled() {
        return;
    }
    loop {
        tauri::async_runtime::block_on(fetch_shell_update(&app, &shell));
        std::thread::sleep(shell_update::CHECK_INTERVAL);
    }
}

/// Fetch a newer shell and put it in place: installed right away where the platform replaces
/// the app in place (macOS, Linux AppImage), held as verified bytes on Windows, whose installer
/// exits the app — that one runs on "Restart now" or on quit. Then tell the page.
async fn fetch_shell_update(app: &AppHandle, shell: &Shell) {
    use tauri_plugin_updater::UpdaterExt;
    let Ok(updater) = app.updater() else { return };
    let Ok(Some(update)) = updater.check().await else { return };
    if !shell.shell_update.begin(&update.version) {
        return;
    }
    let ready = if cfg!(windows) {
        match update.download(|_, _| {}, || {}).await {
            Ok(bytes) => shell.shell_update.finish(true, Some((update, bytes))),
            Err(_) => shell.shell_update.finish(false, None),
        }
    } else {
        // Download and install as two steps, so "Restart now" can tell which one runs: only the
        // install replaces the app, and a restart that gave up on the download stops it here.
        let ok = match update.download(|_, _| {}, || {}).await {
            Ok(bytes) => shell.shell_update.start_install() && update.install(bytes).is_ok(),
            Err(_) => false,
        };
        shell.shell_update.finish(ok, None)
    };
    if let (Some(version), Some(window)) = (ready, app.get_webview_window("main")) {
        offer_shell_update(&window, &version);
    }
}

/// The page's "Update ready" card (`showShellUpdate` in `INIT_SCRIPT`); the splash ignores it.
fn offer_shell_update(window: &WebviewWindow, version: &str) {
    let _ = window.eval(&format!(
        "window.__CEZ_DESKTOP__ && window.__CEZ_DESKTOP__.showShellUpdate && window.__CEZ_DESKTOP__.showShellUpdate({})",
        js_string(version)
    ));
}

/// The card's "Restart now": one restart that starts the new shell AND, when the channel has a
/// newer cezar for the install the user runs, that one too — never two restarts for one release.
#[tauri::command]
fn restart_to_update(app: AppHandle, window: WebviewWindow, shell: tauri::State<'_, Arc<Shell>>) -> Result<(), String> {
    if !caller_is_trusted(&window, &shell) {
        return Err("not allowed".into());
    }
    // Rejected, so the card re-enables its button instead of waiting on nothing.
    if shell.shell_update.ready_version().is_none() {
        return Err("no update is ready".into());
    }
    if shell.restarting.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let shell = shell.inner().clone();
    std::thread::spawn(move || {
        settle_shell_update_fetch(&shell, &window);
        let version = shell.shell_update.ready_version().unwrap_or_default();
        splash_reset(&window, "Restarting to update…", &format!("cezar desktop {version}"));
        // Taken first: the supervisor then sees a quit, not a crash, and relaunches nothing.
        if let Some(mut child) = shell.child.lock().unwrap().take() {
            stop_sidecar(&mut child);
            let _ = child.wait();
        }
        if cli_update_rides_along(&shell) {
            update_cezar(&app, &shell, "Updating cezar…");
        }
        splash_reset(&window, "Restarting cezar…", "");
        install_deferred_shell_update(&shell, true);
        app.restart();
    });
    Ok(())
}

/// How long a restart waits for a newer shell still downloading.
const RESTART_FETCH_WAIT: Duration = Duration::from_secs(5 * 60);

/// Before any restart: macOS and Linux install in place at the end of a fetch, and restarting
/// mid-replace could start a half-swapped app. A download is waited on up to the limit and then
/// abandoned (it never installs); an install is always waited out. Windows only holds bytes.
fn settle_shell_update_fetch(shell: &Shell, window: &WebviewWindow) {
    if !cfg!(windows) && shell.shell_update.is_fetching() {
        splash_reset(window, "Finishing the update…", "");
        shell.shell_update.wait_for_fetch(RESTART_FETCH_WAIT, Duration::from_millis(250));
    }
}

/// The fetched update the platform could not install in place (Windows). Its installer exits
/// this process; with `relaunch` it starts the new app itself. Taken once, so the `Exit` that a
/// restart passes through never runs it a second time.
fn install_deferred_shell_update(shell: &Shell, relaunch: bool) {
    if let Some(shell_update::Ready { deferred: Some((update, bytes)), .. }) = shell.shell_update.take_deferred() {
        let _ = update.restart_after_install(relaunch).install(bytes);
    }
}

/// `shell_update::cli_rides_along` over what this machine has: the newer cezar the half-hourly
/// check found, and only over a registry install (a linked checkout stays linked).
fn cli_update_rides_along(shell: &Shell) -> bool {
    let installed: Vec<shell_update::Install> = installed_versions()
        .into_iter()
        .map(|row| shell_update::Install { version: row.version, active: row.active, registry: row.registry })
        .collect();
    let running = shell.running_version.lock().unwrap().clone();
    let available = shell.update_available.lock().unwrap().clone();
    shell_update::cli_rides_along(running.as_deref(), available.as_deref(), &installed)
}

/// Spawn → wait for health → show cockpit → wait for exit → relaunch on 75 (or on a requested
/// restart), report otherwise. A missing install is installed first.
fn supervise(app: AppHandle, shell: Arc<Shell>) {
    if shell.supervising.swap(true, Ordering::SeqCst) {
        return;
    }
    struct Done<'a>(&'a Shell);
    impl Drop for Done<'_> {
        fn drop(&mut self) {
            self.0.supervising.store(false, Ordering::SeqCst);
        }
    }
    let _done = Done(&shell);
    let window = loop {
        if let Some(window) = app.get_webview_window("main") {
            break window;
        }
        std::thread::sleep(Duration::from_millis(50));
    };

    // Everything below needs Node 20+: the install, the sidecar, the update check. Without it
    // the honest answer is a page that says so, with the download link and a retry — not npm's
    // "command not found" three layers down.
    if !require_node(&window) {
        return;
    }

    // The sidecar a restart replaced, once `try_wait` reaped it: the next one may adopt its
    // leftover agents (`takeRestartPredecessor` in task-processes.ts).
    let mut predecessor: Option<u32> = None;
    let mut port_retries = 0u8;
    loop {
        let entry = match resolve_entry() {
            Some(entry) => entry,
            None => {
                // First launch on this machine: the supervisor puts a cezar in place itself.
                if !update_cezar(&app, &shell, "Installing cezar…") {
                    return;
                }
                match resolve_entry() {
                    Some(entry) => entry,
                    None => return,
                }
            }
        };
        let port = pick_port();
        shell.port.store(port, Ordering::SeqCst);
        if let Some(item) = shell.open_item.lock().unwrap().as_ref() {
            let _ = item.set_enabled(true);
        }
        let project = pick_project();
        refresh_versions_menu(&app, &shell);

        // Spawn first: the splash's navigation beat then overlaps Node's own start instead of
        // delaying it. The entry path goes to the sidecar log only, never on screen.
        let log: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        let review_session = review_approval::Session::new(port);
        let spawned = spawn_sidecar(&entry, port, project.as_deref(), predecessor.take(), log.clone(), review_session.as_ref());
        splash_reset(&window, "Starting cezar…", STARTING_DETAIL);
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => {
                fail(&window, "cezar could not start", &error, "", Some(Failure::new("sidecar_spawn_failed", &error)));
                return;
            }
        };
        let pid = child.id();

        let url = local_cockpit_url(port);
        if let Some(version) = wait_for_health(port, &mut child, HEALTH_TIMEOUT) {
            *shell.review_session.lock().unwrap() = review_session.filter(|session| session.verified_listener() && session.grant(&app).is_ok());
            *shell.running_version.lock().unwrap() = Some(version);
            *shell.update_available.lock().unwrap() = None;
            if let Ok(parsed) = url::Url::parse(&url) {
                let _ = window.navigate(parsed);
            }
            probe_ipc(&window);
            // Registry check for the legacy strip's button: now, then every half hour.
            let app = app.clone();
            let shell = shell.clone();
            let generation = pid;
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(4));
                // The chip is a SWITCHER: with one version installed it would open a list of
                // one. The version itself is already in the cockpit's sidebar and in the menu.
                if switcher_has_choices(installed_versions().len()) {
                    if let (Some(version), Some(window)) = (shell.running_version.lock().unwrap().clone(), app.get_webview_window("main")) {
                        offer_version(&window, &version);
                    }
                }
                check_cezar_update(&app, &shell);
                std::thread::sleep(Duration::from_secs(30 * 60));
                // A new sidecar starts its own checker; this one retires.
                let current = shell.child.lock().unwrap().as_ref().map(|child| child.id());
                if current != Some(generation) {
                    return;
                }
            });
        } else {
            if matches!(child.try_wait(), Ok(Some(status)) if status.code() == Some(0)) && attach_to_running(&window, &shell, &log) {
                return;
            }
            let tail = log.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
            // The port was free when picked and taken before node bound it: pick again (5af5aec6).
            if port_retries < PORT_RETRIES && matches!(child.try_wait(), Ok(Some(status)) if status.code() != Some(0)) && port_was_taken(&tail) {
                port_retries += 1;
                persist_sidecar_line(&format!("--- port {port} was taken before the cockpit bound it; trying another"));
                continue;
            }
            let failure = match child.try_wait() {
                Ok(Some(status)) => Failure::new("sidecar_exited_at_start", format!("The cockpit process exited with {status} before answering."))
                    .with("exit_code", status.code()),
                _ => Failure::new("sidecar_health_timeout", format!("No answer within {}s.", HEALTH_TIMEOUT.as_secs())),
            };
            fail(&window, "cezar did not come up", &with_log_hint(&format!("No answer on {url} within {}s (pid {pid}).", HEALTH_TIMEOUT.as_secs())), &tail, Some(failure));
            persist_sidecar_line(&stopped_by_app_line(pid));
            let _ = child.kill();
            return;
        }

        *shell.child.lock().unwrap() = Some(child);
        let status = loop {
            let mut guard = shell.child.lock().unwrap();
            match guard.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => break Some(status),
                    Ok(None) => {}
                    Err(_) => break None,
                },
                None => break None, // taken by Exit — the app is quitting
            }
            drop(guard);
            std::thread::sleep(Duration::from_millis(250));
        };
        *shell.child.lock().unwrap() = None;
        *shell.review_session.lock().unwrap() = None;
        if let Some(status) = status {
            persist_sidecar_line(&format!("--- cockpit process pid {pid} ended: {status}"));
        }

        let requested = shell.restart_requested.swap(false, Ordering::SeqCst);
        match status.and_then(|s| s.code()) {
            Some(RESTART_EXIT_CODE) => {
                predecessor = Some(pid);
                splash_reset(&window, "Restarting cezar…", "Switching to the newly activated version.");
                continue;
            }
            _ if requested => {
                predecessor = status.map(|_| pid);
                splash_reset(&window, "Restarting cezar…", "Switching to the newly installed version.");
                continue;
            }
            Some(0) if attach_to_running(&window, &shell, &log) => return,
            Some(code) => {
                let tail = log.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
                fail(&window, "cezar stopped", &with_log_hint(&stopped_detail(code)), &tail, stopped_failure(code));
                return;
            }
            // No exit code: a signal death (a stop, not silence), or no status at all because the
            // app is quitting and took the child.
            None => {
                if let Some(signal) = status.and_then(exit_signal) {
                    let tail = log.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
                    fail(&window, "cezar stopped", &with_log_hint(&killed_detail(signal)), &tail, Some(killed_failure(signal)));
                }
                return;
            }
        }
    }
}

// ---- Node.js — the one prerequisite ---------------------------------------------------------

/// Fresh ports tried after the cockpit lost the race for the one the shell picked.
const PORT_RETRIES: u8 = 2;

/// Whether the cockpit's own output says its port was already in use.
fn port_was_taken(log: &str) -> bool {
    log.contains("EADDRINUSE") || log.to_ascii_lowercase().contains("address already in use")
}

/// The `node` the shell runs: `CEZ_DESKTOP_NODE` when set (a path, or a bogus one to test the
/// missing-Node page), else whatever the user's PATH resolves.
fn node_program() -> String {
    std::env::var("CEZ_DESKTOP_NODE").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "node".into())
}

/// npm ships as a batch file on Windows; std runs those through `cmd` with its own escaping.
fn npm_program() -> &'static str {
    if cfg!(windows) {
        "npm.cmd"
    } else {
        "npm"
    }
}

/// Node 20+ reachable? Returns its version, or the reason it is not. Also decides the PATH every
/// later `tool_command` gets, so npm and the sidecar run the same Node this check found:
/// 1. the PATH the user's shell reports (cached from the first call);
/// 2. that PATH resolved AGAIN — Node may have been installed since (the splash's "Try again");
/// 3. the folders installers and version managers use, each `node` asked directly — a lazy nvm,
///    an rc file a login shell skips, an old system Node shadowing a new one;
/// 4. the managed runtime a previous launch downloaded (`~/.cezar/node`, #1403).
fn check_node() -> Result<String, String> {
    let first = node_version(tool_command(&node_program(), &["-p", "process.versions.node"]));
    if first.is_ok() || std::env::var_os("CEZ_DESKTOP_NODE").is_some_and(|v| !v.is_empty()) {
        return first;
    }
    set_tool_path(ToolPath { node_dir: None, base: resolve_base_path() });
    if let Ok(version) = node_version(tool_command(&node_program(), &["-p", "process.versions.node"])) {
        return Ok(version);
    }
    let env = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let managed = node_runtime::installed(&managed_node_root()).into_iter().map(|(_, dir)| node_runtime::bin_dir(&dir));
    match find_node_in(&candidate_node_dirs(&env).into_iter().chain(managed).collect::<Vec<_>>()) {
        Some((dir, version)) => {
            let base = tool_path().base;
            set_tool_path(ToolPath { node_dir: Some(dir), base });
            Ok(version)
        }
        None => first,
    }
}

/// Runs `node -p process.versions.node` and judges the answer.
fn node_version(mut command: ChildCommand) -> Result<String, String> {
    let not_found = || "Node.js was not found on your PATH.".to_string();
    let (success, stdout) = output_with_timeout(command.stdin(Stdio::null()), Duration::from_secs(30)).ok_or_else(not_found)?;
    let version = stdout.trim().to_string();
    if !success || version.is_empty() {
        return Err(not_found());
    }
    let major = version.split('.').next().and_then(|m| m.parse::<u32>().ok()).unwrap_or(0);
    if major < 20 {
        return Err(format!("Node.js {version} is installed, but cezar needs 20 or newer."));
    }
    Ok(version)
}

/// The first folder whose own `node` is 20+, asked directly rather than through any PATH.
fn find_node_in(dirs: &[PathBuf]) -> Option<(PathBuf, String)> {
    dirs.iter().find_map(|dir| {
        let mut command = command(dir.join(NODE_EXE));
        command.arg("-p").arg("process.versions.node");
        hide_console(&mut command);
        node_version(command).ok().map(|version| (dir.clone(), version))
    })
}

const NODE_EXE: &str = if cfg!(windows) { "node.exe" } else { "node" };

/// Waits at most `timeout` for `command`; `(exit success, stdout)`, or `None` when it could not
/// start or ran out of time (then it is killed). Stderr is discarded.
fn output_with_timeout(command: &mut ChildCommand, timeout: Duration) -> Option<(bool, String)> {
    let mut child = command.stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, output) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        let _ = sender.send(out);
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    // A background job the child started can hold stdout open past its exit.
    let out = output.recv_timeout(deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(500))).ok()?;
    Some((status.success(), out))
}

/// The failure page's "Restart cezar": first whatever might already fix it — a newer shell, a
/// newer cezar on the channel — then the whole app again, from a fresh process. Each update step
/// that fails or finds nothing just moves on; the restart always happens.
#[tauri::command]
fn restart_app(app: AppHandle, window: WebviewWindow, shell: tauri::State<'_, Arc<Shell>>) {
    if !caller_is_splash(&window) || shell.restarting.swap(true, Ordering::SeqCst) {
        return;
    }
    let shell = shell.inner().clone();
    std::thread::spawn(move || {
        splash_reset(&window, "Checking for updates…", "A newer version may already fix this.");
        // One fetched in the background is already in place (or held, on Windows); one still
        // downloading must not get a second install beside it — the restart takes what is ready.
        if shell.shell_update.ready_version().is_none() && !shell.shell_update.is_fetching() {
            install_shell_update_now(&app, &window);
        }
        // …and one installing in place right now must finish before the restart below.
        settle_shell_update_fetch(&shell, &window);
        update_cezar_if_newer(&app, &shell);
        splash_reset(&window, "Restarting cezar…", "");
        if let Some(mut child) = shell.child.lock().unwrap().take() {
            stop_sidecar(&mut child);
            let _ = child.wait();
        }
        install_deferred_shell_update(&shell, true);
        app.restart();
    });
}

/// The shell's own update, installed now rather than on the next launch — the restart that
/// follows starts it. Skipped where the background check is (`CEZ_DESKTOP_NO_UPDATE`, debug).
fn install_shell_update_now(app: &AppHandle, window: &WebviewWindow) {
    use tauri_plugin_updater::UpdaterExt;
    if !shell_updates_enabled() {
        return;
    }
    let Ok(updater) = app.updater() else { return };
    // Bounded: an unreachable update server must not keep the restart from happening. The
    // download itself is not — it shows on the splash and the update is worth having.
    let (found, check) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = found.send(tauri::async_runtime::block_on(updater.check()).ok().flatten());
    });
    let Ok(Some(update)) = check.recv_timeout(RESTART_CHECK_TIMEOUT) else { return };
    splash_reset(window, "Updating the app…", &format!("cezar desktop {}", update.version));
    let _ = tauri::async_runtime::block_on(update.download_and_install(|_, _| {}, || {}));
}

/// How long each update check on the way to a restart may take.
const RESTART_CHECK_TIMEOUT: Duration = Duration::from_secs(20);

/// A newer cezar on the update channel than the active install: put it in place before the
/// restart. Nothing installed yet is the supervisor's job on the way back up.
fn update_cezar_if_newer(app: &AppHandle, shell: &Shell) {
    let Some(tag) = release_tag() else { return };
    let Some(active) = active_id(&cezar_home().join("versions")) else { return };
    if check_node().is_err() {
        return;
    }
    if channel_latest(tag).is_some_and(|latest| version_newer(&latest, &active)) {
        update_cezar(app, shell, "Updating cezar…");
    }
}

/// Install from the shell needs Node too: check first; with none anywhere, download the managed
/// runtime; only when that fails too, show the dedicated page instead of letting npm fail with a
/// shell error. `CEZ_DESKTOP_NODE` names the node to use, so it never triggers a download.
fn require_node(window: &WebviewWindow) -> bool {
    let reason = match check_node() {
        Ok(_) => {
            update_managed_node_in_background();
            return true;
        }
        Err(reason) => reason,
    };
    if std::env::var_os("CEZ_DESKTOP_NODE").is_some_and(|v| !v.is_empty()) {
        fail(window, "cezar could not start Node.js", &reason, "", None);
        return false;
    }
    match install_managed_node(window) {
        Ok(bin) => {
            let base = tool_path().base;
            set_tool_path(ToolPath { node_dir: Some(bin), base });
            true
        }
        Err(error) => {
            let failure = Failure::new("managed_node_install_failed", &error).retriable().with("node.reason", reason.as_str());
            fail(window, "cezar could not set up Node.js", &format!("cezar runs on Node.js and could not download it: {error}"), "", Some(failure));
            false
        }
    }
}

fn managed_node_root() -> PathBuf {
    cezar_home().join("node")
}

/// First launch without Node: the newest LTS for this platform into `~/.cezar/node`, with the
/// download's progress on the splash. Returns the folder holding `node`.
fn install_managed_node(window: &WebviewWindow) -> Result<PathBuf, String> {
    let asset = node_runtime::current_asset().ok_or("nodejs.org has no build for this platform.")?;
    let root = managed_node_root();
    splash_reset(window, "Downloading Node.js…", "cezar runs on Node.js. None was found on this machine, so the app is getting its own.");
    let (version, sha) = node_runtime::resolve_release(&asset, None)?;
    splash_progress(window, 0.0, &format!("Node.js v{version}"));
    let mut last = Instant::now() - Duration::from_secs(1);
    let dir = node_runtime::install(
        &root,
        &version,
        &asset,
        &sha,
        |file| {
            node_runtime::fetch_archive(&version, &asset, file, &mut |done, total| {
                // One splash update every ~100ms, not one per network chunk.
                if last.elapsed() < Duration::from_millis(100) && total != Some(done) {
                    return;
                }
                last = Instant::now();
                let mb = |bytes: u64| bytes as f64 / 1_048_576.0;
                let (fraction, text) = match total {
                    Some(total) if total > 0 => (done as f64 / total as f64, format!("Node.js v{version}: {:.1} of {:.1} MB", mb(done), mb(total))),
                    _ => (-1.0, format!("Node.js v{version}: {:.1} MB", mb(done))),
                };
                splash_progress(window, fraction, &text);
            })
        },
        |bin| {
            splash_progress(window, 1.0, &format!("Checking Node.js v{version}…"));
            find_node_in(&[bin.to_path_buf()]).map(|_| ()).ok_or_else(|| "the downloaded Node.js does not run on this machine.".into())
        },
    )?;
    node_runtime::prune(&root, &dir);
    Ok(node_runtime::bin_dir(&dir))
}

/// When the managed runtime is the one in use: install the newest release of its major line for
/// the NEXT launch, and prune the rest. Silent — offline just means "not this time".
fn update_managed_node_in_background() {
    let root = managed_node_root();
    let Some(in_use) = tool_path().node_dir.filter(|dir| dir.starts_with(&root)) else { return };
    std::thread::spawn(move || {
        let installed = node_runtime::installed(&root);
        let Some((newest, _)) = installed.first() else { return };
        let (Some(asset), Some(major)) = (node_runtime::current_asset(), parse_node_version(newest).map(|v| v.0)) else { return };
        if let Ok((version, sha)) = node_runtime::resolve_release(&asset, Some(major)) {
            if parse_node_version(&version) > parse_node_version(newest) {
                let _ = node_runtime::install(
                    &root,
                    &version,
                    &asset,
                    &sha,
                    |file| node_runtime::fetch_archive(&version, &asset, file, &mut |_, _| {}),
                    |bin| find_node_in(&[bin.to_path_buf()]).map(|_| ()).ok_or_else(|| "does not run".into()),
                );
            }
        }
        node_runtime::prune(&root, &in_use);
    });
}

// ---- installing / updating cezar from the shell ------------------------------------------

/// Install the channel's newest cezar into the managed layout and make it current — the same
/// layout and manifest the cockpit's own updater writes, so the two never disagree. Streams
/// npm's output to the splash. On success with a sidecar running, asks the supervisor loop to
/// relaunch. Returns whether the install succeeded.
fn update_cezar(app: &AppHandle, shell: &Shell, title: &str) -> bool {
    // The development channel never replaces the build picked by hand; only a machine with no
    // cezar at all gets the newest release, so the app can start.
    let tag = match release_tag() {
        Some(tag) => tag,
        None if resolve_entry().is_none() => "latest",
        None => return false,
    };
    if shell.updating.swap(true, Ordering::SeqCst) {
        return false;
    }
    let Some(window) = app.get_webview_window("main") else {
        shell.updating.store(false, Ordering::SeqCst);
        return false;
    };
    let versions = cezar_home().join("versions");
    splash_reset(&window, title, &format!("{PACKAGE}@{tag}"));

    let mut lines: Vec<String> = Vec::new();
    let installed = install_into(&versions, |staging| {
        let spec = format!("{PACKAGE}@{tag}");
        let mut log = |line: &str| splash_log(&window, line);
        let first_attempt = lines.len();
        match npm_install(staging, &spec, None, &mut lines, &mut log) {
            // A root-owned ~/.npm (an old `sudo npm`) must not block the install (telemetry 7a3f659a).
            Err(_) if npm_cache_unwritable(&lines[first_attempt..]) => {
                let cache = npm_fallback_cache();
                log(&format!("npm's cache is not writable; retrying with {}", cache.display()));
                npm_install(staging, &spec, Some(&cache), &mut lines, &mut log)
            }
            other => other,
        }
    });
    let ok = match installed {
        Ok(version) => {
            splash_log(&window, &format!("installed {version}"));
            true
        }
        Err(reason) => {
            let failure = Failure::new("cezar_install_failed", &reason).with("cezar.tag", tag).with("cezar.first_install", resolve_entry().is_none());
            fail(&window, "cezar could not be installed", &reason, &lines.join("\n"), Some(failure));
            false
        }
    };
    shell.updating.store(false, Ordering::SeqCst);
    if ok {
        // A running sidecar is the OLD version: ask the loop to relaunch, then stop it.
        let mut guard = shell.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            shell.restart_requested.store(true, Ordering::SeqCst);
            stop_sidecar(child);
        }
    }
    ok
}

/// `updateChannel` from `~/.cezar/config.json` → the npm dist-tag; `latest` when unset. `None`
/// for `development`: a worktree or PR build picked by hand follows no tag, so nothing is ever
/// offered or installed over it.
fn release_tag() -> Option<&'static str> {
    let config = cezar_home().join("config.json");
    let channel = std::fs::read_to_string(config)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|json| json.get("updateChannel").and_then(|value| value.as_str()).map(str::to_owned));
    channel_tag(channel.as_deref())
}

fn channel_tag(channel: Option<&str>) -> Option<&'static str> {
    match channel {
        Some("nightly") => Some("nightly"),
        Some("development") => None,
        _ => Some("latest"),
    }
}

// ---- process -------------------------------------------------------------------------------

/// The restart marker for a sidecar replacing an exited one: cezar verifies it against
/// `CEZ_SUPERVISOR_PID` and a free pid before adopting that sidecar's leftovers. Without one,
/// a marker inherited from the launching shell is removed, never passed through.
fn apply_restart_env(command: &mut ChildCommand, predecessor: Option<u32>) {
    match predecessor {
        Some(pid) => command.env("CEZ_RESTARTED_FROM", pid.to_string()),
        None => command.env_remove("CEZ_RESTARTED_FROM"),
    };
}

fn spawn_sidecar(
    entry: &Path,
    port: u16,
    project: Option<&Path>,
    predecessor: Option<u32>,
    log: Arc<Mutex<VecDeque<String>>>,
    review_session: Option<&review_approval::Session>,
) -> Result<Child, String> {
    // The updater uses the lexical entry in argv to recognize managed installs, including links.
    let args = sidecar_args(entry, port, project);
    let mut command = tool_command(&node_program(), &args.iter().map(String::as_str).collect::<Vec<_>>());
    command
        // Never the project itself: on macOS a project under Desktop/Documents/Downloads the app may
        // not read fails getcwd, and cezar exited 1 before answering (telemetry 5af5aec6).
        .current_dir(home_dir())
        .env("CEZ_DESKTOP", "1")
        .env("CEZ_SUPERVISED", "1")
        // cezar polls this pid and exits when it is gone — a force-quit of the shell never
        // leaves a headless cockpit behind (the Exit handler only runs on a clean quit).
        .env("CEZ_SUPERVISOR_PID", std::process::id().to_string())
        .stdin(if review_session.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_restart_env(&mut command, predecessor);
    // Only an app bundle posts as Cezar (`notify.rs`); elsewhere cezar keeps its own notifier.
    if notify::available() {
        command.env("CEZ_DESKTOP_NOTIFY", "1");
    } else {
        command.env_remove("CEZ_DESKTOP_NOTIFY");
    }
    // Its own process group: a group signal from anything the cockpit starts (a task's test
    // suite run as a check step SIGKILLed the shell's group twice on 2026-11-25) reaches the
    // cockpit's tree, never this shell, which then shows what happened.
    #[cfg(unix)]
    {
        command.process_group(0);
    }
    // cezar starts agents through this binary so macOS privacy prompts name the agent, not the
    // app (`disclaim.rs`). The cockpit server itself stays the app's own.
    #[cfg(target_os = "macos")]
    {
        let trampoline = (!disclaim::uses_legacy_provider_launch(entry)).then(std::env::current_exe).and_then(Result::ok);
        if let Some(exe) = trampoline {
            command.env("CEZ_DISCLAIM_EXEC", exe).env("CEZAR_DISCLAIM_PROVIDER_EXEC", "1");
        } else {
            // The #2642 sidecar already supports direct agent launch. Its selected keys
            // stay out of the generic native launcher, which always filters them.
            command.env_remove("CEZ_DISCLAIM_EXEC").env_remove("CEZAR_DISCLAIM_PROVIDER_EXEC");
        }
    }
    persist_sidecar_line(&format!("--- starting the cockpit: {} (port {port})", entry.display()));
    let mut child = command.spawn().map_err(|error| format!("could not start node: {error}"))?;
    if let (Some(mut pipe), Some(session)) = (child.stdin.take(), review_session) {
        // This pipe belongs to the sidecar we spawned. No bearer enters a file, argv or agent env.
        let _ = pipe.write_all(session.secret.as_bytes());
    }
    persist_sidecar_line(&format!("--- cockpit process pid {}", child.id()));
    for reader in [
        child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
        child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let log = log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(reader).lines().map_while(Result::ok) {
                if notify::consume(&line) {
                    continue;
                }
                persist_sidecar_line(&line);
                let mut log = log.lock().unwrap();
                if log.len() >= LOG_TAIL {
                    log.pop_front();
                }
                log.push_back(line);
            }
        });
    }
    Ok(child)
}

/// `program` with `args`, the way this platform finds the user's tools.
///
/// macOS and Linux: through the user's LOGIN shell, because a GUI app inherits none of the PATH
/// their terminal has — nvm, volta and homebrew entries only exist after the profile ran.
/// Windows: directly. There is no login shell, the PATH a GUI process gets is the user's own
/// (installers write it to the registry), and `cmd` understands none of POSIX quoting — so
/// nothing here is ever a script on Windows, only a program and its arguments.
/// Either way the PATH is the one `check_node` settled on (`ToolPath`).
fn tool_command(program: &str, args: &[&str]) -> ChildCommand {
    let path = tool_path();
    #[cfg(windows)]
    {
        let mut command = command(program);
        command.args(args);
        hide_console(&mut command);
        if path.node_dir.is_some() || path.base.is_some() {
            let base = path.base.map(std::ffi::OsString::from).or_else(|| std::env::var_os("PATH")).unwrap_or_default();
            if let Ok(joined) = std::env::join_paths(path.node_dir.into_iter().chain(std::env::split_paths(&base))) {
                command.env("PATH", joined);
            }
        }
        command
    }
    #[cfg(not(windows))]
    {
        let node_dir = path.node_dir.map(|dir| dir.to_string_lossy().into_owned());
        let mut command = command(user_shell());
        command.args(["-lc", &posix_script(node_dir.as_deref(), path.base.as_deref(), program, args)]);
        command
    }
}

/// No console window flashing up behind the app for every node and npm call.
fn hide_console(command: &mut ChildCommand) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// The PATH every tool command runs with.
#[derive(Clone, Default)]
struct ToolPath {
    /// A Node 20+ folder found outside the PATH, put FIRST so npm and the sidecar use it too.
    node_dir: Option<PathBuf>,
    /// The PATH to use instead of the inherited one: an interactive login shell's (macOS, Linux)
    /// or the registry's (Windows). `None` keeps the profile's / the process's own.
    base: Option<String>,
}

static TOOL_PATH: Mutex<Option<ToolPath>> = Mutex::new(None);

/// Resolved on first use, then kept — a shell start per npm call would be slow.
fn tool_path() -> ToolPath {
    let mut guard = TOOL_PATH.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard
        .get_or_insert_with(|| ToolPath { node_dir: None, base: if cfg!(windows) { None } else { resolve_base_path() } })
        .clone()
}

fn set_tool_path(path: ToolPath) {
    *TOOL_PATH.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(path);
}

/// The user's PATH as of NOW. macOS/Linux: an interactive login shell's — a login shell alone
/// skips `~/.zshrc`/`~/.bashrc`, where nvm, fnm and most version managers put Node. Windows: the
/// registry's machine + user PATH, because a GUI process keeps the PATH Explorer had when the
/// user logged in, from before Node was installed. `None` when it cannot be read: a hung or
/// noisy rc file degrades to the inherited PATH, never blocks boot.
fn resolve_base_path() -> Option<String> {
    #[cfg(windows)]
    {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let powershell = Path::new(&system_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let mut command = command(if powershell.is_file() { powershell } else { PathBuf::from("powershell.exe") });
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
        ]);
        command.stdin(Stdio::null());
        hide_console(&mut command);
        let (success, stdout) = output_with_timeout(&mut command, Duration::from_secs(10))?;
        let inherited = std::env::var("PATH").unwrap_or_default();
        (success && !stdout.trim().trim_matches(';').is_empty()).then(|| merge_paths(stdout.trim(), &inherited, ';'))
    }
    #[cfg(not(windows))]
    {
        resolve_interactive_path(&user_shell(), Duration::from_secs(10))
    }
}

/// `first`'s entries, then `second`'s that `first` lacks — order kept, empties dropped.
#[cfg(any(windows, test))]
fn merge_paths(first: &str, second: &str, separator: char) -> String {
    let mut seen = std::collections::HashSet::new();
    first
        .split(separator)
        .chain(second.split(separator))
        .map(str::trim)
        .filter(|entry| !entry.is_empty() && seen.insert(entry.to_ascii_lowercase()))
        .collect::<Vec<_>>()
        .join(&separator.to_string())
}

#[cfg(not(windows))]
fn user_shell() -> String {
    std::env::var("SHELL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| if cfg!(target_os = "macos") { "/bin/zsh".into() } else { "/bin/bash".into() })
}

#[cfg(any(not(windows), test))]
const PATH_MARKER: &str = "__CEZ_DESKTOP_PATH__";

#[cfg(not(windows))]
fn resolve_interactive_path(shell: &str, timeout: Duration) -> Option<String> {
    let script = format!("echo; echo {PATH_MARKER}; printenv PATH; echo {PATH_MARKER}");
    let mut command = command(shell);
    command.args(["-ilc", &script]).stdin(Stdio::null());
    parse_marked_path(&output_with_timeout(&mut command, timeout)?.1)
}

/// The line between the two markers — whatever an rc file printed around it is ignored.
#[cfg(any(not(windows), test))]
fn parse_marked_path(output: &str) -> Option<String> {
    let mut lines = output.lines().map(str::trim);
    lines.find(|line| *line == PATH_MARKER)?;
    let path = lines.next()?;
    (lines.next()? == PATH_MARKER && !path.is_empty()).then(|| path.to_string())
}

/// Every folder an installer or version manager puts a `node` in, most deliberate first: the
/// version managers (newest 20+ install first), then package managers, then the system. Only
/// folders that hold a `node` survive. `check_node` asks each one in turn.
fn candidate_node_dirs(env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let dir_of = |name: &str| env(name).map(PathBuf::from);
    if cfg!(windows) {
        let local = dir_of("LOCALAPPDATA");
        let roaming = dir_of("APPDATA");
        let profile = dir_of("USERPROFILE");
        let program_data = dir_of("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into());
        // nvm-windows: the active version's symlink, then every install (`v22.11.0\node.exe`).
        dirs.extend(dir_of("NVM_SYMLINK"));
        for nvm in [dir_of("NVM_HOME"), roaming.as_ref().map(|r| r.join("nvm"))].into_iter().flatten() {
            dirs.extend(node_versions(&nvm, None));
        }
        for fnm in [dir_of("FNM_DIR"), roaming.as_ref().map(|r| r.join("fnm")), local.as_ref().map(|l| l.join("fnm"))].into_iter().flatten() {
            dirs.push(fnm.join("aliases").join("default"));
            dirs.extend(node_versions(&fnm.join("node-versions"), Some("installation")));
        }
        for volta in [dir_of("VOLTA_HOME").map(|v| v.join("bin")), local.as_ref().map(|l| l.join(r"Volta\bin"))].into_iter().flatten() {
            dirs.push(volta);
        }
        for nvs in [dir_of("NVS_HOME"), local.as_ref().map(|l| l.join("nvs"))].into_iter().flatten() {
            dirs.push(nvs.join("default"));
        }
        if let Some(local) = &local {
            dirs.push(local.join(r"mise\shims"));
            dirs.extend(node_versions(&local.join(r"mise\installs\node"), None));
            dirs.push(local.join("pnpm"));
        }
        dirs.extend(dir_of("PNPM_HOME"));
        for scoop in [dir_of("SCOOP"), profile.as_ref().map(|p| p.join("scoop")), dir_of("SCOOP_GLOBAL"), Some(program_data.join("scoop"))].into_iter().flatten() {
            dirs.push(scoop.join(r"apps\nodejs\current"));
            dirs.push(scoop.join(r"apps\nodejs-lts\current"));
            dirs.push(scoop.join("shims"));
        }
        dirs.push(dir_of("ChocolateyInstall").unwrap_or_else(|| program_data.join("chocolatey")).join("bin"));
        for files in [dir_of("ProgramFiles"), dir_of("ProgramW6432"), dir_of("ProgramFiles(x86)")].into_iter().flatten() {
            dirs.push(files.join("nodejs"));
            dirs.push(files.join("Volta"));
        }
    } else {
        let home = dir_of("HOME");
        let at_home = |rel: &str| home.as_ref().map(|h| h.join(rel));
        let xdg_config = dir_of("XDG_CONFIG_HOME").or_else(|| at_home(".config"));
        let xdg_data = dir_of("XDG_DATA_HOME").or_else(|| at_home(".local/share"));
        for nvm in [dir_of("NVM_DIR"), at_home(".nvm"), xdg_config.as_ref().map(|c| c.join("nvm"))].into_iter().flatten() {
            dirs.extend(node_versions(&nvm.join("versions").join("node"), Some("bin")));
        }
        for fnm in [dir_of("FNM_DIR"), xdg_data.as_ref().map(|d| d.join("fnm")), at_home("Library/Application Support/fnm"), at_home(".fnm")].into_iter().flatten() {
            dirs.push(fnm.join("aliases/default/bin"));
            dirs.extend(node_versions(&fnm.join("node-versions"), Some("installation/bin")));
        }
        dirs.extend(dir_of("VOLTA_HOME").map(|v| v.join("bin")).into_iter().chain(at_home(".volta/bin")));
        for mise in [dir_of("MISE_DATA_DIR"), xdg_data.as_ref().map(|d| d.join("mise"))].into_iter().flatten() {
            dirs.push(mise.join("shims"));
            dirs.extend(node_versions(&mise.join("installs/node"), Some("bin")));
        }
        for asdf in [dir_of("ASDF_DATA_DIR"), at_home(".asdf")].into_iter().flatten() {
            dirs.push(asdf.join("shims"));
            dirs.extend(node_versions(&asdf.join("installs/nodejs"), Some("bin")));
        }
        if let Some(nodenv) = dir_of("NODENV_ROOT").or_else(|| at_home(".nodenv")) {
            dirs.push(nodenv.join("shims"));
            dirs.extend(node_versions(&nodenv.join("versions"), Some("bin")));
        }
        // n: its prefix, then the versions it keeps.
        for prefix in [dir_of("N_PREFIX"), at_home("n"), Some("/usr/local".into())].into_iter().flatten() {
            dirs.push(prefix.join("bin"));
            dirs.extend(node_versions(&prefix.join("n/versions/node"), Some("bin")));
        }
        dirs.extend(at_home(".nodebrew/current/bin"));
        dirs.extend(dir_of("PNPM_HOME").into_iter().chain(at_home("Library/pnpm")).chain(xdg_data.as_ref().map(|d| d.join("pnpm"))));
        dirs.extend(at_home(".vite-plus/bin"));
        // Homebrew, including the keg-only `node@22` a `brew install node@22` never links.
        for brew in ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"].map(PathBuf::from).into_iter().chain(at_home(".linuxbrew")) {
            dirs.push(brew.join("bin"));
            dirs.extend(node_versions(&brew.join("opt"), Some("bin")));
        }
        dirs.push("/opt/local/bin".into()); // MacPorts
        dirs.extend(at_home(".nix-profile/bin"));
        dirs.extend(dir_of("USER").map(|user| PathBuf::from("/etc/profiles/per-user").join(user).join("bin")));
        dirs.extend(["/nix/var/nix/profiles/default/bin", "/run/current-system/sw/bin", "/snap/bin", "/usr/bin"].map(PathBuf::from));
        dirs.extend(at_home(".local/bin"));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| dir.join(NODE_EXE).is_file() && seen.insert(dir.clone()));
    dirs
}

/// Node 20+ installs under `parent` — `v22.11.0`, `22.11.0` or Homebrew's `node@22` — newest
/// first, each joined with `sub` (`bin`, `installation/bin`, …).
fn node_versions(parent: &Path, sub: Option<&str>) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(parent) else { return Vec::new() };
    let mut found: Vec<((u32, u32, u32), PathBuf)> = entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let version = parse_node_version(&entry.file_name().to_string_lossy())?;
            let dir = sub.map_or_else(|| entry.path(), |sub| entry.path().join(sub));
            (version.0 >= 20).then_some((version, dir))
        })
        .collect();
    found.sort_by_key(|(version, _)| std::cmp::Reverse(*version));
    found.into_iter().map(|(_, dir)| dir).collect()
}

fn parse_node_version(name: &str) -> Option<(u32, u32, u32)> {
    if let Some(major) = name.strip_prefix("node@") {
        return Some((major.parse().ok()?, 0, 0));
    }
    let mut parts = name.strip_prefix('v').unwrap_or(name).split('.').map(|part| part.parse::<u32>().ok());
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

/// `[export PATH=…; ]exec 'program' 'arg' …` — every word single-quoted, so a path with a space
/// or a quote in it stays one argument. The export runs after the profile, so it wins; `node_dir`
/// goes first, ahead of `base` or, without one, the profile's own `$PATH`.
#[cfg(any(not(windows), test))]
fn posix_script(node_dir: Option<&str>, base: Option<&str>, program: &str, args: &[&str]) -> String {
    let mut script = match (node_dir, base) {
        (Some(dir), Some(base)) => format!("export PATH={}; ", shell_quote(&format!("{dir}:{base}"))),
        (Some(dir), None) => format!("export PATH={}:\"$PATH\"; ", shell_quote(dir)),
        (None, Some(base)) => format!("export PATH={}; ", shell_quote(base)),
        (None, None) => String::new(),
    };
    script.push_str(&format!("exec {}", shell_quote(program)));
    for arg in args {
        script.push(' ');
        script.push_str(&shell_quote(arg));
    }
    script
}

#[cfg(any(not(windows), test))]
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

// ---- the managed layout --------------------------------------------------------------------
//
// The same layout, manifest and rules as packages/cezar/src/self-update/{layout,installer}.ts.
// Written against the filesystem rather than as a shell script, so one implementation — and one
// set of tests — serves macOS, Linux and Windows.

fn entry_under(root: &Path) -> PathBuf {
    root.join("node_modules").join("@open-mercato").join("cezar").join("dist").join("index.js")
}

/// A version id becomes a directory name under `versions/`: a plain version and nothing else.
/// The rule of `assertSafeId` in layout.ts.
fn valid_version_id(id: &str) -> bool {
    id.chars().next().is_some_and(|first| first.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        && !id.contains("..")
        && id.len() <= 64
}

/// The id `current` points at: a link (a symlink, or a junction on Windows), else a text file
/// holding the id — what cezar writes where it could create neither.
fn active_id(versions: &Path) -> Option<String> {
    let current = versions.join("current");
    std::fs::read_link(&current)
        .ok()
        .and_then(|target| target.file_name().map(|name| name.to_string_lossy().into_owned()))
        .or_else(|| std::fs::read_to_string(&current).ok().map(|raw| raw.trim().to_string()))
        .filter(|id| valid_version_id(id))
}

/// The active version's entry file, or None when nothing usable is installed.
fn managed_entry(versions: &Path) -> Option<PathBuf> {
    let through_link = || {
        let entry = entry_under(&versions.join("current"));
        entry.is_file().then_some(entry)
    };
    let by_id = || active_id(versions).map(|id| entry_under(&versions.join(id))).filter(|entry| entry.is_file());
    if cfg!(target_os = "macos") {
        // Keep the sidecar we inspect stable across a current link flip while keeping
        // the lexical versions path for the updater, including for a linked checkout.
        by_id().or_else(through_link)
    } else {
        through_link().or_else(by_id)
    }
}

/// Point `current` at an installed id.
fn activate(versions: &Path, id: &str) -> Result<(), String> {
    if !valid_version_id(id) || !entry_under(&versions.join(id)).is_file() {
        return Err(format!("version {id} is not installed"));
    }
    let current = versions.join("current");
    #[cfg(unix)]
    {
        // Atomic: the new link is made beside the old one and renamed over it.
        let tmp = versions.join(format!(".current.{}.tmp", std::process::id()));
        let _ = std::fs::remove_file(&tmp);
        std::os::unix::fs::symlink(id, &tmp).map_err(|error| error.to_string())?;
        std::fs::rename(&tmp, &current).map_err(|error| {
            let _ = std::fs::remove_file(&tmp);
            error.to_string()
        })
    }
    #[cfg(windows)]
    {
        // A junction: a directory link that needs no privilege (a symlink needs developer mode
        // or an elevated process). Windows will not rename one over another, so the old link
        // goes first — `remove_dir` on a link removes the link, never what it points at.
        if std::fs::remove_dir(&current).is_err() {
            let _ = std::fs::remove_file(&current);
        }
        junction::create(versions.join(id), &current).map_err(|error| error.to_string())
    }
}

/// `npm install <spec>` into `staging`, every output line into `lines` and `log`. `cache`
/// overrides npm's own cache folder.
fn npm_install(staging: &Path, spec: &str, cache: Option<&Path>, lines: &mut Vec<String>, log: &mut dyn FnMut(&str)) -> Result<(), String> {
    let prefix = staging.to_string_lossy();
    let cache = cache.map(|dir| dir.to_string_lossy().into_owned());
    let mut args = vec!["install", "--prefix", &prefix, "--omit=dev", "--no-audit", "--no-fund", "--no-package-lock", "--loglevel=notice"];
    if let Some(cache) = cache.as_deref() {
        args.extend(["--cache", cache]);
    }
    args.push(spec);
    let mut command = tool_command(npm_program(), &args);
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("could not start npm: {error}. Is Node 20+ on your PATH?"))?;
    let first = lines.len();
    for reader in [
        child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
        child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        // Sequential drain is fine: npm's chatter is small and stdout closes at the end.
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            log(&line);
            lines.push(line);
        }
    }
    match child.wait() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(npm_exit_reason(&status.to_string(), &lines[first..])),
        Err(error) => Err(error.to_string()),
    }
}

/// npm ran and failed: name its error code, not a Node problem it did not have.
fn npm_exit_reason(status: &str, log: &[String]) -> String {
    match npm_error_field(log, "code") {
        Some(code) => format!("npm exited with {status} ({code})"),
        None => format!("npm exited with {status}"),
    }
}

/// The value of npm's `npm error <field> <value>` line (`npm ERR!` before npm 10).
fn npm_error_field<'a>(log: &'a [String], field: &str) -> Option<&'a str> {
    log.iter().find_map(|line| {
        let rest = line.trim().strip_prefix("npm error ").or_else(|| line.trim().strip_prefix("npm ERR! "))?;
        rest.strip_prefix(field)?.strip_prefix(' ').map(str::trim).filter(|value| !value.is_empty())
    })
}

/// npm failed because it may not write its cache folder (root-owned files left by `sudo npm`),
/// not because of the package.
fn npm_cache_unwritable(log: &[String]) -> bool {
    let denied = matches!(npm_error_field(log, "code"), Some("EACCES" | "EPERM"));
    let in_cache = npm_error_field(log, "path").is_some_and(|path| ["_cacache", "_logs", "_npx"].iter().any(|dir| path.contains(dir)))
        || log.iter().any(|line| line.contains("cache folder contains root-owned files"));
    denied && in_cache
}

/// A cache folder cezar owns, for when npm's own is not writable.
fn npm_fallback_cache() -> PathBuf {
    cezar_home().join("npm-cache")
}

/// Install one version into `versions` and make it current. `run_npm` fills the staging
/// directory it is given (`npm install --prefix <staging>`); everything else is files:
/// read the version npm resolved, refuse an id that is not a plain version, move staging into
/// place, write the manifest, flip `current`. Returns the installed version.
fn install_into(versions: &Path, run_npm: impl FnOnce(&Path) -> Result<(), String>) -> Result<String, String> {
    std::fs::create_dir_all(versions).map_err(|error| format!("{}: {error}", versions.display()))?;
    let staging = versions.join(format!(".staging-shell-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|error| format!("{}: {error}", staging.display()))?;
    let result = (|| {
        run_npm(&staging)?;
        let manifest = staging.join("node_modules").join("@open-mercato").join("cezar").join("package.json");
        let version = std::fs::read_to_string(&manifest)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|json| json.get("version").and_then(|value| value.as_str()).map(str::to_owned))
            .ok_or("npm finished, but the package it installed has no version")?;
        if !valid_version_id(&version) {
            return Err(format!("refusing version id: {version}"));
        }
        if !entry_under(&staging).is_file() {
            return Err("npm finished, but the package has no dist/index.js".into());
        }
        let target = versions.join(&version);
        // A complete install of this exact version is already there: keep it. It may be the one
        // RUNNING, and Windows will not delete files a live process holds open.
        if entry_under(&target).is_file() && target.join(".cezar-install.json").is_file() {
            let _ = std::fs::remove_dir_all(&staging);
        } else {
            if target.exists() {
                std::fs::remove_dir_all(&target).map_err(|error| format!("{}: {error}", target.display()))?;
            }
            std::fs::rename(&staging, &target).map_err(|error| format!("{}: {error}", target.display()))?;
            let record = serde_json::json!({ "version": version, "source": "registry", "installedAt": iso_now() });
            std::fs::write(target.join(".cezar-install.json"), format!("{record}\n")).map_err(|error| error.to_string())?;
        }
        activate(versions, &version)?;
        Ok(version)
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    result
}

/// Now, as `2026-09-28T11:03:07Z` — the shape cezar's own manifests carry.
fn iso_now() -> String {
    let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    iso_from_unix(seconds)
}

fn iso_from_unix(seconds: u64) -> String {
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3_600, rest % 3_600 / 60, rest % 60)
}

/// The bundled splash (`tauri://` / `http://tauri.localhost`) and the cockpit — loopback http on
/// the port THIS shell spawned it on, and no other. `port` 0 means no sidecar yet: nothing on
/// loopback is ours.
fn is_own_origin(url: &url::Url, port: u16) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", _) => true,
        ("http" | "https", Some("tauri.localhost")) => true,
        ("http", Some("127.0.0.1" | "localhost")) => port != 0 && url.port_or_known_default() == Some(port),
        _ => false,
    }
}

/// What an iframe of the cockpit may load — the task Preview frames any web page. Everything
/// else (`mailto:`, `file:`, …) is the browser's or the OS's to open.
fn may_be_a_frame(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "about" | "blob" | "data")
}

/// The guard every IPC command starts with: the page asking must be one of ours. The capability
/// cannot express this (it grants loopback on any port), so the commands do.
fn caller_is_trusted(window: &WebviewWindow, shell: &Shell) -> bool {
    window.url().map(|url| is_own_origin(&url, shell.port.load(Ordering::SeqCst))).unwrap_or(false)
}

/// The failure page's commands (`restart_app`, `send_error_report`): the splash only, never the
/// cockpit — port 0 trusts nothing on loopback.
fn caller_is_splash(window: &WebviewWindow) -> bool {
    window.url().is_ok_and(|url| is_own_origin(&url, 0))
}

/// The same page on `localhost`, for the browser: only the HOST changes, never a `127.0.0.1`
/// that happens to sit in the path or the query.
fn browser_url(mut url: url::Url) -> String {
    if url.host_str() == Some("127.0.0.1") {
        let _ = url.set_host(Some("localhost"));
    }
    url.to_string()
}

/// What the OS may be asked to open on a page's behalf (GHSA-7359-xf8g-8826): a web or mail
/// address, re-serialized by the parser. Any other scheme (`file:`, `ms-msdt:`, `search-ms:`, …)
/// launches a local handler, so it is dropped.
fn openable_url(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    matches!(url.scheme(), "http" | "https" | "mailto").then(|| url.to_string())
}

fn open_url(url: &str) {
    let Some(url) = openable_url(url) else { return };
    #[cfg(target_os = "macos")]
    let _ = command("open").arg(&url).spawn();
    // Never through `cmd /C start`: cmd.exe re-parses `&`, `|`, `^` in the URL as commands
    // (GHSA-7359-xf8g-8826). `FileProtocolHandler` takes the URL as one plain argument.
    #[cfg(windows)]
    let _ = command("rundll32.exe").args(["url.dll,FileProtocolHandler", url.as_str()]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = command("xdg-open").arg(&url).spawn();
}

/// A one-shot HTTP GET to `/api/v1/health` without an HTTP client dependency. Answers the
/// reported `version` on a 200, None otherwise.
fn health_version(port: u16) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().ok()?, Duration::from_millis(500)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    stream.write_all(b"GET /api/v1/health HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").ok()?;
    let mut buffer = Vec::new();
    let _ = stream.read_to_end(&mut buffer);
    let text = String::from_utf8_lossy(&buffer);
    if !(text.starts_with("HTTP/1.0 200") || text.starts_with("HTTP/1.1 200")) {
        return None;
    }
    let body = text.split("\r\n\r\n").nth(1).unwrap_or("");
    let version = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|json| json.get("version").and_then(|v| v.as_str()).map(str::to_owned));
    Some(version.unwrap_or_default())
}

fn wait_for_health(port: u16, child: &mut Child, timeout: Duration) -> Option<String> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Some(version) = health_version(port) {
            return Some(version);
        }
        if let Ok(Some(_)) = child.try_wait() {
            return None; // died while starting
        }
        std::thread::sleep(HEALTH_POLL);
    }
    None
}

/// 4321 first (the port every README names), the next few when it is busy, then anything free.
fn pick_port() -> u16 {
    for port in PREFERRED_PORTS {
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
    TcpListener::bind("127.0.0.1:0").and_then(|listener| listener.local_addr()).map(|addr| addr.port()).unwrap_or(4321)
}

// ---- window geometry -----------------------------------------------------------------------
//
// Position and size are remembered in LOGICAL points (`~/.cezar/desktop-window.json`), never
// physical pixels: macOS's global coordinate space is in points, so a logical rectangle means
// the same thing on a Retina laptop panel and a 1x external display. (tauri-plugin-window-state
// saves physical pixels and restores the position before the size, so a window carried to a
// monitor with a different scale came back at the wrong size — the bug this replaces.)

fn geometry_path() -> PathBuf {
    cezar_home().join("desktop-window.json")
}

fn save_geometry(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true) {
        return;
    }
    let Ok(scale) = window.scale_factor() else { return };
    let Ok(position) = window.outer_position() else { return };
    let Ok(size) = window.inner_size() else { return };
    let maximized = window.is_maximized().unwrap_or(false);
    let mut json = std::fs::read_to_string(geometry_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if !maximized {
        let position = position.to_logical::<f64>(scale);
        let size = size.to_logical::<f64>(scale);
        json["x"] = serde_json::json!(position.x);
        json["y"] = serde_json::json!(position.y);
        json["width"] = serde_json::json!(size.width);
        json["height"] = serde_json::json!(size.height);
    }
    json["maximized"] = serde_json::json!(maximized);
    let path = geometry_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, format!("{}\n", serde_json::to_string_pretty(&json).unwrap_or_default())).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Apply the saved rectangle when it still lands on a connected display; otherwise keep the
/// builder's centred default. Size first, then position, both logical.
fn apply_saved_geometry(window: &WebviewWindow) -> Option<(f64, f64)> {
    let raw = std::fs::read_to_string(geometry_path()).ok()?;
    let json = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let read = |key: &str| json.get(key).and_then(|value| value.as_f64());
    let (x, y, width, height) = (read("x")?, read("y")?, read("width")?, read("height")?);
    if !(width >= 720.0 && height >= 480.0) {
        return None;
    }
    let mut on_screen = false;
    if let Ok(monitors) = window.available_monitors() {
        for monitor in &monitors {
            let scale = monitor.scale_factor();
            let origin = monitor.position().to_logical::<f64>(scale);
            let extent = monitor.size().to_logical::<f64>(scale);
            // At least a title bar's worth of the window must be visible on this display.
            let hit = x + width > origin.x + 40.0
                && x < origin.x + extent.width - 40.0
                && y + 28.0 > origin.y
                && y < origin.y + extent.height - 40.0;
            if cfg!(debug_assertions) {
                eprintln!("[geometry] monitor at ({}, {}) {}x{} scale {scale} — saved ({x}, {y}) {width}x{height} hits: {hit}", origin.x, origin.y, extent.width, extent.height);
            }
            on_screen |= hit;
        }
    }
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    if on_screen {
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    } else {
        let _ = window.center();
    }
    if json.get("maximized").and_then(|value| value.as_bool()).unwrap_or(false) {
        let _ = window.maximize();
    }
    on_screen.then_some((x, y))
}

// ---- locations -----------------------------------------------------------------------------

fn home_dir() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

fn cezar_home() -> PathBuf {
    std::env::var_os("CEZ_HOME").filter(|value| !value.is_empty()).map(PathBuf::from).unwrap_or_else(|| home_dir().join(".cezar"))
}

/// Loopback URL the desktop webview opens. The local API credential is owner-only
/// on disk; appending it lets the server set the HttpOnly cookie and redirect.
fn local_cockpit_url(port: u16) -> String {
    let base = format!("http://127.0.0.1:{port}");
    match std::fs::read_to_string(cezar_home().join("local-api.token")) {
        Ok(token) => {
            let token = token.trim();
            if token.is_empty() {
                base
            } else {
                format!("{base}/?cez_local={token}")
            }
        }
        Err(_) => base,
    }
}

/// `CEZ_DESKTOP_ENTRY` (a checkout's `packages/cezar/dist/index.js` while developing), else the
/// managed layout's `current` entry.
fn resolve_entry() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("CEZ_DESKTOP_ENTRY").map(PathBuf::from) {
        if explicit.is_file() {
            return Some(explicit);
        }
    }
    managed_entry(&cezar_home().join("versions"))
}

/// `serve` on `port`, booting into `project` through `--repo` (the sidecar's cwd is always home).
fn sidecar_args(entry: &Path, port: u16, project: Option<&Path>) -> Vec<String> {
    let mut args = vec![entry.to_string_lossy().into_owned(), "serve".into(), "--no-open".into(), "--port".into(), port.to_string()];
    if let Some(project) = project {
        args.push("--repo".into());
        args.push(project.to_string_lossy().into_owned());
    }
    args
}

/// The boot folder: `CEZ_DESKTOP_CWD`, else the most recently opened registered project, else
/// none — cezar boots in the home directory, which it never registers as a project, and the
/// cockpit shows the registry.
fn pick_project() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("CEZ_DESKTOP_CWD").map(PathBuf::from) {
        if explicit.is_dir() {
            return Some(explicit);
        }
    }
    let config = cezar_home().join("config.json");
    let raw = std::fs::read_to_string(config).ok()?;
    let json = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    let mut best: Option<(String, PathBuf)> = None;
    if let Some(projects) = json.get("projects").and_then(|value| value.as_array()) {
        for project in projects {
            let Some(root) = project.get("root").and_then(|value| value.as_str()) else { continue };
            let opened = project.get("lastOpenedAt").and_then(|value| value.as_str()).unwrap_or("").to_string();
            let path = PathBuf::from(root);
            if !path.is_dir() {
                continue;
            }
            if best.as_ref().map(|(when, _)| opened > *when).unwrap_or(true) {
                best = Some((opened, path));
            }
        }
    }
    best.map(|(_, path)| path)
}

/// Debug builds with `CEZ_DESKTOP_DEBUG_IPC=1`: after the cockpit loads, exercise the two
/// things window dragging needs from the cockpit's (remote) origin — a direct IPC call, and
/// Tauri's injected drag handler reacting to a double-click on the title band — and print
/// whether each actually maximized the window. A drag that silently does nothing is otherwise
/// undiagnosable, and the page cannot report back any other way (document.title is not the
/// native title).
fn probe_ipc(window: &WebviewWindow) {
    if !cfg!(debug_assertions) || std::env::var_os("CEZ_DESKTOP_DEBUG_IPC").is_none() {
        return;
    }
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let _ = window.unmaximize();
        std::thread::sleep(Duration::from_millis(500));
        let _ = window.eval("window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke('plugin:window|internal_toggle_maximize')");
        std::thread::sleep(Duration::from_millis(1500));
        let direct = window.is_maximized().unwrap_or(false);
        let _ = window.unmaximize();
        std::thread::sleep(Duration::from_millis(500));
        let _ = window.eval(
            r#"(function(){
              var el = document.querySelector('[data-slot=desktop-titlebar]') || document.body;
              var o = { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: 400, clientY: 10 };
              el.dispatchEvent(new MouseEvent('mousedown', o));
              el.dispatchEvent(new MouseEvent('mouseup', o));
            })()"#,
        );
        std::thread::sleep(Duration::from_millis(1500));
        let via_drag_script = window.is_maximized().unwrap_or(false);
        let _ = window.unmaximize();
        std::thread::sleep(Duration::from_millis(500));
        // Legacy strip present? Signal it the same way (a maximize) — the only channel we have.
        let _ = window.eval("document.querySelector('[data-cez-legacy-titlebar]') && window.__TAURI_INTERNALS__.invoke('plugin:window|internal_toggle_maximize')");
        std::thread::sleep(Duration::from_millis(1500));
        let legacy_strip = window.is_maximized().unwrap_or(false);
        let _ = window.unmaximize();
        let own_strip_probe = window.eval("document.querySelector('[data-slot=desktop-titlebar]') && window.__TAURI_INTERNALS__.invoke('plugin:window|internal_toggle_maximize')");
        std::thread::sleep(Duration::from_millis(1500));
        let own_strip = own_strip_probe.is_ok() && window.is_maximized().unwrap_or(false);
        let _ = window.unmaximize();
        std::thread::sleep(Duration::from_secs(6));
        let _ = window.eval("document.querySelector('[data-cez-update-pill]') && window.__TAURI_INTERNALS__.invoke('plugin:window|internal_toggle_maximize')");
        std::thread::sleep(Duration::from_millis(1500));
        let legacy_update = window.is_maximized().unwrap_or(false);
        let _ = window.unmaximize();
        eprintln!("[probe] direct invoke maximized: {direct}; drag-region double-click maximized: {via_drag_script}; legacy strip injected: {legacy_strip}; cockpit's own strip: {own_strip}; legacy update button: {legacy_update}");
    });
}

// ---- splash page ---------------------------------------------------------------------------

fn splash_log(window: &WebviewWindow, line: &str) {
    let _ = window.eval(&format!("window.cezarSplash && window.cezarSplash.log({})", js_string(line)));
}

/// The splash's progress bar: `fraction` 0..=1, or negative when the total is unknown.
fn splash_progress(window: &WebviewWindow, fraction: f64, text: &str) {
    let _ = window.eval(&format!("window.cezarSplash && window.cezarSplash.progress && window.cezarSplash.progress({fraction:.4}, {})", js_string(text)));
}

/// Back to the splash from the cockpit (a different origin), then set the message.
fn splash_reset(window: &WebviewWindow, title: &str, detail: &str) {
    if let Ok(url) = url::Url::parse(&format!("{}?title={}&detail={}", app_origin(), urlencode(title), urlencode(detail))) {
        let _ = window.navigate(url);
        // Navigation is asynchronous; give the page a beat before the first `eval` lands.
        std::thread::sleep(Duration::from_millis(400));
    }
}

/// A failure page. `failure` is what the shell knows went wrong: reported on its own when the user
/// opted in to error reports, otherwise offered on the page behind "Send error report".
fn fail(window: &WebviewWindow, title: &str, detail: &str, log: &str, failure: Option<Failure>) {
    let report = report_param(failure, log);
    if let Ok(url) = url::Url::parse(&format!(
        "{}?error={}&title={}&log={}&report={report}",
        app_origin(),
        urlencode(detail),
        urlencode(title),
        urlencode(log)
    )) {
        let _ = window.navigate(url);
    }
}

/// cezar exits 0 only through its own graceful shutdown — a SIGINT or SIGTERM from outside the
/// shell. That is a stop someone asked for, not a crash: the page still offers a restart, but no
/// error report (telemetry f3893dd3).
fn stopped_detail(code: i32) -> String {
    if code == 0 {
        "The cockpit process was stopped from outside the app (it shut down cleanly).".into()
    } else {
        format!("The cockpit process exited with status {code}.")
    }
}

fn stopped_failure(code: i32) -> Option<Failure> {
    (code != 0).then(|| Failure::new("sidecar_exited", stopped_detail(code)).with("exit_code", code))
}

/// The signal that ended the sidecar, when one did (`code()` is then `None`).
#[cfg(unix)]
fn exit_signal(status: std::process::ExitStatus) -> Option<i32> {
    use std::os::unix::process::ExitStatusExt;
    status.signal()
}

#[cfg(not(unix))]
fn exit_signal(_status: std::process::ExitStatus) -> Option<i32> {
    None
}

fn signal_name(signal: i32) -> Option<&'static str> {
    match signal {
        1 => Some("SIGHUP"),
        2 => Some("SIGINT"),
        3 => Some("SIGQUIT"),
        6 => Some("SIGABRT"),
        9 => Some("SIGKILL"),
        11 => Some("SIGSEGV"),
        13 => Some("SIGPIPE"),
        15 => Some("SIGTERM"),
        _ => None,
    }
}

/// A signal death used to return silently and leave a blank window (2026-11-25).
fn killed_detail(signal: i32) -> String {
    match signal_name(signal) {
        Some(name) => format!("The cockpit process was killed by signal {signal} ({name})."),
        None => format!("The cockpit process was killed by signal {signal}."),
    }
}

fn killed_failure(signal: i32) -> Failure {
    Failure::new("sidecar_killed", killed_detail(signal)).with("signal", signal)
}

/// Every stop page names the file that still holds the whole output once the page is gone.
fn with_log_hint(detail: &str) -> String {
    format!("{detail} Its output is saved in {}.", sidecar_log_path().display())
}

fn sidecar_log_path() -> PathBuf {
    cezar_home().join("logs").join(SIDECAR_LOG_FILE)
}

/// The sidecar's output file, opened on first use; one writer for both pipes and every restart.
struct SidecarLog {
    path: PathBuf,
    max: u64,
    file: Option<std::fs::File>,
    written: u64,
}

impl SidecarLog {
    fn open(path: PathBuf, max: u64) -> Self {
        let mut log = SidecarLog { path, max, file: None, written: 0 };
        log.reopen();
        log
    }

    /// Rotates a full file to `<name>.1`, then appends to a fresh one. Never fails: a read-only
    /// home only loses the file, never the cockpit.
    fn reopen(&mut self) {
        self.file = None;
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let size = |path: &Path| std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
        if size(&self.path) >= self.max {
            let mut rotated = self.path.clone().into_os_string();
            rotated.push(".1");
            let _ = std::fs::rename(&self.path, PathBuf::from(rotated));
        }
        self.written = size(&self.path);
        let mut options = std::fs::OpenOptions::new();
        options.create(true).append(true);
        // Owner-only, like the rest of `~/.cezar`: it holds task output, paths and stacks.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        self.file = options.open(&self.path).ok();
    }

    fn line(&mut self, text: &str, now: std::time::SystemTime) {
        if self.written >= self.max {
            self.reopen();
        }
        if let Some(file) = self.file.as_mut() {
            let entry = format!("{} {text}\n", utc_timestamp(now));
            if file.write_all(entry.as_bytes()).is_ok() {
                self.written += entry.len() as u64;
            }
        }
    }
}

static SIDECAR_LOG: Mutex<Option<SidecarLog>> = Mutex::new(None);

/// The shell is about to stop this cockpit itself (a quit, a restart): the next cockpit reads it
/// in `unclean-exit.ts` and does not report the stop as an unclean shutdown.
fn stopped_by_app_line(pid: u32) -> String {
    format!("--- cockpit process pid {pid} stopped by the app")
}

fn persist_sidecar_line(text: &str) {
    let mut guard = SIDECAR_LOG.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard
        .get_or_insert_with(|| SidecarLog::open(sidecar_log_path(), SIDECAR_LOG_MAX_BYTES))
        .line(text, std::time::SystemTime::now());
}

/// `2026-11-25T12:37:33.147Z`, without a date crate.
fn utc_timestamp(time: std::time::SystemTime) -> String {
    let since = time.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let rem = secs % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600,
        rem % 3_600 / 60,
        rem % 60,
        since.subsec_millis()
    )
}

/// Howard Hinnant's days-to-civil: days since 1970-01-01 to (year, month, day).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The URL a sidecar that handed off to an ALREADY-RUNNING cockpit announced before exiting 0
/// (`cezar-handoff: <url>`, written by the CLI). Only loopback http is ever attached to
/// (telemetry f3893dd3).
fn handoff_url(lines: &[String]) -> Option<url::Url> {
    let marked = lines.iter().rev().find_map(|line| line.trim().strip_prefix("cezar-handoff:"));
    let raw = marked.or_else(|| unmarked_handoff(lines))?.trim();
    let url = url::Url::parse(raw).ok()?;
    let loopback = match url.host()? {
        url::Host::Ipv4(ip) => ip.is_loopback(),
        url::Host::Ipv6(ip) => ip.is_loopback(),
        url::Host::Domain(name) => name == "localhost",
    };
    (url.scheme() == "http" && loopback && url.port().is_some()).then_some(url)
}

/// The shell updates apart from cezar, and cezar up to 0.20.0 hands off without the marker: the
/// `cockpit →` line after its "already running" line is then the announcement (telemetry 5af5aec6).
fn unmarked_handoff(lines: &[String]) -> Option<&str> {
    let start = lines.iter().rposition(|line| line.trim().starts_with("cockpit already running (pid "))?;
    lines[start + 1..].iter().find_map(|line| line.trim().strip_prefix("cockpit →"))
}

/// A clean exit after a hand-off is not a stop: the window joins the cockpit that is already up.
/// The pipe readers may trail the exit by a moment, so the log is polled briefly.
fn attach_to_running(window: &WebviewWindow, shell: &Shell, log: &Mutex<VecDeque<String>>) -> bool {
    for _ in 0..10 {
        let lines = log.lock().unwrap().iter().cloned().collect::<Vec<_>>();
        if let Some(url) = handoff_url(&lines) {
            // The marker is only a claim: trust the port (and IPC via is_own_origin) once a cezar answers there.
            let port = url.port().unwrap_or_default();
            if health_version(port).is_none() {
                return false;
            }
            shell.port.store(port, Ordering::SeqCst);
            let target = url::Url::parse(&local_cockpit_url(port)).unwrap_or(url);
            let _ = window.navigate(target);
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

/// The page's `report` mode, after adding what only the shell knows: the active cezar and where
/// Node came from.
fn report_param(failure: Option<Failure>, log: &str) -> &'static str {
    let Some(failure) = failure else { return telemetry::Reported::Off.as_param() };
    let node = match tool_path().node_dir {
        Some(dir) if dir.starts_with(managed_node_root()) => "managed",
        Some(_) => "install_folder",
        None => "path",
    };
    let failure = failure.with("cezar.version", active_id(&cezar_home().join("versions"))).with("node.source", node);
    telemetry::report_or_offer(failure, log).as_param()
}

/// The failure page's "Send error report" button. The splash only — never the cockpit, which
/// has its own reporting. The send runs off the main thread; the page hears back through `eval`.
#[tauri::command]
fn send_error_report(window: WebviewWindow) {
    if !caller_is_splash(&window) {
        return;
    }
    std::thread::spawn(move || {
        let sent = telemetry::send_offered();
        let _ = window.eval(&format!("window.cezarSplash && window.cezarSplash.reportSent && window.cezarSplash.reportSent({sent})"));
    });
}

fn app_origin() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }
}

fn js_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

fn urlencode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_taken_port_is_recognised_in_the_cockpit_output() {
        assert!(port_was_taken("Error: listen EADDRINUSE: address already in use 127.0.0.1:4321"));
        assert!(port_was_taken("bind: Address already in use"));
        assert!(!port_was_taken("Error: EACCES: permission denied"));
        assert!(!port_was_taken(""));
    }

    #[test]
    fn marks_only_a_sidecar_that_replaces_an_exited_one() {
        let marker = |predecessor| {
            let mut command = command("node");
            apply_restart_env(&mut command, predecessor);
            command
                .get_envs()
                .filter(|(key, _)| *key == "CEZ_RESTARTED_FROM")
                .map(|(key, value)| (key.to_owned(), value.map(|v| v.to_owned())))
                .collect::<Vec<_>>()
        };
        let key = std::ffi::OsString::from("CEZ_RESTARTED_FROM");
        assert_eq!(marker(Some(4242)), vec![(key.clone(), Some(std::ffi::OsString::from("4242")))]);
        // No predecessor: an inherited marker is explicitly removed, not passed through.
        assert_eq!(marker(None), vec![(key, None)]);
    }

    fn url(raw: &str) -> url::Url {
        url::Url::parse(raw).unwrap()
    }

    /// The boot project rides `--repo`, never the cwd: a cwd the app may not read made cezar
    /// exit 1 before answering (telemetry 5af5aec6).
    #[test]
    fn the_sidecar_boots_its_project_through_repo() {
        let entry = Path::new("/c/index.js");
        assert_eq!(sidecar_args(entry, 4321, None), ["/c/index.js", "serve", "--no-open", "--port", "4321"]);
        assert_eq!(
            sidecar_args(entry, 4321, Some(Path::new("/Users/o/Documents/my app"))),
            ["/c/index.js", "serve", "--no-open", "--port", "4321", "--repo", "/Users/o/Documents/my app"]
        );
    }

    fn lines(raw: &[&str]) -> Vec<String> {
        raw.iter().map(|line| line.to_string()).collect()
    }

    /// Telemetry f3893dd3: exit 0 after "cockpit already running" is a hand-off to attach to.
    #[test]
    fn a_handoff_announcement_names_the_cockpit_to_attach_to() {
        let log = lines(&[
            "  cockpit already running (pid 1066794) — opened admin-v2",
            "  cockpit → http://127.0.0.1:4321/p/admin-v2/",
            "cezar-handoff: http://127.0.0.1:4321/p/admin-v2/",
        ]);
        assert_eq!(handoff_url(&log).map(|u| u.to_string()).as_deref(), Some("http://127.0.0.1:4321/p/admin-v2/"));
        assert!(handoff_url(&lines(&["cezar-handoff: http://localhost:4400/"])).is_some());
        assert!(handoff_url(&lines(&["cezar-handoff: http://[::1]:4400/"])).is_some());
    }

    /// Telemetry 5af5aec6: verbatim output of `@open-mercato/cezar@0.20.0`, which predates the marker.
    #[test]
    fn a_handoff_from_a_cezar_without_the_marker_is_attached_to() {
        for (summary, page) in [
            ("opened a", "http://127.0.0.1:47411/p/a/"),
            ("added b", "http://127.0.0.1:47411/p/b/"),
            ("launch root is not registrable", "http://127.0.0.1:47411/p/default/"),
        ] {
            let log = vec![format!("  cockpit already running (pid 1590673) — {summary}"), format!("  cockpit → {page}")];
            assert_eq!(handoff_url(&log).map(|u| u.to_string()).as_deref(), Some(page), "{summary}");
        }
        // stdout and stderr share the log, so a warning can land between the two lines.
        let split = lines(&[
            "  cockpit already running (pid 7) — launch root is not registrable",
            "(node:7) ExperimentalWarning: something",
            "  cockpit → http://127.0.0.1:4321/p/default/",
        ]);
        assert!(handoff_url(&split).is_some());
        // Half the announcement, a URL printed before it, or one that is not loopback: no attach.
        assert!(handoff_url(&lines(&["  cockpit already running (pid 7) — opened a"])).is_none());
        assert!(handoff_url(&lines(&["  cockpit → http://127.0.0.1:4321/", "  cockpit already running (pid 7) — opened a"])).is_none());
        assert!(handoff_url(&lines(&["  cockpit already running (pid 7) — opened a", "  cockpit → http://example.com:4321/"])).is_none());
    }

    #[test]
    fn only_loopback_http_with_a_port_is_attached_to() {
        for bad in [
            "cezar-handoff: https://127.0.0.1:4321/",
            "cezar-handoff: http://example.com:4321/",
            "cezar-handoff: http://127.0.0.1/",
            "cezar-handoff: file:///etc/passwd",
            "cezar-handoff: not a url",
        ] {
            assert!(handoff_url(&lines(&[bad])).is_none(), "{bad}");
        }
        // The human line alone is not a machine contract; a plain stop has no hand-off.
        assert!(handoff_url(&lines(&["  cockpit → http://127.0.0.1:4321/"])).is_none());
        assert!(handoff_url(&[]).is_none());
    }

    #[test]
    fn a_stop_by_the_app_is_logged_in_the_shape_the_cockpit_reads() {
        // packages/cezar/src/unclean-exit.ts matches this line exactly.
        assert_eq!(stopped_by_app_line(87001), "--- cockpit process pid 87001 stopped by the app");
    }

    #[cfg(unix)]
    #[test]
    fn stop_sidecar_logs_only_when_stopping_a_live_child() {
        // Already exited before stop_sidecar runs: must not claim the app stopped it.
        let mut dead = command("sh").args(["-c", "exit 0"]).spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if matches!(dead.try_wait(), Ok(Some(_))) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut logged_dead = None;
        stop_sidecar_with(&mut dead, |pid| logged_dead = Some(pid));
        assert_eq!(logged_dead, None);

        // Live child: logs its pid and terminates it.
        let mut live = command("sh").args(["-c", "sleep 30"]).spawn().unwrap();
        let live_pid = live.id();
        let mut logged_live = None;
        stop_sidecar_with(&mut live, |pid| logged_live = Some(pid));
        let _ = live.wait();
        assert_eq!(logged_live, Some(live_pid));
    }

    #[test]
    fn a_signal_death_is_reported_with_its_name() {
        assert_eq!(killed_detail(9), "The cockpit process was killed by signal 9 (SIGKILL).");
        assert_eq!(killed_detail(64), "The cockpit process was killed by signal 64.");
        let failure = killed_failure(9);
        assert_eq!(failure.code, "sidecar_killed");
        assert!(with_log_hint("x").ends_with(&format!("saved in {}.", sidecar_log_path().display())));
    }

    #[cfg(unix)]
    #[test]
    fn a_killed_child_reports_its_signal_and_an_exited_one_none() {
        let killed = command("sh").args(["-c", "kill -9 $$"]).status().unwrap();
        assert_eq!(killed.code(), None);
        assert_eq!(exit_signal(killed), Some(9));
        let exited = command("sh").args(["-c", "exit 3"]).status().unwrap();
        assert_eq!(exit_signal(exited), None);
    }

    #[test]
    fn timestamps_are_utc_iso() {
        let at = |secs: u64, millis: u64| std::time::UNIX_EPOCH + Duration::from_secs(secs) + Duration::from_millis(millis);
        assert_eq!(utc_timestamp(at(0, 0)), "1970-01-01T00:00:00.000Z");
        assert_eq!(utc_timestamp(at(1_795_351_053, 147)), "2026-11-22T12:37:33.147Z");
        assert_eq!(utc_timestamp(at(951_782_400, 0)), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn the_sidecar_log_appends_and_rotates_one_generation() {
        let dir = std::env::temp_dir().join(format!("cezar-sidecar-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("logs").join(SIDECAR_LOG_FILE);
        let now = std::time::UNIX_EPOCH;
        let mut log = SidecarLog::open(path.clone(), 64);
        log.line("first line of output", now);
        log.line("second line, past the cap", now);
        log.line("third", now);
        let rotated = std::fs::read_to_string(dir.join("logs").join("cockpit.log.1")).unwrap();
        assert!(rotated.contains("1970-01-01T00:00:00.000Z first line of output\n"));
        assert!(rotated.contains("second line, past the cap"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "1970-01-01T00:00:00.000Z third\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_start_screen_names_a_step_never_a_path() {
        assert!(!STARTING_DETAIL.contains('/') && !STARTING_DETAIL.contains('\\'));
        assert!(HEALTH_POLL <= Duration::from_millis(100));
    }

    #[test]
    fn a_clean_exit_is_a_stop_not_an_error_report() {
        assert!(stopped_failure(0).is_none());
        let failure = stopped_failure(1).expect("a non-zero exit is reported");
        assert_eq!(failure.code, "sidecar_exited");
        assert_eq!(failure.message, "The cockpit process exited with status 1.");
    }

    /// The cockpit listens for exactly this event name and detail (`use-task-switch-shortcut.ts`).
    #[test]
    fn a_global_chord_dispatches_the_switch_event_the_cockpit_listens_for() {
        assert_eq!(
            task_switch_script("next"),
            "window.dispatchEvent(new CustomEvent('cezar:switch-task', { detail: \"next\" }))"
        );
        assert_eq!(TASK_SWITCH_SHORTCUTS.map(|(_, direction)| direction), ["previous", "next"]);
    }

    /// #2409: Ctrl+Alt is AltGr off macOS, so the new-task chord must never be one.
    #[test]
    fn the_new_task_chord_is_not_altgr() {
        assert!(!is_altgr_chord(NEW_TASK_SHORTCUT));
        assert!(is_altgr_chord("CmdOrCtrl+Alt+N"));
        assert!(is_altgr_chord("Ctrl+Alt+N"));
        assert!(!is_altgr_chord("Cmd+Alt+N"));
        assert!(!is_altgr_chord("Super+Shift+N"));
        assert!(NEW_TASK_SHORTCUT.parse::<Shortcut>().is_ok());
    }

    #[test]
    fn the_development_channel_follows_no_dist_tag() {
        assert_eq!(channel_tag(Some("development")), None);
        assert_eq!(channel_tag(Some("nightly")), Some("nightly"));
        assert_eq!(channel_tag(Some("stable")), Some("latest"));
        assert_eq!(channel_tag(None), Some("latest"));
    }

    #[test]
    fn a_checkout_dev_version_is_not_older_than_its_release() {
        assert!(!version_newer("0.15.2", "0.15.2-dev"));
        assert!(version_newer("0.15.3", "0.15.2-dev"));
        assert!(version_newer("0.15.2", "0.15.2-nightly.20261019.4"));
    }

    #[test]
    fn a_linked_worktree_reads_as_its_branch() {
        assert_eq!(version_label("0.13.0", "link", Some("cez/cb28888e")), "cez/cb28888e — 0.13.0 (worktree)");
        assert_eq!(version_label("0.13.0", "link", None), "0.13.0 (worktree)");
        assert_eq!(version_label("0.13.0", "local", None), "0.13.0 (local build)");
        assert_eq!(version_label("0.13.0", "registry", None), "0.13.0");
    }

    #[test]
    fn the_version_switcher_needs_something_to_switch_to() {
        assert!(!switcher_has_choices(0));
        assert!(!switcher_has_choices(1));
        assert!(switcher_has_choices(2));
    }

    #[test]
    fn the_bundle_may_use_the_microphone_it_advertises() {
        // telemetry c55c7b0b: hardened runtime + no usage strings = every dictation `not-allowed`.
        let dir = env!("CARGO_MANIFEST_DIR");
        let read = |name: &str| std::fs::read_to_string(format!("{dir}/{name}")).unwrap();
        let conf: serde_json::Value = serde_json::from_str(&read("tauri.conf.json")).unwrap();
        let entitlements = conf["bundle"]["macOS"]["entitlements"].as_str().unwrap();
        assert!(read(entitlements).contains("com.apple.security.device.audio-input"));
        let info = read("Info.plist");
        assert!(info.contains("NSMicrophoneUsageDescription"));
        assert!(info.contains("NSSpeechRecognitionUsageDescription"));
        assert!(INIT_SCRIPT.contains("microphone: true"));
    }

    #[test]
    fn the_update_card_can_reach_its_restart_command() {
        // The card is shown on every platform, before the macOS-only title strip code returns.
        let before_macos_only = INIT_SCRIPT.split("if (platform !== \"macos\"").next().unwrap();
        assert!(before_macos_only.contains("showShellUpdate"));
        assert!(before_macos_only.contains("invoke('restart_to_update')"));
        let capability = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json")).unwrap();
        assert!(capability.contains("\"allow-restart-to-update\""));
    }

    #[test]
    fn every_restart_settles_a_shell_update_installing_in_place() {
        // Restarting while the plugin replaces the bundle starts a half-swapped app (macOS, AppImage).
        let source = include_str!("lib.rs");
        for command in ["fn restart_to_update(", "fn restart_app("] {
            let body = source.split(command).nth(1).expect(command);
            let body = &body[..body.find("app.restart()").expect("restarts")];
            assert!(body.contains("settle_shell_update_fetch("), "{command} must wait out a fetch in flight");
        }
    }

    #[test]
    fn app_nap_never_throttles_the_server_it_supervises() {
        // A locked screen napped the app and paired phones lost the relay (2026-11-15).
        let info = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/Info.plist")).unwrap();
        let key = info.find("<key>NSAppSleepDisabled</key>").expect("NSAppSleepDisabled is set");
        assert!(info[key..].trim_start_matches("<key>NSAppSleepDisabled</key>").trim_start().starts_with("<true/>"));
    }

    /// The legacy inset rule matches `div`s under the app shell, and the strip and the row this
    /// script adds ARE `div`s under the app shell. Inset too, the row pushed the version chip
    /// onto the brand row (shell 0.1.1).
    #[test]
    fn the_legacy_inset_spares_what_the_shell_adds() {
        let rule = INIT_SCRIPT.split("padding-top:28px!important").next().unwrap();
        let selector = rule.rsplit("style.textContent").next().unwrap();
        assert!(selector.contains(":not([data-cez-legacy-titlebar])"), "{selector}");
        assert!(selector.contains(":not([data-cez-titlebar-items])"), "{selector}");
    }

    #[test]
    fn own_origin_is_the_splash_and_the_cockpit_on_the_spawned_port() {
        assert!(is_own_origin(&url("tauri://localhost/index.html"), 0));
        assert!(is_own_origin(&url("http://tauri.localhost/"), 4321));
        assert!(is_own_origin(&url("http://127.0.0.1:4321/p/x/tasks"), 4321));
        assert!(is_own_origin(&url("http://localhost:4321/"), 4321));
    }

    /// The splash's script runs only inside the app, so nothing else would notice a syntax error
    /// that leaves every failure page without its message, report card and Restart button.
    #[test]
    #[ignore = "needs node"]
    fn the_splash_script_parses() {
        let html = include_str!("../../ui/index.html");
        let script = html.split("<script>").nth(1).and_then(|rest| rest.split("</script>").next()).expect("an inline script");
        let file = std::env::temp_dir().join(format!("cezar-splash-{}.js", std::process::id()));
        std::fs::write(&file, script).unwrap();
        let output = command("node").arg("--check").arg(&file).output().expect("node on PATH");
        let _ = std::fs::remove_file(&file);
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }

    #[test]
    fn another_local_server_is_not_ours() {
        assert!(!is_own_origin(&url("http://localhost:3000/"), 4321));
        assert!(!is_own_origin(&url("http://127.0.0.1:4322/"), 4321));
        assert!(!is_own_origin(&url("http://localhost/"), 4321));
        assert!(!is_own_origin(&url("https://localhost:4321/"), 4321));
        assert!(!is_own_origin(&url("https://example.com/"), 4321));
        // No sidecar yet: nothing on loopback is trusted.
        assert!(!is_own_origin(&url("http://127.0.0.1:4321/"), 0));
    }

    /// The Preview's iframe goes through the navigation hook too; refusing it there left every
    /// framed dev server blank in the app while it worked in a browser.
    #[test]
    fn a_frame_may_load_any_web_page_but_not_other_schemes() {
        assert!(may_be_a_frame(&url("http://localhost:5177/#1")));
        assert!(may_be_a_frame(&url("https://example.com/")));
        assert!(may_be_a_frame(&url("about:blank")));
        assert!(!may_be_a_frame(&url("mailto:someone@example.com")));
        assert!(!may_be_a_frame(&url("file:///etc/passwd")));
    }

    /// GHSA-7359-xf8g-8826: a page's `window.open` must not reach a local protocol handler.
    #[test]
    fn only_web_and_mail_addresses_are_handed_to_the_os() {
        assert_eq!(openable_url("http://127.0.0.1/&calc").as_deref(), Some("http://127.0.0.1/&calc"));
        assert_eq!(openable_url("https://example.com/").as_deref(), Some("https://example.com/"));
        assert!(openable_url("mailto:someone@example.com").is_some());
        assert_eq!(openable_url("file:///C:/Windows/System32/calc.exe"), None);
        assert_eq!(openable_url("ms-msdt:/id PCWDiagnostic"), None);
        assert_eq!(openable_url("search-ms:query=x"), None);
        assert_eq!(openable_url("not a url"), None);
    }

    #[test]
    fn browser_url_rewrites_the_host_only() {
        assert_eq!(
            browser_url(url("http://127.0.0.1:4321/p/a?from=127.0.0.1")),
            "http://localhost:4321/p/a?from=127.0.0.1"
        );
        assert_eq!(browser_url(url("http://localhost:4321/x")), "http://localhost:4321/x");
    }

    // ---- the managed layout ------------------------------------------------------------------

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cezar-desktop-test-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// What `npm install --prefix <staging>` leaves behind, for a package at `version`.
    fn fake_npm(version: &'static str) -> impl FnOnce(&Path) -> Result<(), String> {
        move |staging| {
            let package = staging.join("node_modules").join("@open-mercato").join("cezar");
            std::fs::create_dir_all(package.join("dist")).unwrap();
            std::fs::write(package.join("package.json"), format!(r#"{{"name":"@open-mercato/cezar","version":"{version}"}}"#)).unwrap();
            std::fs::write(package.join("dist").join("index.js"), format!("// {version}\n")).unwrap();
            Ok(())
        }
    }

    fn leftovers(versions: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(versions)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with('.'))
            .collect();
        names.sort();
        names
    }

    #[test]
    fn version_ids_are_plain_versions() {
        for id in ["0.12.0", "0.12.0+local", "0.12.0-nightly.20260927.60"] {
            assert!(valid_version_id(id), "{id}");
        }
        for id in ["", "..", "a..b", ".hidden", "-weird", "/etc", "a/b", "a\\b", "has space", "0.1.0;rm"] {
            assert!(!valid_version_id(id), "{id}");
        }
    }

    #[test]
    fn install_puts_a_version_in_place_and_makes_it_current() {
        let scratch = Scratch::new("install");
        let versions = scratch.0.join("versions");
        assert_eq!(managed_entry(&versions), None);

        assert_eq!(install_into(&versions, fake_npm("0.12.0")).unwrap(), "0.12.0");
        assert_eq!(active_id(&versions).as_deref(), Some("0.12.0"));
        let entry = managed_entry(&versions).expect("an entry after install");
        assert_eq!(std::fs::read_to_string(&entry).unwrap(), "// 0.12.0\n");
        let manifest: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(versions.join("0.12.0").join(".cezar-install.json")).unwrap()).unwrap();
        assert_eq!(manifest["version"], "0.12.0");
        assert_eq!(manifest["source"], "registry");
        assert!(leftovers(&versions).is_empty(), "staging left behind: {:?}", leftovers(&versions));

        // A second version replaces `current`, and the first stays installed.
        assert_eq!(install_into(&versions, fake_npm("0.13.0")).unwrap(), "0.13.0");
        assert_eq!(active_id(&versions).as_deref(), Some("0.13.0"));
        assert_eq!(std::fs::read_to_string(managed_entry(&versions).unwrap()).unwrap(), "// 0.13.0\n");
        assert!(entry_under(&versions.join("0.12.0")).is_file());

        // Switching back is a link flip.
        activate(&versions, "0.12.0").unwrap();
        assert_eq!(active_id(&versions).as_deref(), Some("0.12.0"));
        assert_eq!(std::fs::read_to_string(managed_entry(&versions).unwrap()).unwrap(), "// 0.12.0\n");
    }

    #[test]
    fn installing_the_version_already_in_place_keeps_it() {
        let scratch = Scratch::new("reinstall");
        let versions = scratch.0.join("versions");
        install_into(&versions, fake_npm("0.12.0")).unwrap();
        let marker = versions.join("0.12.0").join("kept");
        std::fs::write(&marker, "x").unwrap();
        assert_eq!(install_into(&versions, fake_npm("0.12.0")).unwrap(), "0.12.0");
        assert!(marker.is_file(), "the running version's directory was replaced");
        assert!(leftovers(&versions).is_empty());
    }

    #[test]
    fn a_failed_or_hostile_install_changes_nothing() {
        let scratch = Scratch::new("refuse");
        let versions = scratch.0.join("versions");
        install_into(&versions, fake_npm("0.12.0")).unwrap();

        assert!(install_into(&versions, |_| Err("npm exited with 1".into())).is_err());
        assert!(install_into(&versions, fake_npm("..")).unwrap_err().contains("refusing version id"));
        assert!(install_into(&versions, fake_npm("../../escape")).is_err());
        // No entry file: not a built package.
        assert!(install_into(&versions, |staging| {
            let package = staging.join("node_modules").join("@open-mercato").join("cezar");
            std::fs::create_dir_all(&package).unwrap();
            std::fs::write(package.join("package.json"), r#"{"version":"9.9.9"}"#).unwrap();
            Ok(())
        })
        .is_err());

        assert_eq!(active_id(&versions).as_deref(), Some("0.12.0"));
        assert!(!versions.join("9.9.9").exists());
        assert!(leftovers(&versions).is_empty(), "staging left behind: {:?}", leftovers(&versions));
        assert!(activate(&versions, "1.0.0").is_err(), "activated a version that is not installed");
        assert!(activate(&versions, "..").is_err());
    }

    #[test]
    fn current_as_a_text_file_is_followed() {
        let scratch = Scratch::new("textfile");
        let versions = scratch.0.join("versions");
        install_into(&versions, fake_npm("0.12.0")).unwrap();
        let current = versions.join("current");
        if std::fs::remove_dir(&current).is_err() {
            std::fs::remove_file(&current).unwrap();
        }
        std::fs::write(&current, "0.12.0\n").unwrap();
        assert_eq!(active_id(&versions).as_deref(), Some("0.12.0"));
        assert_eq!(managed_entry(&versions), Some(entry_under(&versions.join("0.12.0"))));
        // And a link replaces the text file on the next switch.
        activate(&versions, "0.12.0").unwrap();
        assert!(entry_under(&current).is_file());
    }

    #[test]
    fn timestamps_are_iso_utc() {
        assert_eq!(iso_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_unix(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(iso_from_unix(1_790_593_387), "2026-09-28T11:03:07Z");
    }

    #[test]
    fn a_posix_command_keeps_every_argument_whole() {
        assert_eq!(
            posix_script(None, None, "node", &["/Users/o'neil/my app/index.js", "serve", "--port", "4321"]),
            r#"exec 'node' '/Users/o'\''neil/my app/index.js' 'serve' '--port' '4321'"#
        );
        assert_eq!(
            posix_script(None, Some("/Users/o'neil/.nvm/bin:/usr/bin"), "node", &["-v"]),
            r#"export PATH='/Users/o'\''neil/.nvm/bin:/usr/bin'; exec 'node' '-v'"#
        );
        assert_eq!(posix_script(Some("/h/.nvm/v22/bin"), Some("/usr/bin"), "npm", &["-v"]), r#"export PATH='/h/.nvm/v22/bin:/usr/bin'; exec 'npm' '-v'"#);
        assert_eq!(posix_script(Some("/h/.nvm/v22/bin"), None, "node", &[]), r#"export PATH='/h/.nvm/v22/bin':"$PATH"; exec 'node'"#);
    }

    #[cfg(unix)]
    fn fake_node(dir: &Path, prints: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        let node = dir.join("node");
        std::fs::write(&node, format!("#!/bin/sh\necho {prints}\n")).unwrap();
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// Lazy-loaded nvm and friends: `node` is on no PATH a shell reports, but it is installed.
    #[cfg(unix)]
    #[test]
    fn known_install_folders_are_listed_newest_manager_install_first() {
        let home = std::env::temp_dir().join(format!("cez-desktop-dirs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for dir in [
            ".nvm/versions/node/v18.20.0/bin",
            ".nvm/versions/node/v20.9.0/bin",
            ".nvm/versions/node/v22.11.0/bin",
            ".local/share/fnm/aliases/default/bin",
            ".local/share/mise/installs/node/22.1.0/bin",
            ".asdf/installs/nodejs/21.0.0/bin",
            "n/bin",
        ] {
            fake_node(&home.join(dir), "x");
        }
        std::fs::create_dir_all(home.join(".volta/bin")).unwrap(); // no node in it
        let home_str = home.to_string_lossy().into_owned();
        let dirs = candidate_node_dirs(&|name| (name == "HOME").then(|| home_str.clone()));
        let ours = dirs.into_iter().filter(|dir| dir.starts_with(&home)).collect::<Vec<_>>();
        assert_eq!(
            ours,
            [
                ".nvm/versions/node/v22.11.0/bin",
                ".nvm/versions/node/v20.9.0/bin",
                ".local/share/fnm/aliases/default/bin",
                ".local/share/mise/installs/node/22.1.0/bin",
                ".asdf/installs/nodejs/21.0.0/bin",
                "n/bin",
            ]
            .map(|dir| home.join(dir))
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_folder_names_read_as_versions() {
        assert_eq!(parse_node_version("v22.11.0"), Some((22, 11, 0)));
        assert_eq!(parse_node_version("20.9.1"), Some((20, 9, 1)));
        assert_eq!(parse_node_version("node@22"), Some((22, 0, 0)));
        for junk in ["lts", "22", "node", "v22.1", "v22.1.0.1", "node@", ".DS_Store"] {
            assert_eq!(parse_node_version(junk), None, "{junk}");
        }
    }

    /// An old Node first on PATH must not hide a newer one a version manager installed.
    #[cfg(unix)]
    #[test]
    fn the_first_install_folder_with_node_20_wins() {
        let root = std::env::temp_dir().join(format!("cez-desktop-find-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        fake_node(&root.join("old"), "18.19.0");
        fake_node(&root.join("broken"), "");
        fake_node(&root.join("good"), "22.11.0");
        fake_node(&root.join("later"), "24.0.0");
        let dirs = ["missing", "old", "broken", "good", "later"].map(|name| root.join(name));
        assert_eq!(find_node_in(&dirs), Some((root.join("good"), "22.11.0".to_string())));
        assert_eq!(find_node_in(&dirs[..3]), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// npm and the sidecar run the Node `check_node` found, not an older one later on PATH.
    #[cfg(unix)]
    #[test]
    fn the_found_node_folder_goes_first_on_path() {
        let root = std::env::temp_dir().join(format!("cez-desktop-prefix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        fake_node(&root.join("system"), "old");
        fake_node(&root.join("nvm"), "new");
        let base = format!("{}:/usr/bin:/bin", root.join("system").display());
        let script = posix_script(Some(&root.join("nvm").to_string_lossy()), Some(&base), "node", &[]);
        let output = command("/bin/sh").args(["-c", &script]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "new");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_fresh_registry_path_keeps_what_the_process_added() {
        assert_eq!(merge_paths(r"C:\nodejs;;C:\Windows", r"c:\windows;C:\Tools;", ';'), r"C:\nodejs;C:\Windows;C:\Tools");
    }

    #[test]
    fn the_interactive_path_ignores_whatever_rc_files_print() {
        let noisy = format!("Welcome!\n\n{PATH_MARKER}\n/a/.nvm/bin:/usr/bin\n{PATH_MARKER}\nbye\n");
        assert_eq!(parse_marked_path(&noisy).as_deref(), Some("/a/.nvm/bin:/usr/bin"));
        assert_eq!(parse_marked_path("no markers here"), None);
        assert_eq!(parse_marked_path(&format!("{PATH_MARKER}\n/usr/bin\n")), None, "truncated output");
        assert_eq!(parse_marked_path(&format!("{PATH_MARKER}\n\n{PATH_MARKER}\n")), None, "empty PATH");
    }

    /// The Intel report: nvm lives in ~/.zshrc, which a login-only shell never reads.
    #[cfg(not(windows))]
    #[test]
    fn the_interactive_path_sees_what_only_an_rc_file_adds() {
        let home = std::env::temp_dir().join(format!("cez-desktop-rc-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join(".zshrc"), "echo noise; export PATH=\"/from/zshrc:$PATH\"\n").unwrap();
        let script = format!("ZDOTDIR={} exec /bin/zsh \"$@\"", shell_quote(&home.to_string_lossy()));
        let shim = home.join("shell");
        std::fs::write(&shim, format!("#!/bin/sh\n{script}\n")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o755)).unwrap();
        if Path::new("/bin/zsh").exists() {
            let path = resolve_interactive_path(&shim.to_string_lossy(), Duration::from_secs(10)).expect("a PATH");
            assert!(path.starts_with("/from/zshrc:"), "{path}");
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[cfg(not(windows))]
    #[test]
    fn a_hung_rc_file_degrades_instead_of_blocking() {
        use std::os::unix::fs::PermissionsExt;
        let shim = std::env::temp_dir().join(format!("cez-desktop-hung-{}", std::process::id()));
        std::fs::write(&shim, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o755)).unwrap();
        let started = Instant::now();
        assert_eq!(resolve_interactive_path(&shim.to_string_lossy(), Duration::from_millis(200)), None);
        assert!(started.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_file(&shim);
    }

    // ---- against the real tools (CI runs these with `--ignored`; they need Node on PATH) ------

    /// The reviewer's dead screen: on Windows the shell asked `cmd` to run a POSIX script and
    /// reported a missing Node with Node installed.
    #[test]
    #[ignore = "needs Node.js on PATH"]
    fn finds_the_node_on_path() {
        let version = check_node().expect("Node 20+ on PATH");
        assert!(version.split('.').next().unwrap().parse::<u32>().unwrap() >= 20, "{version}");
    }

    /// The sidecar's whole launch: node is started with the entry and the arguments cezar
    /// expects, the project as `--repo` (not the cwd), the right environment, and its health
    /// answers on the port.
    #[test]
    #[ignore = "needs Node.js on PATH"]
    fn starts_a_sidecar_and_hears_its_health() {
        let scratch = Scratch::new("side car");
        let script = r#"const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const project = args[args.indexOf('--repo') + 1];
assert.equal(args[0], 'serve');
assert.ok(args.includes('--no-open'));
assert.equal(process.env.CEZ_DESKTOP, '1');
assert.equal(process.env.CEZ_SUPERVISED, '1');
assert.ok(Number(process.env.CEZ_SUPERVISOR_PID) > 0);
assert.notEqual(process.cwd(), fs.realpathSync(project));
assert.ok(!Object.keys(process.env).some((name) => {
  const key = name.toUpperCase();
  return key.startsWith('CEZAR_ENDPOINT_') || key === 'CEZAR_MANAGED_ANTHROPIC_KEY';
}), 'managed environment reached the sidecar');
assert.ok(process.env.ANTHROPIC_AUTH_TOKEN !== 'synthetic-desktop-sidecar-token');
let version = '9.9.9-test';
if (process.platform === 'darwin') {
  // The updater classifies the lexical argv entry, while Node loads the linked checkout's code.
  const versions = path.join(project, 'versions');
  const active = path.basename(fs.readlinkSync(path.join(versions, 'current')));
  assert.equal(process.argv[1], path.join(versions, active, 'node_modules', '@open-mercato', 'cezar', 'dist', 'index.js'));
  version = require('../package.json').version;
  if (version === '9.9.7') {
    assert.equal(process.env.CEZ_DISCLAIM_EXEC, undefined, 'legacy sidecar must launch providers directly');
    assert.equal(process.env.CEZAR_DISCLAIM_PROVIDER_EXEC, undefined, 'legacy sidecar cannot send fd auth');
    const { spawnSync } = require('node:child_process');
    // The older sidecar sets only the selected provider's credentials at spawn.
    for (const [name, env] of [
      ['ANTHROPIC_AUTH_TOKEN', { CEZAR_MANAGED_ANTHROPIC_KEY: '1', ANTHROPIC_AUTH_TOKEN: 'synthetic-selected-key' }],
      ['CEZAR_ENDPOINT_API_KEY', { CEZAR_ENDPOINT_API_KEY: 'synthetic-selected-key' }],
    ]) {
      const provider = spawnSync(process.execPath, [
        '-e', "process.exit(process.env[process.argv[1]] === 'synthetic-selected-key' ? 0 : 1)", name,
      ], { env: { ...process.env, ...env }, timeout: 5000 });
      assert.equal(provider.status, 0, 'selected credential did not reach provider');
    }
  } else {
    assert.ok(path.isAbsolute(process.env.CEZ_DISCLAIM_EXEC || ''), 'generic trampoline missing');
    assert.equal(process.env.CEZAR_DISCLAIM_PROVIDER_EXEC, '1', 'provider trampoline missing');
  }
} else {
  assert.equal(fs.realpathSync(project), __dirname);
}
require('node:http').createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ version }));
}).listen(port, '127.0.0.1');
"#;
        #[cfg(target_os = "macos")]
        {
            let versions = scratch.0.join("versions");
            let checkout = scratch.0.join("checkout");
            std::fs::create_dir_all(checkout.join("dist")).unwrap();
            std::fs::create_dir(checkout.join("src")).unwrap();
            std::fs::write(checkout.join("package.json"), r#"{"version":"9.9.9-test"}"#).unwrap();
            std::fs::write(checkout.join("dist/index.js"), script).unwrap();
            std::fs::create_dir(checkout.join("dist/core")).unwrap();
            std::fs::write(checkout.join("dist/core/codex-app-server-transport.js"),
                "codexEndpointConfig(endpoint);\nreturn spawnProvider(file, argv, { cwd, env }, auth);\n").unwrap();
            let version = "9.9.9+linked";
            let scope = versions.join(version).join("node_modules/@open-mercato");
            std::fs::create_dir_all(&scope).unwrap();
            std::os::unix::fs::symlink(&checkout, scope.join("cezar")).unwrap();
            let release = "9.9.8";
            fake_npm(release)(&versions.join(release)).unwrap();
            std::fs::write(entry_under(&versions.join(release)), script).unwrap();
            let legacy = "9.9.7";
            fake_npm(legacy)(&versions.join(legacy)).unwrap();
            let legacy_entry = entry_under(&versions.join(legacy));
            std::fs::write(&legacy_entry, script).unwrap();
            let core = legacy_entry.parent().unwrap().join("core");
            std::fs::create_dir(&core).unwrap();
            std::fs::write(core.join("codex-app-server-transport.js"),
                "codexEndpointConfig(endpoint);\nreturn nodeSpawn(file, argv, { cwd, env });\n").unwrap();

            for (id, expected) in [(version, "9.9.9-test"), (legacy, legacy), (release, release)] {
                activate(&versions, id).unwrap();
                let entry = managed_entry(&versions).unwrap();
                assert_sidecar_health(&entry, &scratch.0, expected);
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            // `.cjs`: a temp dir can sit under a package.json that says "type": "module".
            let entry = scratch.0.join("index.cjs");
            std::fs::write(&entry, script).unwrap();
            assert_sidecar_health(&entry, &scratch.0, "9.9.9-test");
        }
    }

    fn assert_sidecar_health(entry: &Path, project: &Path, expected: &str) {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(VecDeque::new()));
        let mut child = spawn_sidecar(entry, port, Some(project), None, log.clone(), None).expect("node starts");
        let version = wait_for_health(port, &mut child, Duration::from_secs(20));
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(version.as_deref(), Some(expected), "sidecar output: {:?}", log.lock().unwrap());
    }

    fn log_lines(raw: &str) -> Vec<String> {
        raw.lines().map(str::to_owned).collect()
    }

    /// The tail telemetry 7a3f659a carried: a root-owned ~/.npm, reported as a missing Node.
    const ROOT_OWNED_CACHE: &str = "npm warn ERESOLVE overriding peer dependency
npm error code EACCES
npm error syscall mkdir
npm error path /Users/ann/.npm/_cacache/index-v5/57/89
npm error errno EACCES
npm error
npm error Your cache folder contains root-owned files, due to a bug in previous versions of npm which has since been addressed.
npm error
npm error To permanently fix this problem, please run:
npm error   sudo chown -R 502:20 \"/Users/ann/.npm\"";

    #[test]
    fn a_root_owned_npm_cache_is_recognized() {
        assert!(npm_cache_unwritable(&log_lines(ROOT_OWNED_CACHE)));
        // npm 9 and older spell it `npm ERR!`.
        assert!(npm_cache_unwritable(&log_lines("npm ERR! code EPERM\nnpm ERR! path C:\\Users\\ann\\AppData\\Local\\npm-cache\\_cacache\\tmp")));
    }

    #[test]
    fn other_npm_failures_are_not_a_cache_problem() {
        assert!(!npm_cache_unwritable(&[]));
        assert!(!npm_cache_unwritable(&log_lines("npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope")));
        // Permission denied somewhere that is not npm's cache: a fresh cache would not help.
        assert!(!npm_cache_unwritable(&log_lines("npm error code EACCES\nnpm error path /Users/ann/.cezar/versions/.staging-shell-1")));
        assert!(!npm_cache_unwritable(&log_lines("npm error code ETIMEDOUT\nnpm error path /Users/ann/.npm/_cacache/tmp")));
    }

    #[test]
    fn an_npm_failure_names_npms_error_not_node() {
        assert_eq!(npm_exit_reason("exit status: 1", &log_lines(ROOT_OWNED_CACHE)), "npm exited with exit status: 1 (EACCES)");
        assert_eq!(npm_exit_reason("exit status: 1", &[]), "npm exited with exit status: 1");
    }

    /// npm itself, through the same command the shell builds: a real (small) install into a
    /// prefix with a space in it.
    #[test]
    #[ignore = "needs npm on PATH and the network"]
    fn runs_npm_with_a_prefix() {
        let scratch = Scratch::new("npm prefix");
        let prefix = scratch.0.to_string_lossy().into_owned();
        let output = tool_command(npm_program(), &["install", "--prefix", &prefix, "--no-audit", "--no-fund", "--no-package-lock", "is-number@7.0.0"])
            .stdin(Stdio::null())
            .output()
            .expect("npm starts");
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert!(scratch.0.join("node_modules").join("is-number").join("package.json").is_file());
    }
}
