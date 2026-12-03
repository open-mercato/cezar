use std::path::Path;
use syn::visit::{self, Visit};

#[derive(Default)]
struct RawProcessApi(Option<String>);

impl<'ast> Visit<'ast> for RawProcessApi {
    fn visit_ident(&mut self, ident: &'ast syn::Ident) {
        let name = ident.to_string();
        if matches!(
            name.trim_start_matches("r#"),
            "Command"
                | "posix_spawn"
                | "posix_spawnp"
                | "execv"
                | "execve"
                | "execvp"
                | "CreateProcessA"
                | "CreateProcessW"
                | "ShellExecuteA"
                | "ShellExecuteW"
                | "ShellExecuteExA"
                | "ShellExecuteExW"
        ) {
            self.0.get_or_insert(name);
        }
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        if let Some(first) = path
            .segments
            .iter()
            .find(|segment| segment.ident == "ChildCommand")
        {
            if path
                .segments
                .last()
                .is_some_and(|last| last.ident == "new" || last.ident == "default")
            {
                self.0
                    .get_or_insert_with(|| format!("{} constructor", first.ident));
            }
        }
        visit::visit_path(self, path);
    }
}

fn check_sources(dir: &Path, boundary: &Path) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            check_sources(&path, boundary);
        } else if path.extension().is_some_and(|ext| ext == "rs") && path != boundary {
            let file = syn::parse_file(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let mut api = RawProcessApi::default();
            api.visit_file(&file);
            assert!(
                api.0.is_none(),
                "{} uses raw process API {:?}; use child_process",
                path.display(),
                api.0
            );
        }
    }
}

#[test]
fn desktop_sources_use_the_process_boundary() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    check_sources(&src, &src.join("child_process.rs"));
}
