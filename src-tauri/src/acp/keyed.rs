//! Install only the pinned packages, without the server's arguments or credentials.
//! The agent still starts the MCP in the project, using absolute paths for both Node and the entry point.

use super::{
    adapter::new_staging,
    isolation::{server_json, MissingInput},
    providers::EnvProbe,
};
use crate::design_systems::plugins::{npx_packages, Downloads, McpSpec, NamedServer, PluginStore};
use crate::dev_server::runner::manager_command;
use futures_util::{stream, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tempfile::TempDir;
use tokio::process::Command;

pub(super) struct Installed {
    pub folder: TempDir,
    downloads: Downloads,
}

impl Drop for Installed {
    fn drop(&mut self) {
        // A long-lived session can outlast the cleanup interval.
        self.downloads.renew();
    }
}

pub(super) async fn prepare(
    servers: &mut [NamedServer],
    project: &Path,
    store: &PluginStore,
    npx: Option<&Path>,
    given: &HashMap<String, String>,
    probe: impl Fn() -> EnvProbe,
) -> Vec<Installed> {
    let mut packages = Vec::new();
    let jobs = servers
        .iter_mut()
        .filter(|server| {
            !server.keys.is_empty()
                && matches!(&server.spec, McpSpec::Local { .. })
                && matches!(
                    server_json(server, npx, true, given),
                    Err(MissingInput::Install)
                )
        })
        .map(|server| install(&mut server.spec, project, store, probe()))
        .collect::<Vec<_>>();
    // An unfinished server still fails closed in server_json.
    let mut jobs = stream::iter(jobs).buffer_unordered(3);
    let collect = async {
        while let Some(folder) = jobs.next().await {
            packages.extend(folder);
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(30), collect).await;
    packages
}

async fn install(
    spec: &mut McpSpec,
    project: &Path,
    store: &PluginStore,
    probe: EnvProbe,
) -> Option<Installed> {
    let McpSpec::Local { command, args, .. } = spec else {
        return None;
    };
    let (packages, bin, skip) = npx_packages(args)?;
    let probe = probe.outside(project);
    let path = probe.path_variable()?;
    let node = probe.find_binary(&["node"])?;
    let npm = probe.find_binary(&["npm"])?;
    let temp = std::env::temp_dir().canonicalize().ok()?;
    if temp.starts_with(project) || store.sessions().canonicalize().ok()?.starts_with(project) {
        return None;
    }

    let staging = new_staging(&temp).ok()?;
    let root = staging.path();

    // A version manager is only a shim. Resolve the runtime away from project settings.
    let output = Command::new(node)
        .args(["-p", "process.execPath"])
        .current_dir(root)
        .env("PATH", &path)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    let node = PathBuf::from(std::str::from_utf8(&output.stdout).ok()?.trim());
    if !output.status.success() || !node.is_absolute() {
        return None;
    }
    let node = node.canonicalize().ok()?;
    if !node.is_file() || node.starts_with(project) {
        return None;
    }

    let run = async |root: &Path, cache: &Path, mode: &str| {
        manager_command(&npm)
            .args([
                "install",
                "--ignore-scripts",
                mode,
                "--no-audit",
                "--no-fund",
                "--prefix",
            ])
            .arg(root)
            .arg("--cache")
            .arg(cache)
            .args(&packages)
            .current_dir(root)
            .env("PATH", &path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status()
            .await
            .is_ok_and(|status| status.success())
    };
    // Only the old cache may have this download when upgrading offline. Never add new packages to it.
    let mut folder = staging;
    let mut hit = None;
    if let Some(old) = store.legacy_downloads(&packages) {
        if run(folder.path(), &old.path, "--offline").await {
            hit = Some(old);
        } else {
            folder = new_staging(&temp).ok()?;
        }
    }
    let downloads = match hit {
        Some(old) => old,
        None => {
            let cache = store.npm_downloads(&packages)?;
            if !run(folder.path(), &cache.path, "--prefer-offline").await {
                return None;
            }
            cache
        }
    };
    let installed = Installed { folder, downloads };
    let root = installed.folder.path();
    let entry = packages
        .iter()
        .find_map(|package| entry_point(root, package, bin))?;
    let (node, entry) = (node.to_str()?, entry.to_str()?);
    // Both paths pass through the same expansion as the author's original text.
    if node.contains("${") || entry.contains("${") {
        return None;
    }
    *command = node.to_owned();
    args.splice(..skip, [entry.to_owned()]);
    Some(installed)
}

/// npm selects the single distinct bin or the one named after the unscoped package.
fn entry_point(root: &Path, package: &str, requested: Option<&str>) -> Option<PathBuf> {
    let (name, version) = package.rsplit_once('@')?;
    let folder = root.join("node_modules").join(name);
    let manifest: Value =
        serde_json::from_slice(&fs::read(folder.join("package.json")).ok()?).ok()?;
    if manifest["name"] != name || manifest["version"] != version {
        return None;
    }
    let short = name.rsplit('/').next()?;
    let bin = &manifest["bin"];
    let target = match bin {
        Value::String(file) if requested.is_none_or(|it| it == short) => file,
        Value::Object(bins) => {
            let first = bins.values().next()?;
            if requested.is_none() && bins.values().all(|it| it == first) {
                first.as_str()?
            } else {
                bins.get(requested.unwrap_or(short))?.as_str()?
            }
        }
        _ => return None,
    };
    let entry = folder.join(target).canonicalize().ok()?;
    (entry.starts_with(&folder) && entry.is_file()).then_some(entry)
}
