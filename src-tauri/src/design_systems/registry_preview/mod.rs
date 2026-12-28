mod host;
#[cfg(test)]
mod loopback;
mod surface;
#[cfg(test)]
mod tests;

pub(crate) use host::PreparedPage;
#[cfg(test)]
use loopback::PreviewHost;
pub(crate) use surface::{NativeSurface, PreviewBounds};

mod prepare;
pub(super) use prepare::Snapshot;
use super::library_store;
use crate::{
    error::{AppError, AppResult},
    ManagedAppState,
};
use parking_lot::Mutex;
use prepare::{Context, PreviewOffer};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    future::Future,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::State;
use tokio::sync::watch;

fn changed() -> AppError {
    AppError::InvalidInput(
        "A prévia expirou ou o conteúdo mudou. Prepare a prévia novamente.".into(),
    )
}

#[derive(Default)]
pub(crate) struct RegistryPreviewManager {
    // Hold this lock until the new operation or cancellation is committed to current.
    latest: Mutex<u64>,
    current: Arc<Mutex<Option<Operation>>>,
}

struct Operation {
    scope: String,
    id: String,
    cancel: watch::Sender<()>,
    offer: Option<Consent>,
    session: Option<Session>,
}

struct Consent {
    item: String,
    revision: String,
    choices: Vec<String>,
    ticket: Ticket,
}

impl Consent {
    async fn build<T>(
        &self,
        revision: &str,
        package: impl Future<Output = AppResult<T>>,
    ) -> AppResult<T> {
        self.verify(revision)?;
        package.await
    }

    fn verify(&self, revision: &str) -> AppResult<()> {
        (self.revision == revision)
            .then_some(())
            .ok_or_else(changed)
    }
}

struct Session {
    context: Context,
    session_id: String,
    keys: BTreeSet<String>,
    surface: NativeSurface,
    sequence: u64,
    last_update: Instant,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegistrySession {
    session_id: String,
    revision: String,
}

#[derive(Clone)]
struct Ticket(watch::Receiver<()>);

impl Ticket {
    async fn run<T>(&self, task: impl Future<Output = AppResult<T>>) -> AppResult<T> {
        let mut cancel = self.0.clone();
        tokio::select! {
            biased;
            _ = cancel.changed() => Err(changed()),
            outcome = task => outcome,
        }
    }
}

fn operation_order(id: &str) -> AppResult<u64> {
    let (n, nonce) = id.split_once(':').ok_or_else(changed)?;
    uuid::Uuid::parse_str(nonce).map_err(|_| changed())?;
    n.parse::<u64>()
        .ok()
        .filter(|v| (1..(1 << 53)).contains(v))
        .ok_or_else(changed)
}

impl RegistryPreviewManager {
    fn begin(&self, scope: &str, id: &str) -> AppResult<Ticket> {
        if scope.is_empty() || id.is_empty() || id.len() > 80 {
            return Err(changed());
        }
        let order = operation_order(id)?;
        let mut latest = self.latest.lock();
        if order <= *latest {
            return Err(changed());
        }
        *latest = order;
        let mut current = self.current.lock();
        let (cancel, rx) = watch::channel(());
        *current = Some(Operation {
            scope: scope.into(),
            id: id.into(),
            cancel,
            offer: None,
            session: None,
        });
        Ok(Ticket(rx))
    }

    fn modify(&self, ticket: &Ticket, apply: impl FnOnce(&mut Operation)) -> AppResult<()> {
        let mut current = self.current.lock();
        let op = current
            .as_mut()
            .filter(|op| ticket.0.same_channel(&op.cancel.subscribe()))
            .ok_or_else(changed)?;
        apply(op);
        Ok(())
    }

    fn offer(
        &self,
        ticket: &Ticket,
        item: &str,
        revision: &str,
        choices: Vec<String>,
    ) -> AppResult<()> {
        self.modify(ticket, |op| {
            op.offer = Some(Consent {
                item: item.into(),
                revision: revision.into(),
                choices,
                ticket: ticket.clone(),
            })
        })
    }

    fn consent(&self, scope: &str, id: &str, revision: &str, key: &str) -> AppResult<Consent> {
        let mut current = self.current.lock();
        let op = current
            .as_mut()
            .filter(|o| o.scope == scope && o.id == id)
            .ok_or_else(changed)?;
        let consent = op.offer.take().ok_or_else(changed)?;
        consent.verify(revision)?;
        if !consent.choices.iter().any(|k| k == key) {
            return Err(changed());
        }
        Ok(consent)
    }

    // If the Studio document disappears without unmounting React, the native sibling still
    // belongs to the window. Revoke it when heartbeats cease or project inputs change.
    fn monitor(&self, ticket: Ticket, context: Context) {
        let current = Arc::downgrade(&self.current);
        tokio::spawn(async move {
            let _ = ticket
                .run(async {
                    loop {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        let check = context.clone();
                        let valid = tokio::task::spawn_blocking(move || check.unchanged())
                            .await
                            .unwrap_or(false);
                        let Some(current) = current.upgrade() else {
                            return Ok(());
                        };
                        let mut guard = current.lock();
                        let Some(op) = guard
                            .as_ref()
                            .filter(|op| ticket.0.same_channel(&op.cancel.subscribe()))
                        else {
                            return Ok(());
                        };
                        if !valid
                            || op
                                .session
                                .as_ref()
                                .is_none_or(|s| s.last_update.elapsed() > Duration::from_secs(10))
                        {
                            guard.take();
                            return Ok(());
                        }
                    }
                })
                .await;
        });
    }

