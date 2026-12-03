use proc_macro2::{Spacing, TokenStream, TokenTree};
use std::path::Path;
use syn::ext::IdentExt;
use syn::visit::{self, Visit};

#[derive(Default)]
struct RawProcessApi(Option<String>);

fn is_constructor(ident: &syn::Ident) -> bool {
    let ident = ident.unraw();
    ident == "new" || ident == "default"
}

impl RawProcessApi {
    fn check_tokens(&mut self, stream: TokenStream) {
        let tokens: Vec<_> = stream.into_iter().collect();
        for (index, token) in tokens.iter().enumerate() {
            match token {
                TokenTree::Group(group) => self.check_tokens(group.stream()),
                TokenTree::Ident(ident) => {
                    self.visit_ident(ident);
                    if ident.unraw() == "ChildCommand"
                        && matches!(
                            &tokens[index + 1..],
                            [TokenTree::Punct(first), TokenTree::Punct(second), TokenTree::Ident(method), ..]
                                if first.as_char() == ':' && first.spacing() == Spacing::Joint
                                    && second.as_char() == ':' && is_constructor(method)
                        )
                    {
                        self.0
                            .get_or_insert_with(|| "ChildCommand constructor".into());
                    }
                }
                _ => {}
            }
        }
    }
}

impl<'ast> Visit<'ast> for RawProcessApi {
    fn visit_ident(&mut self, ident: &'ast syn::Ident) {
        let name = ident.to_string();
        if matches!(
            name.trim_start_matches("r#"),
            "Command"
                | "posix_spawn"
                | "posix_spawnp"
                | "fork"
                | "vfork"
                | "system"
                | "popen"
                | "execl"
                | "execle"
                | "execlp"
                | "execv"
                | "execve"
                | "execvp"
                | "execvpe"
                | "fexecve"
                | "_system"
                | "_wsystem"
                | "_popen"
                | "_wpopen"
                | "CreateProcessA"
                | "CreateProcessW"
                | "CreateProcessAsUserA"
                | "CreateProcessAsUserW"
                | "CreateProcessWithLogonW"
                | "CreateProcessWithTokenW"
                | "ShellExecuteA"
                | "ShellExecuteW"
                | "ShellExecuteExA"
                | "ShellExecuteExW"
        ) {
            self.0.get_or_insert(name);
        }
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        if path
            .segments
            .iter()
            .any(|segment| segment.ident.unraw() == "ChildCommand")
            && path
                .segments
                .last()
                .is_some_and(|last| is_constructor(&last.ident))
        {
            self.0
                .get_or_insert_with(|| "ChildCommand constructor".into());
        }
        visit::visit_path(self, path);
    }

    fn visit_token_stream(&mut self, stream: &'ast TokenStream) {
        // syn leaves macro bodies as token streams. Recurse into groups and keep literals opaque.
        self.check_tokens(stream.clone());
    }
}

fn raw_process_api(source: &str) -> Option<String> {
    let file = syn::parse_file(source).unwrap();
    let mut api = RawProcessApi::default();
    api.visit_file(&file);
    api.0
}

fn check_sources(dir: &Path, boundary: &Path) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            check_sources(&path, boundary);
        } else if path.extension().is_some_and(|ext| ext == "rs") && path != boundary {
            let api = raw_process_api(&std::fs::read_to_string(&path).unwrap());
            assert!(
                api.is_none(),
                "{} uses raw process API {:?}; use child_process",
                path.display(),
                api
            );
        }
    }
}

#[test]
fn desktop_sources_use_the_process_boundary() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    check_sources(&src, &src.join("child_process.rs"));
}

#[test]
fn rejects_direct_raw_process_apis() {
    for (source, api) in [
        ("use std::process::Command as Raw;", "Command"),
        (
            "fn launch() { unsafe { libc::execve(path, argv, env) }; }",
            "execve",
        ),
        (
            "fn launch() { ChildCommand::new(program); }",
            "ChildCommand constructor",
        ),
    ] {
        assert_eq!(raw_process_api(source).as_deref(), Some(api), "{source}");
    }
    for api in [
        "fork", "vfork", "system", "popen", "execl", "execle", "execlp", "execvpe", "fexecve",
        "_system", "_wsystem", "_popen", "_wpopen", "CreateProcessAsUserA",
        "CreateProcessAsUserW", "CreateProcessWithLogonW", "CreateProcessWithTokenW",
    ] {
        let source = format!("fn launch() {{ raw::{api}(); }}");
        assert_eq!(raw_process_api(&source).as_deref(), Some(api), "{source}");
    }
}

#[test]
fn rejects_raw_process_apis_inside_macros() {
    for (source, api) in [
        (
            r#"macro_rules! launch { () => {{ std::process::Command::new("program").spawn() }}; }"#,
            "Command",
        ),
        (
            "macro_rules! launch { () => {{ use std::process::Command as Raw; Raw::new(program) }}; }",
            "Command",
        ),
        (
            "fn launch() { attempt!({ unsafe { libc::r#posix_spawn(pid, path, actions, attr, argv, env) } }); }",
            "r#posix_spawn",
        ),
        (
            "fn launch() { attempt!(windows::Win32::System::Threading::CreateProcessW(args)); }",
            "CreateProcessW",
        ),
        (
            "macro_rules! launch { () => { crate::child_process::ChildCommand::default() }; }",
            "ChildCommand constructor",
        ),
    ] {
        assert_eq!(raw_process_api(source).as_deref(), Some(api), "{source}");
    }
}

#[test]
fn allows_boundary_calls_and_macro_text() {
    let source = r##"
        use crate::child_process::{command, ChildCommand};
        macro_rules! launch {
            ($program:expr) => {{
                let mut child: ChildCommand = command($program);
                child.spawn()
            }};
        }
        fn run() {
            launch!("program");
            eprintln!("std::process::Command::new calls posix_spawn");
            write!(out, r#"CreateProcessW and ChildCommand::new"#);
            inspect!(br#"libc::execve"#, /* ShellExecuteW() */ "-Command");
        }
    "##;
    assert_eq!(raw_process_api(source), None);
}
