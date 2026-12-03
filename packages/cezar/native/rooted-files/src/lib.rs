use std::{
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt, OpenOptionsSyncExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, Metadata, OpenOptions},
};
use napi::bindgen_prelude::{AsyncTask, Buffer, Env, Error, Result, Task};
use napi_derive::napi;

const MAX_PREVIEW_BYTES: u32 = 512_000;

#[napi(object)]
pub struct Preview {
    pub size: i64,
    pub binary: bool,
    pub too_large: bool,
    pub bytes: Option<Buffer>,
}

pub struct PreviewData {
    size: u64,
    binary: bool,
    too_large: bool,
    bytes: Option<Vec<u8>>,
}

#[napi(object)]
pub struct PreviewIdentity {
    pub root: String,
    pub file: String,
}

pub struct PreviewTask {
    root: PathBuf,
    relative: PathBuf,
    limit: u32,
    include_binary: bool,
    identity: PreviewIdentity,
}

fn matches_identity(metadata: &Metadata, expected: &str) -> bool {
    let inode = metadata.ino();
    inode != 0 && expected == format!("{}:{inode}", metadata.dev())
}

fn read_preview(
    root: &Path,
    relative: &Path,
    limit: u32,
    include_binary: bool,
    identity: &PreviewIdentity,
) -> io::Result<PreviewData> {
    if limit > MAX_PREVIEW_BYTES
        || relative.as_os_str().is_empty()
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid preview request",
        ));
    }

    let dir = Dir::open_ambient_dir(root, ambient_authority())?;
    if !matches_identity(&dir.dir_metadata()?, &identity.root) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "worktree root changed",
        ));
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No).nonblock(true);
    let mut file = dir.open_with(relative, &options)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a regular file",
        ));
    }
    if !matches_identity(&metadata, &identity.file) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "preview file changed",
        ));
    }
    let limit = u64::from(limit);
    let mut bytes = Vec::new();
    file.by_ref()
        .take(metadata.len().min(8192))
        .read_to_end(&mut bytes)?;
    let binary = bytes.contains(&0);
    let too_large = metadata.len() > limit;
    if too_large || (binary && !include_binary) {
        return Ok(PreviewData {
            size: metadata.len(),
            binary,
            too_large,
            bytes: None,
        });
    }

    let remaining = limit + 1 - bytes.len() as u64;
    file.by_ref().take(remaining).read_to_end(&mut bytes)?;
    let observed = bytes.len() as u64;
    if observed > limit {
        let size = file.metadata().map(|value| value.len()).unwrap_or(observed);
        return Ok(PreviewData {
            size: size.max(observed),
            binary,
            too_large: true,
            bytes: None,
        });
    }
    Ok(PreviewData {
        size: observed,
        binary,
        too_large: false,
        bytes: Some(bytes),
    })
}

#[napi]
impl Task for PreviewTask {
    type Output = PreviewData;
    type JsValue = Preview;

    fn compute(&mut self) -> Result<PreviewData> {
        read_preview(
            &self.root,
            &self.relative,
            self.limit,
            self.include_binary,
            &self.identity,
        )
        .map_err(|error| Error::from_reason(error.kind().to_string()))
    }

    fn resolve(&mut self, _: Env, output: PreviewData) -> Result<Preview> {
        Ok(Preview {
            size: i64::try_from(output.size).unwrap_or(i64::MAX),
            binary: output.binary,
            too_large: output.too_large,
            bytes: output.bytes.map(Buffer::from),
        })
    }
}

#[napi]
pub fn read_validated_preview(
    root: String,
    relative: String,
    limit: u32,
    include_binary: bool,
    identity: PreviewIdentity,
) -> AsyncTask<PreviewTask> {
    AsyncTask::new(PreviewTask {
        root: root.into(),
        relative: relative.into(),
        limit,
        include_binary,
        identity,
    })
}