    pub(crate) fn clear(&self) {
        self.current.lock().take();
    }

    fn stop(&self, scope: &str, id: &str) {
        let Ok(order) = operation_order(id) else {
            return;
        };
        let mut latest = self.latest.lock();
        *latest = (*latest).max(order);
        self.current
            .lock()
            .take_if(|o| o.scope == scope && o.id == id);
    }
}

#[tauri::command]
pub(crate) async fn prepare_registry_preview(
    state: State<'_, ManagedAppState>,
    scope: String,
    id: String,
    item: String,
) -> AppResult<PreviewOffer> {
    if !NativeSurface::supported() {
        return Err(host::unavailable());
    }
    let manager = &state.registry_preview;
    if operation_order(&id).is_err() || !library_store::qualified_item(&item) {
        return Err(changed());
    }
    let context = prepare::context(state.workspace.clone(), &scope, &item).await?;
    let ticket = {
        let workspace = state.workspace.lock();
        if !context.active(&workspace) {
            return Err(changed());
        }
        manager.begin(&scope, &id)?
    };
    let result = ticket
        .run(async {
            let plan = prepare::resolve(state.workspace.clone(), &scope, &item, context).await?;
            let offer = plan.offer(id.clone())?;
            plan.record(state.workspace.clone(), &scope, &item).await?;
            manager.offer(
                &ticket,
                &item,
                &offer.revision,
                offer.choices.iter().map(|c| c.key.clone()).collect(),
            )?;
            Ok(offer)
        })
        .await;
    if result.is_err() {
        manager.stop(&scope, &id);
    }
    result
}

#[tauri::command]
pub(crate) async fn start_registry_preview(
    state: State<'_, ManagedAppState>,
    window: tauri::WebviewWindow,
    scope: String,
    id: String,
    revision: String,
    export_key: String,
) -> AppResult<RegistrySession> {
    if !NativeSurface::supported() {
        return Err(host::unavailable());
    }
    let manager = &state.registry_preview;
    let consent = manager.consent(&scope, &id, &revision, &export_key)?;
    let result = consent
        .ticket
        .run(async {
            let context = prepare::context(state.workspace.clone(), &scope, &consent.item).await?;
            let plan =
                prepare::resolve(state.workspace.clone(), &scope, &consent.item, context).await?;
            let (page, keys) = consent
                .build(&plan.revision, plan.package(&export_key))
                .await?;
            plan.context
                .check(state.workspace.clone(), &scope, &consent.item)
                .await?;
            let surface = NativeSurface::start(&window, page).await?;
            let session_id = uuid::Uuid::new_v4().to_string();
            manager.modify(&consent.ticket, |op| {
                op.session = Some(Session {
                    context: plan.context.clone(),
                    surface,
                    keys,
                    sequence: 0,
                    session_id: session_id.clone(),
                    last_update: Instant::now(),
                })
            })?;
            manager.monitor(consent.ticket.clone(), plan.context);
            Ok(RegistrySession {
                session_id,
                revision,
            })
        })
        .await;
    if result.is_err() {
        manager.stop(&scope, &id);
    }
    result
}

fn valid_tree(node: &Value, keys: &BTreeSet<String>, depth: usize) -> bool {
    depth < 12
        && node.as_object().is_some_and(|obj| obj.len() == 3)
        && node["exportKey"]
            .as_str()
            .is_some_and(|key| keys.contains(key))
        && node["props"].as_object().is_some_and(|props| {
            props.iter().all(|(name, v)| {
                !matches!(
                    name.as_str(),
                    "__proto__"
                        | "constructor"
                        | "prototype"
                        | "dangerouslySetInnerHTML"
                        | "ref"
                        | "children"
                ) && (v.is_boolean() || v.is_number() || v.is_string())
            })
        })
        && node["children"].as_array().is_some_and(|children| {
            children
                .iter()
                .all(|child| child.is_string() || valid_tree(child, keys, depth + 1))
        })
}

#[tauri::command]
pub(crate) async fn update_registry_preview(
    state: State<'_, ManagedAppState>,
    scope: String,
    id: String,
    session_id: String,
    sequence: u64,
    bounds: PreviewBounds,
    mut tree: Value,
    generation: u32,
) -> AppResult<()> {
    // Serialise the sequence check and the native enqueue so a late resize can never re-show a hidden surface.
    let ws = state.workspace.lock();
    let mut current = state.registry_preview.current.lock();
    let session = current
        .as_mut()
        .filter(|op| op.scope == scope && op.id == id)
        .and_then(|op| op.session.as_mut())
        .filter(|s| s.session_id == session_id)
        .ok_or_else(changed)?;
    if sequence <= session.sequence {
        return Ok(());
    }
    session.sequence = sequence;
    session.last_update = Instant::now();
    if !session.context.active(&ws)
        || tree.to_string().len() > 65536
        || !(tree.is_null() && bounds.width == 0. && bounds.height == 0.
            || valid_tree(&tree, &session.keys, 0))
    {
        current.take();
        return Err(changed());
    }
    if tree.is_null() {
        tree = serde_json::json!({});
    } else {
        // Only the host supplies the reset key, after validating the entire example.
        tree["generation"] = generation.into();
    }
    if session.surface.update(bounds, &tree).is_err() {
        current.take();
        return Err(AppError::InvalidInput("Não foi possível renderizar o componente. Confira as propriedades e o contexto necessário.".into()));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn stop_registry_preview(
    state: State<'_, ManagedAppState>,
    scope: String,
    id: String,
) -> AppResult<()> {
    state.registry_preview.stop(&scope, &id);
    Ok(())
}
