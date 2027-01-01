//! Dynamic theming engine for shadcn/ui:
//! - Safe offline parser for `tweakcn` / shadcn CSS (`:root`, `.dark`, `@theme inline`) with OKLCH/HSL/RGB/HEX
//! - Offline presets & URL/flag parser for `shadcn/ui Create` (8 styles, 5 base colors, 10 accents)
//! - WCAG contrast preview warnings & Radix vs Base UI mismatch guardrail
//! - Undoable Canvas variable update + explicit 1:1 Code sync (`theme.css`, `index.html`, `components.json`)

use crate::acp::files::scoped_entry;
use crate::editor::library::execute_in_workspace;
use crate::editor::ops::{EditorOp, VariableUpdate};
use crate::editor::TransactionRequest;
use crate::error::{AppError, AppResult};
use crate::figma::parser::{DocumentRole, VariableCollection, VariableMode};
use crate::figma::shadcn_kit::{
    shadcn_style_values, SHADCN_STYLES,
};
#[cfg(test)]
use crate::figma::shadcn_kit::{
    SHADCN_THEME_COLLECTION_ID,
    SHADCN_THEME_DARK_MODE_ID, SHADCN_THEME_LIGHT_MODE_ID,
};
use crate::design_systems::{profiles_file, DesignSystemProfile};
use crate::figma::tokens::DesignToken;
use crate::workspace::web_app::color::{Color, WHITE};
use crate::workspace::web_app::scheme::SHADCN_SEMANTIC_DEFAULTS;
use crate::workspace::{on_disk, save_document, OnDisk, WorkspaceState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

pub(crate) mod base_library;
mod current;
mod import;
use import::{parse_preset_text, parse_tweakcn_css};
pub use import::{parse_theme_import, ThemeImportKind, ThemeImportResult};
mod plan;
mod presets;
pub(super) mod project_css;
pub(crate) mod saved;
mod studio;
mod sync;
pub(crate) use sync::{
    has_unsaved_theme, profiles_saved, reconcile_theme_history, PendingThemeReferences, ThemeStep,
};
use plan::{prepare_theme, ThemePlan};

pub use current::{theme_context, theme_dialog_context, ThemeContext, ThemeDialogContext};
pub use studio::{RadiusSource, ThemeMetrics};

/// Where the theme is edited. `Library` is the choice of a developer, who may never open the
/// Canvas: the theme only starts from a Design System library, never from a frame.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeScope {
    #[default]
    Frame,
    Library,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShadcnThemeInput {
    #[serde(default)]
    pub scope: ThemeScope,
    pub saved: Option<saved::SavedValues>,
    pub doc_id: Option<String>,
    pub frame_id: Option<String>,
    pub source_revision: Option<String>,
    #[serde(default)]
    pub edits: Vec<String>,
    pub metric_overrides: Option<BTreeMap<String, f64>>,
    pub site_mode: Option<String>,
    pub css: Option<String>,
    pub font: Option<String>,
    pub shadow: Option<u8>,
    pub preset_text: Option<String>,
    pub style: Option<String>,
    pub base_color: Option<String>,
    pub accent_theme: Option<String>,
    pub radius: Option<String>,
    pub radius_source: Option<RadiusSource>,
    pub icon_library: Option<String>,
    pub base: Option<String>,
    pub active_color_mode: Option<String>,
    #[serde(default)]
    pub sync_to_code: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShadcnThemePreview {
    pub shadow: Option<u8>,
    pub metrics: ThemeMetrics,
    pub style: String,
    pub icon_library: Option<String>,
    pub base: Option<String>,
    pub radius: Option<String>,
    pub light_tokens: BTreeMap<String, String>,
    pub dark_tokens: BTreeMap<String, String>,
    pub style_tokens: BTreeMap<String, String>,
    pub light_css: BTreeMap<String, String>,
    pub dark_css: BTreeMap<String, String>,
    pub changes: Vec<studio::ThemeChange>,
    pub affected_frames: Vec<plan::AffectedFrame>,
    pub profile_changes: Vec<studio::ThemeChange>,
    pub css_declarations: String,
    pub code_review: Option<sync::CodeReview>,
    pub review_id: String,
    pub requires_review: bool,
    pub warnings: Vec<String>,
    pub contrast_pairs: Vec<studio::ContrastPair>,
    pub contrast_warnings: Vec<String>,
    pub base_mismatch_warning: Option<String>,
    pub ignored_tokens: Vec<String>,
}

struct ResolvedTheme {
    context: Option<ThemeContext>,
    /// The kind of file that receives the theme, when there is one.
    target: Option<DocumentRole>,
    /// The values of the proposed style before the edits.
    original: current::StyleValues,
    preview: ShadcnThemePreview,
    style_updates: BTreeMap<String, String>,
    density_updates: BTreeMap<&'static str, f64>,
    change_style: bool,
    change_radius: bool,
    /// Exact CSS strings to write in `:root` (may be oklch/hsl/hex as provided).
    light_css: BTreeMap<String, String>,
    /// Exact CSS strings to write in `.dark`.
    dark_css: BTreeMap<String, String>,
    code_style: Option<String>,
}

fn known_semantic_vars() -> Vec<&'static str> {
    SHADCN_SEMANTIC_DEFAULTS.iter().map(|(k, _, _)| *k).collect()
}

fn canonical_style(raw: Option<&str>) -> AppResult<String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("Vega".into());
    };
    let clean = s
        .strip_prefix("radix-")
        .or_else(|| s.strip_prefix("base-"))
        .unwrap_or(s);
    SHADCN_STYLES
        .iter()
        .find(|cand| cand.eq_ignore_ascii_case(clean))
        .map(|s| (*s).to_string())
        .ok_or_else(|| {
            AppError::InvalidInput(format!(
                "Estilo shadcn desconhecido: '{s}'. Use um dos 8 estilos oficiais (Vega, Nova, Maia, Lyra, Mira, Luma, Sera, Rhea)."
            ))
        })
}

fn canonical_icon_library(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let lower = s.to_lowercase();
    if matches!(
        lower.as_str(),
        "lucide" | "tabler" | "hugeicons" | "phosphor" | "remixicon"
    ) {
        Ok(Some(lower))
    } else {
        Err(AppError::InvalidInput(format!(
            "Biblioteca de ícones não suportada: '{s}'."
        )))
    }
}

fn canonical_base(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match s.to_lowercase().as_str() {
        "radix" | "radix-ui" => Ok(Some("radix".into())),
        "base" | "base-ui" => Ok(Some("base".into())),
        _ => Err(AppError::InvalidInput(format!(
            "Base de primitivos não suportada: '{s}'. Use 'radix' ou 'base'."
        ))),
    }
}

fn parse_radius_px(raw: &str) -> Option<(String, f64)> {
    let trimmed = raw.trim();
    if trimmed == "0" || trimmed == "0px" || trimmed == "0rem" {
        return Some(("0rem".into(), 0.0));
    }
    if let Some(rem) = trimmed.strip_suffix("rem") {
        let val: f64 = rem.trim().parse().ok()?;
        if val.is_finite() && (0.0..=4.0).contains(&val) {
            return Some((trimmed.to_string(), (val * 16.0 * 100.0).round() / 100.0));
        }
    }
    if let Some(px) = trimmed.strip_suffix("px") {
        let val: f64 = px.trim().parse().ok()?;
        if val.is_finite() && (0.0..=64.0).contains(&val) {
            return Some((trimmed.to_string(), val));
        }
    }
    None
}

fn base_color_overrides(base: &str) -> Vec<(&'static str, &'static str, &'static str)> {
    match base.to_lowercase().as_str() {
        "slate" => vec![
            ("--background", "#ffffff", "#020617"),
            ("--foreground", "#020617", "#f8fafc"),
            ("--card", "#ffffff", "#0f172a"),
            ("--card-foreground", "#020617", "#f8fafc"),
            ("--popover", "#ffffff", "#0f172a"),
            ("--popover-foreground", "#020617", "#f8fafc"),
            ("--primary", "#0f172a", "#f8fafc"),
            ("--primary-foreground", "#f8fafc", "#0f172a"),
            ("--secondary", "#f1f5f9", "#1e293b"),
            ("--secondary-foreground", "#0f172a", "#f8fafc"),
            ("--muted", "#f1f5f9", "#1e293b"),
            ("--muted-foreground", "#475569", "#94a3b8"),
            ("--accent", "#f1f5f9", "#1e293b"),
            ("--accent-foreground", "#0f172a", "#f8fafc"),
            ("--border", "#e2e8f0", "#1e293b"),
            ("--input", "#64748b", "#64748b"),
            ("--ring", "#475569", "#cbd5e1"),
            ("--sidebar", "#f8fafc", "#0f172a"),
            ("--sidebar-foreground", "#020617", "#f8fafc"),
            ("--sidebar-accent", "#e2e8f0", "#1e293b"),
            ("--sidebar-accent-foreground", "#0f172a", "#f8fafc"),
            ("--sidebar-border", "#e2e8f0", "#1e293b"),
        ],
        "stone" => vec![
            ("--background", "#ffffff", "#0c0a09"),
            ("--foreground", "#0c0a09", "#fafaf9"),
            ("--card", "#ffffff", "#1c1917"),
            ("--card-foreground", "#0c0a09", "#fafaf9"),
            ("--popover", "#ffffff", "#1c1917"),
            ("--popover-foreground", "#0c0a09", "#fafaf9"),
            ("--primary", "#1c1917", "#fafaf9"),
            ("--primary-foreground", "#fafaf9", "#1c1917"),
            ("--secondary", "#f5f5f4", "#292524"),
            ("--secondary-foreground", "#1c1917", "#fafaf9"),
            ("--muted", "#f5f5f4", "#292524"),
            ("--muted-foreground", "#57534e", "#a8a29e"),
            ("--accent", "#f5f5f4", "#292524"),
            ("--accent-foreground", "#1c1917", "#fafaf9"),
            ("--border", "#e7e5e4", "#292524"),
            ("--input", "#78716c", "#78716c"),
            ("--ring", "#57534e", "#d6d3d1"),
            ("--sidebar", "#fafaf9", "#1c1917"),
            ("--sidebar-foreground", "#0c0a09", "#fafaf9"),
            ("--sidebar-accent", "#e7e5e4", "#292524"),
            ("--sidebar-accent-foreground", "#1c1917", "#fafaf9"),
            ("--sidebar-border", "#e7e5e4", "#292524"),
        ],
        "gray" => vec![
            ("--background", "#ffffff", "#030712"),
            ("--foreground", "#030712", "#f9fafb"),
            ("--card", "#ffffff", "#111827"),
            ("--card-foreground", "#030712", "#f9fafb"),
            ("--popover", "#ffffff", "#111827"),
            ("--popover-foreground", "#030712", "#f9fafb"),
            ("--primary", "#111827", "#f9fafb"),
            ("--primary-foreground", "#f9fafb", "#111827"),
            ("--secondary", "#f3f4f6", "#1f2937"),
            ("--secondary-foreground", "#111827", "#f9fafb"),
            ("--muted", "#f3f4f6", "#1f2937"),
            ("--muted-foreground", "#4b5563", "#9ca3af"),
            ("--accent", "#f3f4f6", "#1f2937"),
            ("--accent-foreground", "#111827", "#f9fafb"),
            ("--border", "#e5e7eb", "#1f2937"),
            ("--input", "#6b7280", "#6b7280"),
            ("--ring", "#4b5563", "#d1d5db"),
            ("--sidebar", "#f9fafb", "#111827"),
            ("--sidebar-foreground", "#030712", "#f9fafb"),
            ("--sidebar-accent", "#e5e7eb", "#1f2937"),
            ("--sidebar-accent-foreground", "#111827", "#f9fafb"),
            ("--sidebar-border", "#e5e7eb", "#1f2937"),
        ],
        "neutral" => vec![
            ("--background", "#ffffff", "#0a0a0a"),
            ("--foreground", "#0a0a0a", "#fafafa"),
            ("--card", "#ffffff", "#171717"),
            ("--card-foreground", "#0a0a0a", "#fafafa"),
            ("--popover", "#ffffff", "#171717"),
            ("--popover-foreground", "#0a0a0a", "#fafafa"),
            ("--primary", "#171717", "#fafafa"),
            ("--primary-foreground", "#fafafa", "#171717"),
            ("--secondary", "#f5f5f5", "#262626"),
            ("--secondary-foreground", "#171717", "#fafafa"),
            ("--muted", "#f5f5f5", "#262626"),
            ("--muted-foreground", "#525252", "#a3a3a3"),
            ("--accent", "#f5f5f5", "#262626"),
            ("--accent-foreground", "#171717", "#fafafa"),
            ("--border", "#e5e5e5", "#262626"),
            ("--input", "#737373", "#737373"),
            ("--ring", "#525252", "#d4d4d4"),
            ("--sidebar", "#fafafa", "#171717"),
            ("--sidebar-foreground", "#0a0a0a", "#fafafa"),
            ("--sidebar-accent", "#e5e5e5", "#262626"),
            ("--sidebar-accent-foreground", "#171717", "#fafafa"),
            ("--sidebar-border", "#e5e5e5", "#262626"),
        ],
        _ => vec![], // zinc is SHADCN_SEMANTIC_DEFAULTS
    }
}

fn accent_theme_overrides(accent: &str) -> Vec<(&'static str, &'static str, &'static str)> {
    let pair = match accent.to_lowercase().as_str() {
        "blue" => Some(("#2563eb", "#ffffff", "#3b82f6", "#09090b")),
        "emerald" => Some(("#059669", "#ffffff", "#10b981", "#09090b")),
        "violet" => Some(("#7c3aed", "#ffffff", "#8b5cf6", "#fafafa")),
        "rose" => Some(("#e11d48", "#ffffff", "#f43f5e", "#fafafa")),
        "orange" => Some(("#ea580c", "#ffffff", "#f97316", "#09090b")),
        "amber" => Some(("#d97706", "#ffffff", "#f59e0b", "#09090b")),
        "green" => Some(("#16a34a", "#ffffff", "#22c55e", "#09090b")),
        "red" => Some(("#dc2626", "#ffffff", "#ef4444", "#fafafa")),
        "yellow" => Some(("#ca8a04", "#09090b", "#eab308", "#09090b")),
        _ => None,
    };
    match pair {
        Some((lp, lfg, dp, dfg)) => vec![
            ("--primary", lp, dp),
            ("--primary-foreground", lfg, dfg),
            ("--ring", lp, dp),
            ("--sidebar-primary", lp, dp),
            ("--sidebar-primary-foreground", lfg, dfg),
            ("--sidebar-ring", lp, dp),
        ],
        None => vec![],
    }
}

fn local_component_base(repo: &Path) -> Option<&'static str> {
    // A registry can add the other package without replacing the project's Button.
    let read = |path| crate::dev_server::read_limited(&scoped_entry(repo, path).ok()?).ok();
    if let Some(button) = read("src/components/ui/button.tsx") {
        if button.contains("@base-ui/react") {
            return Some("base");
        }
        if button.contains("radix-ui") || button.contains("asChild") {
            return Some("radix");
        }
    }
    let pkg = read("package.json")?;
    let radix = pkg.contains(r#""radix-ui""#) || pkg.contains(r#""@radix-ui/"#);
    let base = pkg.contains(r#""@base-ui/react""#);
    match (radix, base) {
        (true, false) => Some("radix"),
        (false, true) => Some("base"),
        _ => None,
    }
}

fn resolve_theme(ws: &WorkspaceState, input: &ShadcnThemeInput) -> AppResult<ResolvedTheme> {
    let context = input.source_revision.as_ref().map(|_| {
        current::context_in(ws, input.doc_id.as_deref(), input.frame_id.as_deref(), input.scope)
    }).transpose()?;
    resolve_with_context(ws, input, context)
}

fn resolve_with_context(
    ws: &WorkspaceState,
    input: &ShadcnThemeInput,
    context: Option<ThemeContext>,
) -> AppResult<ResolvedTheme> {
    let edited = context.as_ref().map(|ctx| current::edited_input(input, ctx)).transpose()?;
    let input = edited.as_ref().unwrap_or(input);
    let from_preset = input
        .preset_text
        .as_deref()
        .map(parse_preset_text)
        .unwrap_or_default();

    let style_request = input.style.as_deref().or(from_preset.style.as_deref());
    let style = match (&context, style_request) {
        (Some(ctx), None) => ctx.style.clone(),
        _ => canonical_style(style_request)?,
    };
    let icon_library = canonical_icon_library(
        input
            .icon_library
            .as_deref()
            .or(from_preset.icon_library.as_deref()),
    )?;
    let requested_base = canonical_base(input.base.as_deref().or(from_preset.base.as_deref()))?;
    let base_color = input.base_color.as_deref().or(from_preset.base_color.as_deref());
    let accent = input.accent_theme.as_deref().or(from_preset.accent_theme.as_deref());
    let replace = input.edits.iter().any(|edit| edit == "replace");
    if let Some(saved) = &input.saved {
        saved.validate()?;
    }
    let (mut light_css, mut dark_css) = if let Some(saved) = &input.saved {
        (saved.light_tokens.clone(), saved.dark_tokens.clone())
    } else if let Some(ctx) = context.as_ref().filter(|_| !replace) {
        (ctx.light_tokens.clone(), ctx.dark_tokens.clone())
    } else {
        let mut light = BTreeMap::new();
        let mut dark = BTreeMap::new();
        for (key, l, d) in SHADCN_SEMANTIC_DEFAULTS {
            light.insert((*key).into(), (*l).into());
            dark.insert((*key).into(), (*d).into());
        }
        (light, dark)
    };
    let mut base_values = base_color.map(base_color_overrides).unwrap_or_default();
    let mut accent_values = accent.map(accent_theme_overrides).unwrap_or_default();
    if context.is_some() {
        // Zinc and Default had no overrides when the initial palette was always Zinc.
        let accent_key = |key: &str| matches!(key,
            "--primary" | "--primary-foreground" | "--ring" |
            "--sidebar-primary" | "--sidebar-primary-foreground" | "--sidebar-ring");
        if base_color.is_some_and(|name| name.eq_ignore_ascii_case("zinc")) {
            base_values.extend(SHADCN_SEMANTIC_DEFAULTS.iter().copied().filter(|(key, _, _)| {
                !key.starts_with("--chart-") && !key.starts_with("--destructive")
            }));
        }
        if accent.is_none() {
            base_values.retain(|(key, _, _)| !accent_key(key));
        } else if accent.is_some_and(|name| name.eq_ignore_ascii_case("default")) {
            accent_values.extend(SHADCN_SEMANTIC_DEFAULTS.iter().copied().filter(|(key, _, _)| {
                accent_key(key) && !base_values.iter().any(|(k, _, _)| k == key)
            }));
        }
    }
    for (key, light, dark) in base_values.into_iter().chain(accent_values) {
        light_css.insert(key.into(), light.into());
        dark_css.insert(key.into(), dark.into());
    }
    let as_hex = |values: &BTreeMap<String, String>| -> BTreeMap<String, String> {
        values.iter().map(|(key, value)| (key.clone(), value.to_uppercase())).collect()
    };
    let mut light_hex = as_hex(&light_css);
    let mut dark_hex = as_hex(&dark_css);

    let doc = match &context {
        Some(ctx) => ws.documents.iter().find(|d| Some(&d.id) == ctx.target_doc_id.as_ref()),
        None => studio::target(ws, input.scope).map(|i| &ws.documents[i]),
    };
    let styles = doc.and_then(|d| d.variable_collections.iter().find(|c| match &context {
        Some(ctx) => Some(&c.id) == ctx.style_collection_id.as_ref(),
        None => c.name.eq_ignore_ascii_case("Style"),
    }));
    let modes = context.as_ref().map(|ctx| ctx.modes.clone()).unwrap_or_default();
    let kept = |name: &str| {
        let ctx = context.as_ref()?;
        current::profile_style(ws.active_ds(), doc, &style, &ctx.style)(name)
    };
    let original = current::style_values(doc, styles, modes, &style, kept);
    let mut metrics = original.metrics.clone();
    let saved_metrics = input.saved.as_ref().filter(|s| s.style == style).map(|s| &s.metrics);
    let mut density = BTreeMap::new();
    if let Some(m) = saved_metrics {
        for (key, px) in [
            ("spacingControlX", m.spacing_control_x), ("spacingControlY", m.spacing_control_y),
            ("spacingCard", m.spacing_card), ("spacingGap", m.spacing_gap),
            ("sizeControlSm", m.size_control_sm), ("sizeControlMd", m.size_control_md),
            ("sizeControlLg", m.size_control_lg),
        ] {
            density.insert(key.to_owned(), px);
        }
    }
    density.extend(input.metric_overrides.clone().unwrap_or_default());
    let density_updates = metrics.apply_density(Some(&density))?;
    let mut radius = None;
    let mut ignored_tokens = Vec::new();
    if let Some(css) = input.css.as_deref().filter(|s| !s.trim().is_empty()) {
        let parsed = parse_tweakcn_css(css)?;
        for (k, (raw_val, hex)) in parsed.light_colors {
            light_hex.insert(k.clone(), hex);
            light_css.insert(k, raw_val);
        }
        for (k, (raw_val, hex)) in parsed.dark_colors {
            dark_hex.insert(k.clone(), hex);
            dark_css.insert(k, raw_val);
        }
        radius = parsed.radius;
        ignored_tokens = parsed.ignored;
    }

    let locked = style.eq_ignore_ascii_case("Lyra");
    if locked || input.radius_source == Some(RadiusSource::Style) {
        let defaults = ThemeMetrics::resolve(&style, |_| None);
        metrics.radius_control = defaults.radius_control;
        metrics.radius_card = defaults.radius_card;
        metrics.radius_badge = defaults.radius_badge;
        radius = None;
    } else {
        if let Some(m) = saved_metrics {
            metrics.radius_control = m.radius_control;
            metrics.radius_card = m.radius_card;
            metrics.radius_badge = m.radius_badge;
        }
        if let Some(raw) = input.radius.as_deref()
            .or_else(|| if radius.is_none() { from_preset.radius.as_deref() } else { None })
            .filter(|r| !r.trim().is_empty())
        {
            radius = Some(parse_radius_px(raw).ok_or_else(|| AppError::InvalidInput(format!(
                "Raio inválido: `{raw}`. Use valores como `0`, `0.5rem`, `0.625rem` ou `8px`."
            )))?);
        }
        if let Some((_, px)) = radius {
            metrics.set_radius(px);
        }
    }
    let radius_str = radius.clone().map(|(raw, _)| raw)
        .unwrap_or_else(|| format!("{}rem", metrics.radius_control / 16.));

    let local_base = context.as_ref().map(|ctx| ctx.base.as_str())
        .or_else(|| ws.target_repo_path.as_deref().and_then(local_component_base));
    let effective_base = local_base.or(requested_base.as_deref()).unwrap_or_else(|| {
        if ws.active_ds().primitives == "base-ui" { "base" } else { "radix" }
    });
    let base_mismatch_warning = match (local_base, requested_base.as_deref()) {
        (Some("radix"), Some("base")) => Some(
            "Este projeto usa Radix UI (`asChild`). O tema manterá a base `radix` em `components.json` para preservar os componentes locais.".into(),
        ),
        (Some("base"), Some("radix")) => Some(
            "Este projeto usa Base UI (`render`). O tema manterá a base `base` em `components.json` para preservar os componentes locais.".into(),
        ),
        _ => None,
    };
    let code_style = (style_request.is_some() || context.as_ref().is_some_and(|ctx| ctx.style_pending))
        .then(|| format!("{effective_base}-{}", style.to_lowercase()));

    let reset_font = context.is_some() && input.edits.iter().any(|field| field == "font");
    let font = input.font.clone().or_else(|| {
        reset_font.then(|| ThemeMetrics::resolve(&style, |_| None).font_sans)
    });
    if let Some(font) = &font {
        metrics.font_sans = font.clone();
    }
    // An inherited font or shadow may be an alias. Only explicit edits can replace it.
    let style_updates = studio::style_tokens(&ShadcnThemeInput {
        font,
        shadow: input.shadow,
        ..Default::default()
    })?;
    let mut style_tokens = studio::style_tokens(&ShadcnThemeInput {
        font: Some(original.metrics.font_sans.clone()).filter(|font| studio::supported_font(font)),
        shadow: original.shadow,
        ..Default::default()
    })?;
    style_tokens.extend(style_updates.clone());
    let change_style = context.is_none() || style_request.is_some();
    let change_radius = saved_metrics.is_some() || radius.is_some() || input.radius_source == Some(RadiusSource::Style)
        || (change_style && locked);
    let preview = ShadcnThemePreview {
            shadow: input.shadow.or(original.shadow),
            css_declarations: String::new(),
            code_review: None,
            review_id: String::new(),
            requires_review: false,
            affected_frames: vec![],
            profile_changes: vec![],
            warnings: vec![],
            style_tokens,
            light_css: light_css.clone(),
            dark_css: dark_css.clone(),
            changes: Vec::new(),
            style,
            icon_library,
            base: requested_base,
            radius: Some(radius_str),
            metrics,
            light_tokens: light_hex,
            dark_tokens: dark_hex,
            contrast_pairs: vec![],
            contrast_warnings: vec![],
            base_mismatch_warning,
            ignored_tokens,
    };
    Ok(ResolvedTheme {
        change_style,
        change_radius,
        target: doc.map(|d| d.role.clone()),
        context,
        original,
        preview,
        style_updates,
        density_updates,
        light_css,
        dark_css,
        code_style,
    })
}

pub fn preview_theme(
    ws: &WorkspaceState,
    input: &ShadcnThemeInput,
) -> AppResult<ShadcnThemePreview> {
    Ok(prepare_theme(ws, input)?.resolved.preview)
}

fn format_exact_theme_css(resolved: &ResolvedTheme, brand_color: &str) -> String {
    let brand_color = if brand_color.starts_with('#') && Color::parse(brand_color).is_some() {
        brand_color
    } else {
        "#6366F1"
    };
    let brand_fg = Color::parse(brand_color)
        .map(|c| if c.over(WHITE).is_light() { "#000000" } else { "#FFFFFF" })
        .unwrap_or("#FFFFFF");
    let mut out = String::new();
    out.push_str(":root {\n");
    out.push_str(&format!("  --brand: {brand_color};\n"));
    out.push_str(&format!("  --brand-foreground: {brand_fg};\n"));
    if let Some(r) = &resolved.preview.radius {
        out.push_str(&format!("  --radius: {r};\n"));
    }
    for (k, v) in &resolved.preview.style_tokens {
        out.push_str(&format!("  {k}: {v};\n"));
    }
    for (k, v) in &resolved.light_css {
        out.push_str(&format!("  {k}: {v};\n"));
    }
    out.push_str("}\n\n.dark {\n");
    for (k, v) in &resolved.dark_css {
        out.push_str(&format!("  {k}: {v};\n"));
    }
    out.push_str("}\n");
    out
}

#[cfg(test)]
pub fn apply_theme_to_workspace(
    ws: &mut WorkspaceState,
    input: &ShadcnThemeInput,
    allow_disk_sync: bool,
) -> AppResult<(ShadcnThemePreview, Vec<String>)> {
    apply_theme_to_workspace_as(ws, input, allow_disk_sync, None, "user")
}

pub fn apply_theme_to_workspace_as(
    ws: &mut WorkspaceState,
    input: &ShadcnThemeInput,
    allow_disk_sync: bool,
    custom_label: Option<String>,
    source: &str,
) -> AppResult<(ShadcnThemePreview, Vec<String>)> {
    let mut input = input.clone();
    input.sync_to_code &= allow_disk_sync;
    let plan = plan::prepare_theme_as(ws, &input, custom_label, source)?;
    publish_theme(ws, plan)
}

pub fn apply_reviewed_theme(
    ws: &mut WorkspaceState,
    input: &ShadcnThemeInput,
    review_id: &str,
) -> AppResult<(ShadcnThemePreview, Vec<String>)> {
    let plan = reviewed_plan(ws, input, review_id)?;
    publish_theme(ws, plan)
}

fn reviewed_plan(
    ws: &WorkspaceState,
    input: &ShadcnThemeInput,
    review_id: &str,
) -> AppResult<ThemePlan> {
    let plan = prepare_theme(ws, input)?;
    if input.source_revision.is_none() || plan.resolved.preview.review_id != review_id {
        return Err(AppError::InvalidInput("O tema mudou. Atualize a revisão antes de aplicar.".into()));
    }
    Ok(plan)
}

/// The `.fig` files that a theme changed, by name.
#[derive(Debug, Default)]
pub struct ThemeFiles {
    pub saved: Vec<String>,
    /// Left for the person to review and save in Designer.
    pub pending: Vec<PendingFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PendingFile {
    pub name: String,
    pub reason: PendingReason,
}

/// Why a theme did not save a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PendingReason {
    /// The person has to choose between the two versions, even with unsaved changes.
    ChangedOnDisk,
    Unsaved,
    /// Never saved, saved out of the project, behind a link or deleted.
    NoFile,
    NotWritten,
}

/// Apply the theme and save the files that only have its changes. Someone who never opens the
/// Canvas has no other moment to save them. The theme is already applied when a file cannot be
/// saved, so that is not an error: the file stays pending.
pub fn apply_and_save_theme(
    ws: &mut WorkspaceState,
    input: &ShadcnThemeInput,
    review_id: &str,
) -> AppResult<(ShadcnThemePreview, Vec<String>, ThemeFiles)> {
    let plan = reviewed_plan(ws, input, review_id)?;
    // Afterwards every changed document has pending changes.
    let changed = savable_files(ws, &plan);
    let (preview, synced) = publish_theme(ws, plan)?;
    let files = save_files(ws, changed);
    Ok((preview, synced, files))
}

/// The documents that the theme changes, with the files that can be saved.
fn savable_files(ws: &WorkspaceState, plan: &ThemePlan) -> Vec<(usize, Result<PathBuf, PendingReason>)> {
    let changed = plan.changed_documents(ws).into_iter();
    changed.map(|index| (index, savable_file(ws, index))).collect()
}

fn save_files(
    ws: &mut WorkspaceState,
    changed: Vec<(usize, Result<PathBuf, PendingReason>)>,
) -> ThemeFiles {
    let mut files = ThemeFiles::default();
    for (index, file) in changed {
        let saved = file.and_then(|path| save_unchanged(ws, index, &path));
        let name = ws.documents[index].name.clone();
        match saved {
            Ok(()) => files.saved.push(name),
            Err(reason) => files.pending.push(PendingFile { name, reason }),
        }
    }
    files
}

/// The code is written between the first check and this one. Meanwhile another program can change
/// the file, or put a link in its place.
fn save_unchanged(ws: &mut WorkspaceState, index: usize, path: &Path) -> Result<(), PendingReason> {
    unchanged_file(ws, index)?;
    // Without a picture, the save brings back the one of when the file was opened.
    let thumbnail = ws.documents[index].thumbnail_data_uri.clone();
    let png = thumbnail.as_deref().and_then(|uri| uri.strip_prefix("data:image/png;base64,"));
    save_document(ws, index, path, png).map(drop).map_err(|_| PendingReason::NotWritten)
}

/// The file of a document that can be saved without anyone asking for it: inside the project, with
/// the content that this session read or wrote and without changes of the person.
fn savable_file(ws: &WorkspaceState, index: usize) -> Result<PathBuf, PendingReason> {
    let path = unchanged_file(ws, index)?;
    let history = ws.history.by_doc.get(&ws.documents[index].id);
    if history.is_some_and(|history| history.dirty) {
        return Err(PendingReason::Unsaved);
    }
    Ok(path)
}

fn unchanged_file(ws: &WorkspaceState, index: usize) -> Result<PathBuf, PendingReason> {
    let path = ws.documents[index].file_path.as_deref().ok_or(PendingReason::NoFile)?;
    let root = ws.target_repo_path.as_deref().ok_or(PendingReason::NoFile)?;
    scoped_entry(root, path).map_err(|_| PendingReason::NoFile)?;
    match on_disk(ws, index, Path::new(path)) {
        OnDisk::Unchanged => Ok(path.into()),
        OnDisk::Changed => Err(PendingReason::ChangedOnDisk),
        OnDisk::Missing => Err(PendingReason::NoFile),
    }
}

fn publish_theme(
    ws: &mut WorkspaceState,
    plan: ThemePlan,
) -> AppResult<(ShadcnThemePreview, Vec<String>)> {
    let resolved = plan.resolved;
    let synced_files = match plan.code_sync {
        Some(sync) => {
            let root = ws.target_repo_path.clone().unwrap_or_default();
            // It keeps in the file what came from outside, which this workspace still did not read.
            let read = profiles_file(&root) == ws.profiles_file;
            let files = sync.publish()?;
            if read {
                ws.profiles_file = profiles_file(&root);
            }
            files
        }
        None if resolved.preview.code_review.is_some() => {
            return Err(AppError::InvalidInput("Sincronização indisponível. Desmarque a opção para aplicar apenas ao Canvas.".into()));
        }
        None => Vec::new(),
    };
    sync::record_publication(ws, &resolved);
    ws.documents = plan.documents;
    ws.history = plan.history;
    ws.design_systems = plan.design_systems;
    Ok((resolved.preview, synced_files))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::create_blank_document;
    use crate::figma::parser::{find_node, DocumentRole};
    use crate::workspace::project::{ProjectRequest, Source};
    use serde_json::json;

    #[test]
    fn opens_existing_theme_without_changes() {
        let bytes = crate::figma::shadcn_kit::generate_shadcn_design_system_fig().unwrap();
        let (library, _) = crate::figma::parser::parse_fig_bytes_with_archive(
            &bytes, None, "Biblioteca.ds.fig".into(), DocumentRole::DesignSystem,
        ).unwrap();
        for prefix in ["", "other-"] {
            let mut ws = WorkspaceState::empty();
            let mut doc = library.clone();
            for col in &mut doc.variable_collections {
                col.id.insert_str(0, prefix);
                col.default_mode_id.insert_str(0, prefix);
                for mode in &mut col.modes {
                    mode.mode_id.insert_str(0, prefix);
                }
            }
            for var in &mut doc.variables {
                var.collection_id.insert_str(0, prefix);
                var.mode_values = var.mode_values.drain()
                    .map(|(id, value)| (format!("{prefix}{id}"), value)).collect();
            }
            let mut screen = create_blank_document("Telas.fig".into(), DocumentRole::Screen, None);
            screen.pages[0].active_modes.insert(format!("{prefix}10:1"), format!("{prefix}10:11"));
            screen.pages[0].children[0].active_modes.insert(format!("{prefix}10:2"), format!("{prefix}10:23"));
            ws.documents = vec![doc, screen];
            let screen = &ws.documents[1];
            let ctx = theme_context(&ws, Some(&screen.id), Some("1:10")).unwrap();
            assert_eq!(ctx.color_mode, "light");
            let input = ShadcnThemeInput {
                doc_id: ctx.doc_id, frame_id: ctx.frame_id,
                source_revision: Some(ctx.source_revision),
                base_color: Some("neutral".into()),
                ..Default::default()
            };
            let preview = preview_theme(&ws, &input).unwrap();
            assert!(preview.changes.is_empty());
            assert_eq!(preview.style, "Maia");
            assert_eq!(preview.radius.as_deref(), Some("0.875rem"));
            let mut edit = input.clone();
            edit.edits = vec!["css".into()];
            edit.css = Some(":root { --primary: #123456; }".into());
            let (result, _) = apply_theme_to_workspace(&mut ws, &edit, false).unwrap();
            assert_eq!(result.changes.len(), 1);
            let reopened = theme_context(&ws, input.doc_id.as_deref(), input.frame_id.as_deref()).unwrap();
            assert_eq!(reopened.style, "Maia");
            assert_eq!(reopened.color_mode, "light");
            assert_eq!(reopened.light_tokens["--primary"], "#123456");
            assert_eq!(reopened.dark_tokens, preview.dark_tokens);
            assert!(preview_theme(&ws, &edit).is_err());
        }
    }

    #[test]
    fn explicit_palette_edits_keep_unrelated_values_and_validate_the_profile() {
        let mut ws = WorkspaceState::empty();
        let ds = ws.active_ds_mut();
        for (key, value) in [("--primary", "#123456"), ("--card", "#AABBCC")] {
            let token = ds.reference_tokens.iter_mut().find(|t| t.css_var == key).unwrap();
            token.mode_values.insert("Light".into(), value.into());
        }
        let ctx = theme_context(&ws, None, None).unwrap();
        let mut input = ShadcnThemeInput {
            source_revision: Some(ctx.source_revision),
            edits: vec!["baseColor".into()],
            base_color: Some("zinc".into()),
            accent_theme: Some("default".into()),
            ..Default::default()
        };
        let preview = preview_theme(&ws, &input).unwrap();
        assert_eq!(preview.light_tokens["--primary"], "#123456");
        assert_eq!(preview.light_tokens["--card"], "#FFFFFF");
        input.edits = vec!["accentTheme".into()];
        let preview = preview_theme(&ws, &input).unwrap();
        assert_eq!(preview.light_tokens["--primary"], "#18181B");
        assert_eq!(preview.light_tokens["--card"], "#AABBCC");
        ws.active_ds_mut().brand_color = "#CC8844".into();
        assert!(preview_theme(&ws, &input).is_err());
    }

    #[test]
    fn parses_tweakcn_oklch_css_and_rejects_hostile_rules() {
        let ws = WorkspaceState::empty();
        let valid_css = r#"
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --primary: oklch(0.546 0.245 262.881);
  --primary-foreground: oklch(0.985 0 0);
  --radius: 0.625rem;
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --primary: oklch(0.623 0.214 259.815);
  --primary-foreground: oklch(0.985 0 0);
}
"#;
        let preview = preview_theme(
            &ws,
            &ShadcnThemeInput {
                css: Some(valid_css.into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(preview.radius.as_deref(), Some("0.625rem"));
        assert!(preview.light_tokens.contains_key("--primary"));
        assert!(preview.dark_tokens.contains_key("--background"));

        let oversized = format!(":root {{ --primary: #fff; /* {} */ }}", "a".repeat(260 * 1024));
        for hostile in [
            ":root { --background: url(https://evil.invalid/x); }",
            "@import url('https://evil.invalid/a.css'); :root { --primary: #000; }",
            "body { display: none; }",
            ":root { --primary: #000; } */ </style><script>alert(1)</script>",
            oversized.as_str(),
        ] {
            assert!(
                preview_theme(
                    &ws,
                    &ShadcnThemeInput {
                        css: Some(hostile.into()),
                        ..Default::default()
                    },
                )
                .is_err(),
                "Expected rejection for hostile CSS: {hostile:.60}"
            );
        }
    }

    #[test]
    fn explicit_code_sync_writes_exact_colors_surfaces_wcag_warnings_and_toggles_html_dark_class() {
        let parent = tempfile::tempdir().unwrap();
        let store = crate::design_systems::DesignSystemStore::with_builtin_presets();
        let mut ws = ProjectRequest::Create {
            parent: parent.path().into(),
            name: "ThemeSync".into(),
            profile_id: "shadcn-ui".into(),
            source: Source::Blank {
                preset: crate::workspace::project::Preset::Desktop,
            },
        }
        .load(&store)
        .unwrap();
        let root = ws.target_repo_path.clone().unwrap();
        std::fs::write(
            root.join("components.json"),
            serde_json::to_string_pretty(&json!({
                "$schema": "https://ui.shadcn.com/schema.json",
                "style": "new-york",
                "rsc": false,
                "tsx": true,
                "tailwind": { "config": "", "css": "src/styles/index.css", "baseColor": "zinc", "cssVariables": true },
                "iconLibrary": "lucide",
                "aliases": { "components": "@/components", "ui": "@/components/ui", "utils": "@/lib/utils" },
                "registries": { "@acme": "https://acme.example/r/{name}.json" }
            }))
            .unwrap(),
        )
        .unwrap();

        let css = r#"
:root {
  --background: #ffffff;
  --foreground: #09090b;
  --input: #e4e4e7;
  --primary: #2563eb;
  --primary-foreground: #ffffff;
  --radius: 0.5rem;
}
.dark {
  --background: #09090b;
  --foreground: #fafafa;
  --primary: #3b82f6;
  --primary-foreground: #09090b;
}
"#;
        let input = ShadcnThemeInput {
            css: Some(css.into()),
            style: Some("nova".into()),
            icon_library: Some("tabler".into()),
            active_color_mode: Some("light".into()),
            sync_to_code: true,
            ..Default::default()
        };
        let (preview, synced) = apply_theme_to_workspace(&mut ws, &input, true).unwrap();
        assert!(
            preview
                .contrast_warnings
                .iter()
                .any(|w| w.contains("--input")),
            "expected WCAG warning for --input, got: {:?}",
            preview.contrast_warnings
        );
        assert!(synced.iter().any(|f| f == "src/styles/theme.css"));
        assert!(synced.iter().any(|f| f == "index.html"));
        assert!(synced.iter().any(|f| f == "components.json"));

        let theme_css = std::fs::read_to_string(root.join("src/styles/theme.css")).unwrap();
        assert!(theme_css.contains("--input: #e4e4e7;"), "exact color must be written 1:1:\n{theme_css}");
        assert!(!theme_css.contains("@theme inline"), "theme.css must not duplicate @theme inline");

        let index_html = std::fs::read_to_string(root.join("index.html")).unwrap();
        assert!(index_html.contains(r#"lang="pt-BR""#));
        assert!(!index_html.contains(r#"class="dark""#), "light mode must remove dark class:\n{index_html}");

        let comp_json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(root.join("components.json")).unwrap()).unwrap();
        assert_eq!(comp_json["style"], "radix-nova");
        assert_eq!(comp_json["iconLibrary"], "tabler");
        assert_eq!(comp_json["registries"]["@acme"], "https://acme.example/r/{name}.json");
    }

    #[test]
    fn theme_sync_preserves_the_local_components_on_both_bases() {
        let parent = tempfile::tempdir().unwrap();
        let store = crate::design_systems::DesignSystemStore::with_builtin_presets();
        for (profile, requested, expected, primitives) in [
            ("shadcn-ui", "base", "radix-maia", "radix-ui"),
            ("shadcn-base-ui", "radix", "base-maia", "base-ui"),
        ] {
            let mut ws = ProjectRequest::Create {
                parent: parent.path().into(),
                name: profile.into(),
                profile_id: profile.into(),
                source: Source::Blank {
                    preset: crate::workspace::project::Preset::Desktop,
                },
            }
            .load(&store)
            .unwrap();
            let root = ws.target_repo_path.clone().unwrap();
            let input = ShadcnThemeInput {
                style: Some("maia".into()),
                base: Some(requested.into()),
                sync_to_code: true,
                ..Default::default()
            };
            let (preview, _) = apply_theme_to_workspace(&mut ws, &input, true).unwrap();
            assert!(preview.base_mismatch_warning.is_some(), "{profile}");
            let raw = std::fs::read_to_string(root.join("components.json")).unwrap();
            let config: Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(config["style"], expected);
            assert_eq!(ws.active_ds().primitives, primitives);
        }
    }

    #[test]
    fn apply_theme_works_on_imported_fig_without_shadcn_library_and_supports_undo() {
        let mut ws = WorkspaceState::empty();
        ws.design_systems.set_active("shadcn-ui").unwrap();
        let mut screen = create_blank_document("Telas.fig".into(), DocumentRole::Screen, Some("desktop"));
        let frame_id = screen.pages[0].children[0].id.clone();
        screen.pages[0].children[0]
            .bound_variables
            .insert("fill".into(), "color/background".into());
        screen.pages[0].children[0].fills[0].bound_variable = Some("color/background".into());
        let before_hex = screen.pages[0].children[0].fills[0]
            .color
            .as_ref()
            .unwrap()
            .to_hex();
        let screen_id = screen.id.clone();
        ws.documents.push(screen);

        let input = ShadcnThemeInput {
            css: Some(":root { --background: #f8fafc; } .dark { --background: #020617; }".into()),
            style: Some("lyra".into()),
            active_color_mode: Some("light".into()),
            sync_to_code: false,
            ..Default::default()
        };
        apply_theme_to_workspace(&mut ws, &input, false).unwrap();
        assert!(ws.documents[0].variable_collections.iter().any(|c| c.name == "Theme"));
        let after_hex = find_node(&ws.documents[0], &frame_id).unwrap().fills[0]
            .color
            .as_ref()
            .unwrap()
            .to_hex();
        assert_eq!(after_hex, "#F8FAFC");

        // Undo restores variables & frame color cleanly
        assert!(ws
            .history
            .get_or_create(&screen_id)
            .undo(&mut ws.documents[0]));
        let reverted_hex = find_node(&ws.documents[0], &frame_id).unwrap().fills[0]
            .color
            .as_ref()
            .unwrap()
            .to_hex();
        assert_eq!(reverted_hex, before_hex);
    }

    #[test]
    fn tweakcn_parser_unwraps_layer_base_and_tracks_multi_doc_screen_history() {
        let css = r#"
        @layer base {
            :root {
                --background: #ffffff;
                --primary: oklch(0.55 0.22 260);
                --radius: 0.75rem;
            }
            .dark {
                --background: #09090b;
                --primary: oklch(0.7 0.2 260);
            }
        }
        "#;
        let parsed = parse_tweakcn_css(css).unwrap();
        assert_eq!(parsed.light_colors["--background"].1, "#FFFFFF");
        assert_eq!(parsed.dark_colors["--background"].1, "#09090B");
        assert_eq!(parsed.radius.as_ref().map(|(s, _)| s.as_str()), Some("0.75rem"));

        let parent = tempfile::tempdir().unwrap();
        let store = crate::design_systems::DesignSystemStore::with_builtin_presets();
        let mut ws = ProjectRequest::Create {
            parent: parent.path().into(),
            name: "MultiDocTheme".into(),
            profile_id: "shadcn-ui".into(),
            source: Source::Blank {
                preset: crate::workspace::project::Preset::Desktop,
            },
        }
        .load(&store)
        .unwrap();
        let screen_id = ws
            .documents
            .iter()
            .find(|d| d.role == DocumentRole::Screen)
            .unwrap()
            .id
            .clone();
        assert!(!ws.history.get_or_create(&screen_id).dirty);

        // Apply Lyra + Light with sync_to_code=false: screen doc must be dirty + undoable, and radius stays 0rem!
        let input = ShadcnThemeInput {
            css: Some(css.into()),
            style: Some("lyra".into()),
            active_color_mode: Some("light".into()),
            base: Some("base".into()),
            sync_to_code: false,
            ..Default::default()
        };
        let (preview, synced) = apply_theme_to_workspace(&mut ws, &input, true).unwrap();
        assert_eq!(preview.radius.as_deref(), Some("0rem"));
        assert!(synced.is_empty());
        assert_eq!(ws.active_ds().primitives, "radix-ui");
        assert!(ws.history.get_or_create(&screen_id).dirty);
        assert!(!ws.history.get_or_create(&screen_id).undo_stack.is_empty());
        assert!(!ws.history.get_or_create(&screen_id).mutated_node_ids.is_empty());
    }

    fn developer_project() -> (tempfile::TempDir, WorkspaceState) {
        let parent = tempfile::tempdir().unwrap();
        let ws = ProjectRequest::Create {
            parent: parent.path().into(),
            name: "DeveloperTheme".into(),
            profile_id: "shadcn-ui".into(),
            source: Source::Blank {
                preset: crate::workspace::project::Preset::Desktop,
            },
        }
        .load(&crate::design_systems::DesignSystemStore::with_builtin_presets())
        .unwrap();
        (parent, ws)
    }

    fn library_input(ws: &WorkspaceState, edit: Value) -> ShadcnThemeInput {
        let ctx = theme_dialog_context(ws, None, None, ThemeScope::Library).unwrap();
        let ctx = serde_json::to_value(ctx).unwrap();
        assert_eq!(ctx["scope"], "library");
        let mut input = json!({"scope": "library", "sourceRevision": ctx["sourceRevision"]});
        input.as_object_mut().unwrap().extend(edit.as_object().unwrap().clone());
        input["edits"] = json!(edit.as_object().unwrap().keys().collect::<Vec<_>>());
        serde_json::from_value(input).unwrap()
    }

    fn apply_and_save(ws: &mut WorkspaceState, edit: Value) -> ThemeFiles {
        let input = library_input(ws, edit);
        let review = preview_theme(ws, &input).unwrap().review_id;
        apply_and_save_theme(ws, &input, &review).unwrap().2
    }

    fn pending(reason: PendingReason) -> PendingFile {
        PendingFile { name: "Biblioteca.ds.fig".into(), reason }
    }

    fn position(ws: &WorkspaceState, role: DocumentRole) -> usize {
        ws.documents.iter().position(|d| d.role == role).unwrap()
    }

    fn contents(ws: &WorkspaceState) -> Value {
        json!(ws
            .documents
            .iter()
            .map(|d| {
                let history = ws.history.by_doc.get(&d.id);
                (
                    &d.variables,
                    &d.variable_collections,
                    &d.pages,
                    history.map(|h| (h.dirty, h.undo_stack.len())),
                )
            })
            .collect::<Vec<_>>())
    }

    #[test]
    fn library_scope_never_touches_a_screens_file() {
        // A screens file can also have collections of its own, copied from Figma.
        for own_collections in [false, true] {
            let (_parent, mut ws) = developer_project();
            let root = ws.target_repo_path.clone().unwrap();
            let library = ws.documents.remove(position(&ws, DocumentRole::DesignSystem));
            let screen = &mut ws.documents[0];
            assert_eq!((screen.name.as_str(), &screen.role), ("Telas.fig", &DocumentRole::Screen));
            if own_collections {
                screen.variable_collections = library.variable_collections;
                screen.variables = library.variables;
            }
            let (doc, frame) = (screen.id.clone(), screen.pages[0].children[0].id.clone());
            let before = contents(&ws);
            let css = std::fs::read_to_string(root.join("src/styles/theme.css")).unwrap();

            // Even a frame sent by mistake must not bring the Canvas back.
            let ctx = theme_dialog_context(&ws, Some(&doc), Some(&frame), ThemeScope::Library);
            let ctx = serde_json::to_value(ctx.unwrap()).unwrap();
            for key in ["docId", "frameId", "targetDocId", "themeCollectionId", "styleCollectionId"] {
                assert_eq!(ctx[key], Value::Null, "{key}");
            }
            for (sync, color) in [(false, "#123456"), (true, "#654321")] {
                let mut input = library_input(&ws, json!({
                    "css": format!(":root {{ --primary: {color}; }}"),
                    "style": "nova",
                    "activeColorMode": "light",
                }));
                input.sync_to_code = sync;
                input.doc_id = Some(doc.clone());
                input.frame_id = Some(frame.clone());
                let preview = preview_theme(&ws, &input).unwrap();
                assert!(preview.changes.is_empty(), "{:?}", preview.changes);
                assert!(preview.affected_frames.is_empty());
                assert!(!preview.profile_changes.is_empty());
                assert_eq!(contents(&ws), before);
                let (_, synced, files) =
                    apply_and_save_theme(&mut ws, &input, &preview.review_id).unwrap();
                assert_eq!(contents(&ws), before);
                assert!(files.saved.is_empty() && files.pending.is_empty(), "{files:?}");
                let tokens = &ws.active_ds().reference_tokens;
                let primary = tokens.iter().find(|t| t.css_var == "--primary").unwrap();
                assert_eq!(primary.mode_values["Light"], color);
                let written = std::fs::read_to_string(root.join("src/styles/theme.css")).unwrap();
                assert_eq!(written != css, sync);
                assert_eq!(synced.contains(&"src/styles/theme.css".to_owned()), sync);
                assert_eq!(written.contains(&format!("--primary: {color};")), sync);
            }
        }
    }

    #[test]
    fn the_library_reopens_with_the_style_of_the_code() {
        let (_parent, mut ws) = developer_project();
        let root = ws.target_repo_path.clone().unwrap();
        let css = || std::fs::read_to_string(root.join("src/styles/theme.css")).unwrap();
        let open = |ws: &WorkspaceState| {
            serde_json::to_value(theme_dialog_context(ws, None, None, ThemeScope::Library).unwrap()).unwrap()
        };
        // The name that shadcn/ui used before the eight styles is not one of them.
        assert_eq!(ws.detected_shadcn.as_ref().unwrap().style.as_deref(), Some("new-york"));
        assert_eq!(open(&ws)["style"], "Vega");
        for (edit, radius) in [
            (json!({"style": "nova"}), "--radius: 0.5rem;"),
            (json!({"style": "maia"}), "--radius: 0.875rem;"),
            (json!({"accentTheme": "blue"}), "--radius: 0.875rem;"),
        ] {
            let mut input = library_input(&ws, edit);
            input.sync_to_code = true;
            let review = preview_theme(&ws, &input).unwrap().review_id;
            apply_and_save_theme(&mut ws, &input, &review).unwrap();
            ws.detected_shadcn = crate::design_systems::registry::detect_shadcn_components_json(&root);
            assert!(css().contains(radius), "{}", css());
        }
        let ctx = open(&ws);
        assert_eq!(ctx["style"], "Maia");
        let library = &ws.documents[position(&ws, DocumentRole::DesignSystem)];
        let styles = library.variable_collections.iter().find(|c| c.name == "Style").unwrap();
        let maia = styles.modes.iter().find(|m| m.name == "Maia").unwrap();
        assert_eq!(ctx["styleModeId"], maia.mode_id);
        // The Canvas still starts from the frame, whatever the code says.
        assert_eq!(theme_context(&ws, None, None).unwrap().style, "Vega");
    }

    /// A project of code, with a file of screens at most.
    fn project_without_a_library(screens: bool) -> (tempfile::TempDir, WorkspaceState) {
        let (parent, mut ws) = developer_project();
        ws.documents.retain(|d| screens && d.role == DocumentRole::Screen);
        (parent, ws)
    }

    fn open_in(ws: &WorkspaceState, scope: ThemeScope) -> Value {
        let screen = ws.documents.iter().find(|d| d.role == DocumentRole::Screen);
        let ids = screen.map(|d| (d.id.as_str(), d.pages[0].children[0].id.as_str()));
        let (doc, frame) = ids.unzip();
        serde_json::to_value(theme_dialog_context(ws, doc, frame, scope).unwrap()).unwrap()
    }

    fn apply_in(ws: &mut WorkspaceState, scope: ThemeScope, edit: Value, sync: bool) -> ShadcnThemePreview {
        let ctx = open_in(ws, scope);
        let mut input = json!({
            "scope": scope, "docId": ctx["docId"], "frameId": ctx["frameId"],
            "sourceRevision": ctx["sourceRevision"], "syncToCode": sync,
            "edits": edit.as_object().unwrap().keys().collect::<Vec<_>>(),
        });
        input.as_object_mut().unwrap().extend(edit.as_object().unwrap().clone());
        let input: ShadcnThemeInput = serde_json::from_value(input).unwrap();
        let review = preview_theme(ws, &input).unwrap().review_id;
        let (preview, synced, _) = apply_and_save_theme(ws, &input, &review).unwrap();
        if synced.iter().any(|path| path == "components.json") {
            let root = ws.target_repo_path.as_deref().unwrap();
            ws.detected_shadcn = crate::design_systems::registry::detect_shadcn_components_json(root);
        }
        preview
    }

    fn theme_css(ws: &WorkspaceState) -> String {
        let root = ws.target_repo_path.as_ref().unwrap();
        std::fs::read_to_string(root.join("src/styles/theme.css")).unwrap()
    }

    /// What the dialog shows of the four choices that are not a color.
    fn shown(ctx: &Value) -> Value {
        let metrics = &ctx["metrics"];
        json!([
            ctx["radius"], metrics["radiusCard"], metrics["radiusBadge"], ctx["font"], metrics["fontSans"],
            ctx["shadow"], metrics["sizeControlMd"], metrics["spacingCard"],
        ])
    }

    const CHOICES: [(&str, &str); 4] = [
        (r#"{"radius": "1rem", "radiusSource": "custom"}"#, "--radius: 1rem;"),
        (r#"{"font": "Georgia"}"#, "--font-sans: Georgia;"),
        (r#"{"shadow": 2}"#, "--shadow-sm: 0 2px 6px rgb(0 0 0 / 18%);"),
        (r#"{"metricOverrides": {"sizeControlMd": 38, "spacingCard": 20}}"#, ""),
    ];

    fn choice(index: usize) -> Value {
        serde_json::from_str(CHOICES[index].0).unwrap()
    }

    #[test]
    fn without_a_library_a_choice_survives_the_next_one() {
        use ThemeScope::Library;
        let color = |value: &str| json!({"css": format!(":root {{ --primary: {value}; }}")});
        for screens in [false, true] {
            for sync in [true, false] {
                for index in 0..CHOICES.len() {
                    let (_parent, mut ws) = project_without_a_library(screens);
                    let case = format!("{} · screens {screens} · sync {sync}", CHOICES[index].0);
                    let before = open_in(&ws, Library);
                    let preview = apply_in(&mut ws, Library, choice(index), sync);
                    assert!(preview.changes.is_empty(), "{case}");
                    assert!(!preview.profile_changes.is_empty(), "{case}");
                    let applied = open_in(&ws, Library);
                    assert_ne!(shown(&applied), shown(&before), "{case}");
                    assert_eq!(applied["metrics"], json!(preview.metrics), "{case}");
                    assert_eq!(applied["shadow"], json!(preview.shadow), "{case}");

                    apply_in(&mut ws, Library, color("#123456"), sync);
                    assert_eq!(shown(&open_in(&ws, Library)), shown(&applied), "{case}");
                    // What was only in memory reaches the code with the next sync.
                    apply_in(&mut ws, Library, color("#654321"), true);
                    let css = theme_css(&ws);
                    assert!(css.contains(CHOICES[index].1), "{case}\n{css}");
                    assert!(css.contains("--primary: #654321;"), "{case}\n{css}");
                    assert_eq!(shown(&open_in(&ws, Library)), shown(&applied), "{case}");
                }

                // One after the other, none of them takes a previous one back.
                let (_parent, mut ws) = project_without_a_library(screens);
                for index in 0..CHOICES.len() {
                    apply_in(&mut ws, Library, choice(index), sync);
                }
                apply_in(&mut ws, Library, color("#123456"), true);
                let ctx = open_in(&ws, Library);
                assert_eq!(shown(&ctx), json!(["1rem", 18., 14., "Georgia", "Georgia", 2, 38., 20.]));
                let css = theme_css(&ws);
                assert!(CHOICES.iter().all(|(_, line)| css.contains(line)), "{css}");

                // The project has them after it is opened again.
                let root = ws.target_repo_path.clone().unwrap();
                let saved = std::fs::read_to_string(root.join(crate::design_systems::PROFILES_FILE)).unwrap();
                ws.design_systems = serde_json::from_str(&saved).unwrap();
                ws.pending_theme_references.clear();
                assert_eq!(shown(&open_in(&ws, Library)), shown(&ctx));
                let untouched = apply_in(&mut ws, Library, json!({}), true);
                assert!(untouched.profile_changes.is_empty(), "{:?}", untouched.profile_changes);
            }
        }
    }

    #[test]
    fn without_a_library_a_style_keeps_the_choices_and_a_theme_replaces_them() {
        use ThemeScope::Library;
        for sync in [true, false] {
            let (_parent, mut ws) = project_without_a_library(false);
            for index in 0..CHOICES.len() {
                apply_in(&mut ws, Library, choice(index), sync);
            }
            let chosen = shown(&open_in(&ws, Library));
            let preview = apply_in(&mut ws, Library, json!({"style": "maia"}), sync);
            assert!(!preview.profile_changes.is_empty());
            let ctx = open_in(&ws, Library);
            assert_eq!((&ctx["style"], shown(&ctx)), (&json!("Maia"), chosen), "sync {sync}");
            // The measures that nobody chose are the ones of the style.
            assert_eq!(ctx["metrics"]["spacingControlX"], 20.);

            // A ready theme brings its own radius and font. The style after it brings its own again.
            let theme = json!({"style": "luma", "radius": "", "radiusSource": "style", "font": null});
            apply_in(&mut ws, Library, theme, sync);
            let ctx = open_in(&ws, Library);
            assert_eq!((&ctx["style"], &ctx["radius"], &ctx["font"]), (&json!("Luma"), &json!("0.75rem"), &json!("Inter")));
            assert_eq!((&ctx["shadow"], &ctx["metrics"]["sizeControlMd"]), (&json!(2), &json!(38.)));
            apply_in(&mut ws, Library, json!({"style": "lyra"}), sync);
            let ctx = open_in(&ws, Library);
            assert_eq!((&ctx["radius"], &ctx["font"]), (&json!("0rem"), &json!("JetBrains Mono")));

            // The style reaches the code with the next sync, as the other choices do.
            apply_in(&mut ws, Library, json!({"css": ":root { --primary: #123456; }"}), true);
            assert_eq!(ws.detected_shadcn.as_ref().unwrap().style.as_deref(), Some("radix-lyra"));
            assert!(ws.pending_theme_references.is_empty());
            let untouched = apply_in(&mut ws, Library, json!({}), true);
            assert!(untouched.profile_changes.is_empty(), "{:?}", untouched.profile_changes);
            assert!(theme_css(&ws).contains("--font-sans: JetBrains Mono;"));
        }

        // The three heights go together. A height of 38 px is out of order among the ones of Nova.
        let (_parent, mut ws) = project_without_a_library(false);
        for edit in [choice(3), json!({"style": "nova"}), json!({"metricOverrides": {"sizeControlSm": 30}})] {
            apply_in(&mut ws, Library, edit, false);
        }
        let metrics = &open_in(&ws, Library)["metrics"];
        let heights = ["sizeControlSm", "sizeControlMd", "sizeControlLg"].map(|key| metrics[key].clone());
        assert_eq!(json!(heights), json!([30., 38., 40.]));

        // Going back to the style of the code leaves nothing for the code to receive.
        let (_parent, mut ws) = project_without_a_library(false);
        for style in ["maia", "vega"] {
            apply_in(&mut ws, Library, json!({"style": style}), false);
            assert_eq!(open_in(&ws, Library)["metrics"]["sizeControlMd"], if style == "maia" { 40. } else { 36. });
        }
        apply_in(&mut ws, Library, json!({"css": ":root { --primary: #123456; }"}), true);
        let config = ws.target_repo_path.as_ref().unwrap().join("components.json");
        assert!(std::fs::read_to_string(config).unwrap().contains("\"new-york\""));
    }

    #[test]
    fn without_a_library_the_radius_of_the_profile_counts() {
        let radius = |ws: &mut WorkspaceState, value: &str| {
            let tokens = &mut ws.design_systems.active_mut().reference_tokens;
            tokens.iter_mut().find(|t| t.css_var == "--radius").unwrap().value = value.into();
        };
        let (_parent, mut ws) = project_without_a_library(false);
        for (value, shown) in [("12px", "0.75rem"), ("0.625rem", "0.625rem"), ("wide", "0.5rem")] {
            radius(&mut ws, value);
            assert_eq!(open_in(&ws, ThemeScope::Library)["radius"], shown);
        }
        // The modes of a file from Figma are not styles.
        radius(&mut ws, "12px");
        let mode = |ws: &mut WorkspaceState, name: &str, value: &str| {
            let tokens = &mut ws.design_systems.active_mut().reference_tokens;
            let token = tokens.iter_mut().find(|t| t.css_var == "--radius").unwrap();
            token.mode_values = [(name.into(), value.into())].into();
        };
        mode(&mut ws, "Mode 1", "12px");
        assert_eq!(open_in(&ws, ThemeScope::Library)["radius"], "0.75rem");
        mode(&mut ws, "Vega", "10px");
        assert_eq!(open_in(&ws, ThemeScope::Library)["radius"], "0.625rem");
        ws.design_systems.active_mut().reference_tokens.iter_mut().for_each(|t| t.mode_values.clear());
        // The one that the profile comes with is of its first style, not a choice for the others.
        radius(&mut ws, "8px");
        ws.detected_shadcn.as_mut().unwrap().style = Some("radix-maia".into());
        assert_eq!(open_in(&ws, ThemeScope::Library)["radius"], "0.875rem");
    }

    #[test]
    fn with_a_library_the_profile_does_not_receive_the_measures() {
        let (_parent, mut ws) = developer_project();
        let tokens = |ws: &WorkspaceState| -> Vec<String> {
            ws.active_ds().reference_tokens.iter().map(|t| t.css_var.clone()).collect()
        };
        let before = tokens(&ws);
        for index in 0..CHOICES.len() {
            let preview = apply_in(&mut ws, ThemeScope::Library, choice(index), true);
            let changed: Vec<_> = preview.profile_changes.iter().map(|c| (c.token.as_str(), c.mode.as_str())).collect();
            assert_eq!(changed, if index == 0 { vec![("--radius", "Atual")] } else { vec![] });
        }
        assert_eq!(tokens(&ws), before);
        assert_eq!(
            shown(&open_in(&ws, ThemeScope::Library)),
            json!(["1rem", 18., 14., "Georgia", "Georgia", 2, 38., 20.])
        );
    }

    #[test]
    fn the_base_library_keeps_the_choices_made_without_it() {
        use ThemeScope::Library;
        let ready = json!({"style": "luma", "radius": "", "radiusSource": "style", "font": "Georgia"});
        for (first, choices, sync) in [
            (json!({"style": "vega"}), 0..4, true),
            (json!({"style": "maia"}), 0..4, true),
            // A ready theme has a card and a badge of its own, that the CSS does not tell.
            (ready, 2..4, true),
            // The radius of the page wins over one that never reached it.
            (json!({}), 1..4, false),
        ] {
            let (_parent, mut ws) = project_without_a_library(false);
            let root = ws.target_repo_path.clone().unwrap();
            std::fs::remove_file(root.join("Biblioteca.ds.fig")).unwrap();
            apply_in(&mut ws, Library, choice(0), sync);
            apply_in(&mut ws, Library, first.clone(), sync);
            for index in choices.clone() {
                apply_in(&mut ws, Library, choice(index), sync);
            }
            let mut chosen = shown(&open_in(&ws, Library));
            if !sync {
                (chosen[0], chosen[1], chosen[2]) = (json!("0.5rem"), json!(10.), json!(6.));
            }
            let css = theme_css(&ws);
            let config = ws.detected_shadcn.clone();
            let base = base_library::create_base_library(Some(&root), config.as_ref(), &ws.design_systems).unwrap();
            assert!(base.enter(&mut ws, Some(&root)).unwrap());
            assert_eq!(theme_css(&ws), css);
            assert_eq!(shown(&open_in(&ws, Library)), chosen, "{first}");

            apply_in(&mut ws, Library, json!({"css": ":root { --primary: #123456; }"}), true);
            let css = theme_css(&ws);
            for index in choices {
                assert!(css.contains(CHOICES[index].1), "{first}\n{css}");
            }
            assert!(css.contains("--font-sans: Georgia;") && css.contains("--primary: #123456;"), "{first}\n{css}");
            assert_eq!(shown(&open_in(&ws, Library)), chosen, "{first}");
        }

        // A style that waits for the code keeps waiting, with its choices, and can still change.
        for next in [None, Some("nova"), Some("vega")] {
            let (_parent, mut ws) = project_without_a_library(false);
            let root = ws.target_repo_path.clone().unwrap();
            std::fs::remove_file(root.join("Biblioteca.ds.fig")).unwrap();
            apply_in(&mut ws, Library, json!({"style": "maia"}), false);
            for index in 0..4 {
                apply_in(&mut ws, Library, choice(index), false);
            }
            let chosen = shown(&open_in(&ws, Library));
            let config = ws.detected_shadcn.clone();
            let base = base_library::create_base_library(Some(&root), config.as_ref(), &ws.design_systems).unwrap();
            assert!(base.enter(&mut ws, Some(&root)).unwrap());
            let ctx = open_in(&ws, Library);
            assert_eq!((&ctx["style"], shown(&ctx)), (&json!("Maia"), chosen.clone()));
            if let Some(next) = next {
                apply_in(&mut ws, Library, json!({"style": next}), false);
            }
            let style = ["Maia", "Nova", "Vega"][["nova", "vega"].iter().position(|name| next == Some(name)).map_or(0, |i| i + 1)];
            assert_eq!(open_in(&ws, Library)["style"], style);
            apply_in(&mut ws, Library, json!({"css": ":root { --primary: #123456; }"}), true);
            assert_eq!(open_in(&ws, Library)["style"], style);
            let code = ws.detected_shadcn.as_ref().unwrap().style.clone().unwrap();
            assert_eq!(code, if style == "Vega" { "new-york".into() } else { format!("radix-{}", style.to_lowercase()) });
            assert_eq!(theme_css(&ws).contains("--font-sans: Georgia;"), next.is_none());
        }
    }

    #[test]
    fn a_library_updates_what_the_profile_already_keeps() {
        use ThemeScope::Library;
        let (_parent, mut ws) = developer_project();
        let index = position(&ws, DocumentRole::DesignSystem);
        let library = ws.documents.remove(index);
        for index in 0..CHOICES.len() {
            apply_in(&mut ws, Library, choice(index), true);
        }
        let count = ws.active_ds().reference_tokens.len();
        ws.documents.insert(index, library);
        for (style, radius) in [("vega", "0.75rem"), ("nova", "1.25rem")] {
            apply_in(&mut ws, Library, json!({"style": style}), true);
            for edit in [
                json!({"radius": radius, "radiusSource": "custom"}),
                json!({"font": "Arial"}),
                json!({"shadow": 3}),
                json!({"metricOverrides": {"sizeControlMd": 34, "spacingCard": 30}}),
            ] {
                apply_in(&mut ws, Library, edit, true);
            }
            let chosen = shown(&open_in(&ws, Library));
            // A change that Designer takes back leaves the profile as it was.
            let kept = json!(ws.active_ds().reference_tokens);
            let id = ws.documents[index].id.clone();
            apply_in(&mut ws, Library, choice(0), false);
            assert_ne!(json!(ws.active_ds().reference_tokens), kept);
            crate::editor::library::undo_in_workspace(&mut ws.documents, &mut ws.history, &id).unwrap();
            reconcile_theme_history(&mut ws, &id);
            assert_eq!(json!(ws.active_ds().reference_tokens), kept);

            let library = ws.documents.remove(index);
            assert_eq!(shown(&open_in(&ws, Library)), chosen, "{style}");
            ws.documents.insert(index, library);
        }
        assert_eq!(ws.active_ds().reference_tokens.len(), count);
        ws.documents.remove(index);
        apply_in(&mut ws, Library, json!({"css": ":root { --primary: #123456; }"}), true);
        let css = theme_css(&ws);
        assert!(css.contains("--radius: 1.25rem;") && css.contains("--font-sans: Arial;"), "{css}");
    }

    #[test]
    fn without_a_library_the_profile_follows_what_an_agent_chose() {
        let (_parent, mut ws) = project_without_a_library(true);
        for index in 0..CHOICES.len() {
            apply_in(&mut ws, ThemeScope::Library, choice(index), true);
        }
        // The tool of the agent has no revision, and never writes to the code.
        let mut agent = |edit: Value| {
            let input: ShadcnThemeInput = serde_json::from_value(edit).unwrap();
            apply_theme_to_workspace(&mut ws, &input, false).unwrap();
            shown(&open_in(&ws, ThemeScope::Library))
        };
        let color = agent(json!({"css": ":root { --primary: #123456; }"}));
        assert_eq!(color, json!(["1rem", 18., 14., "Georgia", "Georgia", 2, 38., 20.]));
        let chosen = agent(json!({"radius": "0.5rem", "font": "Inter", "metricOverrides": {"spacingCard": 28}}));
        assert_eq!(chosen, json!(["0.5rem", 10., 6., "Inter", "Inter", 2, 38., 28.]));
    }

    #[test]
    fn without_a_library_both_views_show_the_same_choices() {
        use ThemeScope::{Frame, Library};
        for (first, second) in [(Library, Frame), (Frame, Library)] {
            let (_parent, mut ws) = project_without_a_library(true);
            for index in 0..CHOICES.len() {
                apply_in(&mut ws, first, choice(index), true);
            }
            let chosen = shown(&open_in(&ws, first));
            assert_eq!(shown(&open_in(&ws, second)), chosen);
            apply_in(&mut ws, second, json!({"css": ":root { --primary: #123456; }"}), true);
            let css = theme_css(&ws);
            assert!(CHOICES.iter().all(|(_, line)| css.contains(line)), "{css}");
        }

        // Undo in Designer takes the choice back in both, and Redo returns it.
        let (_parent, mut ws) = project_without_a_library(true);
        let id = ws.documents[0].id.clone();
        for index in 0..CHOICES.len() {
            let before = [Frame, Library].map(|scope| shown(&open_in(&ws, scope)));
            apply_in(&mut ws, Frame, choice(index), false);
            let after = [Frame, Library].map(|scope| shown(&open_in(&ws, scope)));
            assert_ne!(after, before);
            crate::editor::library::undo_in_workspace(&mut ws.documents, &mut ws.history, &id).unwrap();
            reconcile_theme_history(&mut ws, &id);
            assert_eq!([Frame, Library].map(|scope| shown(&open_in(&ws, scope))), before, "{}", CHOICES[index].0);
            crate::editor::library::redo_in_workspace(&mut ws.documents, &mut ws.history, &id).unwrap();
            reconcile_theme_history(&mut ws, &id);
            assert_eq!([Frame, Library].map(|scope| shown(&open_in(&ws, scope))), after, "{}", CHOICES[index].0);
        }
    }

    /// The profile receives the variables of the open files, as in **Tokens**, and is saved.
    fn receive_figma_tokens(ws: &mut WorkspaceState) {
        let ds = ws.active_ds();
        let bundle = crate::figma::tokens::extract_design_tokens_with_config(
            &ws.documents, &ds.reference_tokens, Some(&ds.token_config),
        );
        let variables = bundle.tokens.into_iter().filter(|t| t.source_kind == "figma_variable").collect();
        let mut next = ws.design_systems.clone();
        next.sync_reference_tokens_into_active(variables);
        crate::commit_design_systems(ws, next).unwrap();
    }

    /// Someone saves a link of a component, for example. The file receives the whole profile.
    fn save_profile(ws: &mut WorkspaceState) {
        crate::commit_design_systems(ws, ws.design_systems.clone()).unwrap();
    }

    fn saved_references(ws: &WorkspaceState) -> Vec<Value> {
        let path = ws.target_repo_path.as_ref().unwrap().join(crate::design_systems::PROFILES_FILE);
        let saved: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let mut profiles = saved["profiles"].as_array().unwrap().iter();
        let active = profiles.find(|p| p["id"] == saved["activeId"]).unwrap();
        active["referenceTokens"].as_array().unwrap().clone()
    }

    fn saved_reference(ws: &WorkspaceState, css_var: &str) -> Value {
        let found: Vec<_> = saved_references(ws).into_iter().filter(|v| v["cssVar"] == css_var).collect();
        assert_eq!(found.len(), 1, "{css_var}");
        found[0].clone()
    }

    /// The project as it is after someone closes and opens it.
    fn reopen_profile(ws: &mut WorkspaceState) {
        let root = ws.target_repo_path.clone().unwrap();
        crate::workspace::Repository::load(root).unwrap().apply(ws);
        assert!(ws.pending_theme_references.is_empty());
    }

    // The token that comes from the library, the one of the theme, two choices and what they save.
    const RECEIVED: [(&str, &str, &str, [&str; 2], [&str; 2], &str); 2] = [
        ("--radius-control", "--radius", "shadcn-tok-radius",
            [r#"{"radius": "1rem", "radiusSource": "custom"}"#, r#"{"radius": "0.75rem", "radiusSource": "custom"}"#],
            ["16px", "12px"], "Vega"),
        ("--color-primary", "--primary", "shadcn-tok-primary",
            [r##"{"css": ":root { --primary: #123456; }"}"##, r##"{"css": ":root { --primary: #654321; }"}"##],
            ["#123456", "#654321"], "Light"),
    ];

    #[test]
    fn a_choice_reaches_a_profile_that_received_the_tokens_of_the_library() {
        use ThemeScope::Library;
        for (received, chosen, id, edits, values, mode) in RECEIVED {
            // The radius only goes to the profile without a library.
            for with_library in [false, true].into_iter().filter(|open| !open || chosen != "--radius") {
                for sync in [true, false] {
                    let case = format!("{chosen} · library {with_library} · sync {sync}");
                    let (_parent, mut ws) = developer_project();
                    receive_figma_tokens(&mut ws);
                    assert_eq!(saved_reference(&ws, received)["id"], id, "{case}");
                    let kept = saved_reference(&ws, received);
                    let before = saved_references(&ws).len();
                    if !with_library {
                        ws.documents.clear();
                    }
                    for (edit, value) in edits.iter().zip(values) {
                        apply_in(&mut ws, Library, serde_json::from_str(edit).unwrap(), sync);
                        if !sync {
                            // What waited in memory reaches the code with the next choice.
                            apply_in(&mut ws, Library, json!({"css": ":root { --ring: #AABBCC; }"}), true);
                        }
                        assert_eq!(saved_reference(&ws, chosen)["modeValues"][mode], value, "{case}");
                        assert_eq!(saved_reference(&ws, received), kept, "{case}");
                        let css = theme_css(&ws);
                        let line = match chosen {
                            "--radius" => format!("--radius: {}", if value == "16px" { "1rem;" } else { "0.75rem;" }),
                            _ => format!("--primary: {value};"),
                        };
                        assert!(css.contains(&line), "{case}\n{css}");
                        reopen_profile(&mut ws);
                    }
                    let references = saved_references(&ws);
                    let ids: std::collections::HashSet<_> = references.iter().map(|v| v["id"].as_str().unwrap()).collect();
                    assert_eq!(ids.len(), references.len(), "{case}");
                    assert!(references.len() > before, "{case}");
                }
            }
        }
    }

    #[test]
    fn a_profile_with_a_repeated_id_syncs_again_and_still_refuses_a_conflict() {
        use ThemeScope::Library;
        for (received, chosen, id, edits, values, mode) in RECEIVED {
            for sync in [true, false] {
                let (_parent, mut ws) = developer_project();
                receive_figma_tokens(&mut ws);
                ws.documents.clear();
                // The file as an earlier version left it, with data that this one does not know.
                let path = ws.target_repo_path.as_ref().unwrap().join(crate::design_systems::PROFILES_FILE);
                let edit_file = |change: &dyn Fn(&mut Vec<Value>)| {
                    let mut saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                    let active = saved["activeId"].clone();
                    let profile = saved["profiles"].as_array_mut().unwrap().iter_mut().find(|p| p["id"] == active).unwrap();
                    change(profile["referenceTokens"].as_array_mut().unwrap());
                    std::fs::write(&path, saved.to_string()).unwrap();
                };
                edit_file(&|tokens| {
                    let mut token = serde_json::to_value(plan::new_reference(chosen, &[])).unwrap();
                    assert_eq!(token["id"], id);
                    token["value"] = json!(values[1]);
                    token["modeValues"] = json!({mode: values[1]});
                    token["extension"] = json!({"child": [1, 2]});
                    tokens.iter_mut().find(|t| t["cssVar"] == received).unwrap()["extension"] = json!([3]);
                    tokens.push(token);
                });
                reopen_profile(&mut ws);
                let other = saved_reference(&ws, received);
                assert_eq!(other["id"], id);
                assert!(sync::code_sync_ready(&ws));

                let edit = || serde_json::from_str::<Value>(edits[0]).unwrap();
                apply_in(&mut ws, Library, edit(), sync);
                if !sync {
                    assert!(sync::code_sync_ready(&ws));
                    apply_in(&mut ws, Library, json!({"css": ":root { --ring: #AABBCC; }"}), true);
                }
                let saved = saved_reference(&ws, chosen);
                assert_eq!((&saved["id"], &saved["modeValues"][mode]), (&json!(id), &json!(values[0])));
                assert_eq!(saved["extension"], json!({"child": [1, 2]}));
                assert_eq!(saved_reference(&ws, received), other);

                // The value changed in the file after the project was opened.
                edit_file(&|tokens| {
                    let token = tokens.iter_mut().find(|t| t["cssVar"] == chosen).unwrap();
                    token["modeValues"][mode] = json!(if chosen == "--radius" { "3px" } else { "#ABCD00" });
                });
                let raw = std::fs::read(&path).unwrap();
                let mut input = library_input(&ws, serde_json::from_str(edits[1]).unwrap());
                input.sync_to_code = true;
                let preview = preview_theme(&ws, &input).unwrap();
                let review = serde_json::to_value(preview.code_review.unwrap()).unwrap();
                assert_eq!(review["compatible"], false);
                assert!(review["warnings"][0].as_str().unwrap().contains("Reabra o projeto"));
                assert!(apply_reviewed_theme(&mut ws, &input, &preview.review_id).is_err());
                assert_eq!(std::fs::read(&path).unwrap(), raw);
            }
        }
    }

    #[test]
    fn a_new_reference_never_takes_an_id_that_the_file_gave_to_another() {
        let (_parent, mut ws) = developer_project();
        ws.documents.clear();
        let path = ws.target_repo_path.as_ref().unwrap().join(crate::design_systems::PROFILES_FILE);
        let mut saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        for profile in saved["profiles"].as_array_mut().unwrap() {
            let tokens = profile["referenceTokens"].as_array_mut().unwrap();
            let mut other = tokens[0].clone();
            other["id"] = json!("shadcn-tok-font-sans");
            other["cssVar"] = json!("--added-outside");
            tokens.push(other);
        }
        std::fs::write(&path, saved.to_string()).unwrap();
        let mut input = library_input(&ws, choice(1));
        input.sync_to_code = true;
        let review = |ws: &WorkspaceState, input: &ShadcnThemeInput| {
            serde_json::to_value(preview_theme(ws, input).unwrap().code_review.unwrap()).unwrap()
        };
        assert_eq!(review(&ws, &input)["compatible"], false);
        reopen_profile(&mut ws);
        apply_in(&mut ws, ThemeScope::Library, choice(1), true);
        assert_eq!(saved_reference(&ws, "--font-sans")["id"], "shadcn-tok-font-sans-2");
        assert_eq!(saved_reference(&ws, "--added-outside")["id"], "shadcn-tok-font-sans");
    }

    fn undo(ws: &mut WorkspaceState, id: &str) {
        crate::editor::library::undo_in_workspace(&mut ws.documents, &mut ws.history, id).unwrap();
        reconcile_theme_history(ws, id);
    }

    fn redo(ws: &mut WorkspaceState, id: &str) {
        crate::editor::library::redo_in_workspace(&mut ws.documents, &mut ws.history, id).unwrap();
        reconcile_theme_history(ws, id);
    }

    fn references(ws: &WorkspaceState) -> Value {
        json!(ws.active_ds().reference_tokens)
    }

    /// Only what the profile keeps of the styles.
    fn measures(references: &Value) -> Vec<Value> {
        let all = references.as_array().unwrap().iter();
        all.filter(|v| studio::style_value(v["cssVar"].as_str().unwrap()).is_some()).cloned().collect()
    }

    fn color(value: &str) -> Value {
        json!({"css": format!(":root {{ --primary: {value}; }}")})
    }

    /// The person made all the choices without a library. Then someone opens the file that receives
    /// the themes of Designer, which has other values, and `edits` are applied to it.
    fn designer_after_choices(place: &str, sync: bool) -> (tempfile::TempDir, WorkspaceState, String, Value) {
        let (parent, mut ws) = developer_project();
        let documents = std::mem::take(&mut ws.documents);
        for index in 0..CHOICES.len() {
            apply_in(&mut ws, ThemeScope::Library, choice(index), sync);
        }
        let chosen = shown(&open_in(&ws, ThemeScope::Library));
        assert_eq!(chosen, json!(["1rem", 18., 14., "Georgia", "Georgia", 2, 38., 20.]));
        ws.documents = documents;
        let library = position(&ws, DocumentRole::DesignSystem);
        let mut id = ws.documents[library].id.clone();
        if place != "library" {
            let library = ws.documents.remove(library);
            id = ws.documents[0].id.clone();
            if place == "own collections" {
                ws.documents[0].variable_collections = library.variable_collections;
                ws.documents[0].variables = library.variables;
            }
        }
        (parent, ws, id, chosen)
    }

    const PLACES: [&str; 3] = ["library", "screens", "own collections"];

    /// What each of the next syncs writes into the code when it only has a color: the sheet and
    /// the style. A project that never had the theme says what to expect of one that undid it.
    fn next_syncs(ws: &mut WorkspaceState, views: [ThemeScope; 2]) -> Vec<(String, String)> {
        let sync = |(view, value)| {
            apply_in(ws, view, color(value), true);
            (theme_css(ws), current::code_style(ws))
        };
        views.into_iter().zip(["#123456", "#654321"]).map(sync).collect()
    }

    #[test]
    fn undo_gives_back_the_choice_that_the_profile_had() {
        use ThemeScope::{Frame, Library};
        let mut failures = Vec::new();
        for place in PLACES {
            for sync in [true, false] {
                for style in [None, Some("nova")] {
                    for edit in [
                        json!({"radius": "0.75rem", "radiusSource": "custom"}),
                        json!({"font": "Arial"}),
                        json!({"shadow": 3}),
                        json!({"metricOverrides": {"sizeControlMd": 34, "spacingCard": 30}}),
                        json!({"metricOverrides": {"sizeControlLg": 46}}),
                        // The document stays as it is in the first two, and only the profile changes.
                        json!({"radius": "0.5rem", "radiusSource": "custom", "font": "Arial"}),
                    ] {
                        let case = format!("{place} · sync {sync} · {style:?} · {edit}");
                        let (_parent, mut ws, id, chosen) = designer_after_choices(place, sync);
                        let kept = references(&ws);
                        let mut theme = edit.clone();
                        if let Some(style) = style {
                            theme["style"] = json!(style);
                        }
                        apply_in(&mut ws, Frame, theme, false);
                        let themed = references(&ws);
                        assert_ne!(themed, kept, "{case}");
                        for step in ["undo", "redo", "undo again"] {
                            let expected = if step == "redo" { redo(&mut ws, &id); &themed } else { undo(&mut ws, &id); &kept };
                            if references(&ws) != *expected {
                                failures.push(format!("{step} · {case}"));
                            }
                        }

                        // The next sync only has the color.
                        apply_in(&mut ws, Frame, color("#123456"), true);
                        if measures(&json!(saved_references(&ws))) != measures(&kept) {
                            failures.push(format!("file · {case}"));
                        }
                        ws.documents.clear();
                        reopen_profile(&mut ws);
                        apply_in(&mut ws, Library, color("#654321"), true);
                        let css = theme_css(&ws);
                        if shown(&open_in(&ws, Library)) != chosen || !CHOICES.iter().all(|(_, line)| css.contains(line)) {
                            failures.push(format!("code · {case}"));
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{} failures\n{}", failures.len(), failures.join("\n"));
    }

    #[test]
    fn undo_goes_back_one_theme_at_a_time() {
        use ThemeScope::Frame;
        for place in PLACES {
            for sync in [true, false] {
                let (_parent, mut ws, id, _) = designer_after_choices(place, sync);
                let radius = |value: &str| json!({"radius": value, "radiusSource": "custom"});
                let mut nova = radius("0.25rem");
                nova["style"] = json!("nova");
                let mut states = vec![references(&ws)];
                // The second one goes back to the value of the first choice.
                for edit in [radius("0.75rem"), radius("1rem"), color("#123456"), nova, json!({"font": "Arial"})] {
                    apply_in(&mut ws, Frame, edit, false);
                    states.push(references(&ws));
                }
                for _ in 0..2 {
                    for (at, state) in states.iter().enumerate().rev().skip(1) {
                        undo(&mut ws, &id);
                        assert_eq!(measures(&references(&ws)), measures(state), "undo to {at} · {place} · sync {sync}");
                    }
                    for (at, state) in states.iter().enumerate().skip(1) {
                        redo(&mut ws, &id);
                        assert_eq!(references(&ws), *state, "redo to {at} · {place} · sync {sync}");
                    }
                }
                // Another theme in the place of the ones that were undone.
                for _ in 0..4 {
                    undo(&mut ws, &id);
                }
                let before = references(&ws);
                apply_in(&mut ws, Frame, json!({"shadow": 3}), false);
                undo(&mut ws, &id);
                assert_eq!(references(&ws), before, "{place} · sync {sync}");
                undo(&mut ws, &id);
                apply_in(&mut ws, Frame, color("#123456"), true);
                assert_eq!(measures(&json!(saved_references(&ws))), measures(&states[0]), "{place} · sync {sync}");
            }
        }
    }

    #[test]
    fn undo_gives_back_the_choice_after_the_profile_was_saved() {
        use ThemeScope::Frame;
        for place in PLACES {
            // The theme reached the code, or another change saved the whole profile.
            for sync in [true, false] {
                for style in ["vega", "nova"] {
                    let case = format!("{place} · sync {sync} · {style}");
                    let (_parent, mut ws, id, _) = designer_after_choices(place, true);
                    let kept = references(&ws);
                    let theme = json!({"style": style, "radius": "0.75rem", "radiusSource": "custom", "font": "Arial"});
                    apply_in(&mut ws, Frame, theme, sync);
                    let themed = references(&ws);
                    if !sync {
                        save_profile(&mut ws);
                    }
                    assert_eq!(json!(saved_references(&ws)), themed, "{case}");
                    let code = theme_css(&ws);
                    undo(&mut ws, &id);
                    assert_eq!(references(&ws), kept, "{case}");
                    redo(&mut ws, &id);
                    assert_eq!(references(&ws), themed, "{case}");
                    undo(&mut ws, &id);
                    // The files stay as they were until someone syncs again.
                    assert_eq!((theme_css(&ws), json!(saved_references(&ws))), (code, themed), "{case}");
                    apply_in(&mut ws, Frame, color("#123456"), true);
                    assert_eq!(measures(&json!(saved_references(&ws))), measures(&kept), "{case}");
                    assert_eq!(json!(saved_references(&ws)), references(&ws), "{case}");
                    // The same style again finds nothing that changed outside.
                    apply_in(&mut ws, Frame, json!({"style": style, "font": "Arial"}), true);
                    assert_eq!(json!(saved_references(&ws)), references(&ws), "{case}");
                }
            }
        }
    }

    #[test]
    fn the_syncs_after_an_undo_write_the_choices_into_the_code() {
        use ThemeScope::{Frame, Library};
        let mut failures = Vec::new();
        for place in PLACES {
            for views in [[Frame, Library], [Library, Frame]] {
                let (_parent, mut control, ..) = designer_after_choices(place, true);
                let expected = next_syncs(&mut control, views);
                for sync in [true, false] {
                    for style in ["vega", "nova"] {
                        let (_parent, mut ws, id, _) = designer_after_choices(place, true);
                        let theme = json!({"style": style, "radius": "0.75rem", "radiusSource": "custom", "font": "Arial"});
                        apply_in(&mut ws, Frame, theme, sync);
                        undo(&mut ws, &id);
                        redo(&mut ws, &id);
                        undo(&mut ws, &id);
                        for (at, (now, then)) in next_syncs(&mut ws, views).iter().zip(&expected).enumerate() {
                            let case = format!("{place} · {views:?} · sync {sync} · {style} · {at}");
                            if now.0 != then.0 {
                                let line = |css: &str| css.lines().find(|l| l.contains("--radius:")).unwrap_or_default().trim().to_owned();
                                failures.push(format!("css · {case} · {} · {}", line(&now.0), line(&then.0)));
                            }
                            // A frame with its own style never changes the one of the code. The earlier
                            // style waits there for the first sync of Tarefas.
                            let waits = sync && style == "nova" && place != "screens" && views[0] == Frame && at == 0;
                            if now.1 != if waits { "Nova" } else { &then.1 } {
                                failures.push(format!("style · {case} · {} · {}", now.1, then.1));
                            }
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{} failures\n{}", failures.len(), failures.join("\n"));
    }

    #[test]
    fn saving_the_profile_keeps_the_style_that_waits_for_the_code() {
        use ThemeScope::{Frame, Library};
        let mut failures = Vec::new();
        for place in PLACES {
            let views = [Library, Frame];
            let (_parent, mut control, ..) = designer_after_choices(place, true);
            let expected = next_syncs(&mut control, views);
            for sync in [true, false] {
                for steps in ["undo", "undo, redo, undo"] {
                    let (_parent, mut ws, id, chosen) = designer_after_choices(place, true);
                    let theme = json!({"style": "nova", "radius": "0.75rem", "radiusSource": "custom", "font": "Arial"});
                    apply_in(&mut ws, Frame, theme, sync);
                    undo(&mut ws, &id);
                    save_profile(&mut ws);
                    if steps != "undo" {
                        redo(&mut ws, &id);
                        save_profile(&mut ws);
                        undo(&mut ws, &id);
                        save_profile(&mut ws);
                    }
                    let case = format!("{place} · sync {sync} · {steps}");
                    if place != "library" && shown(&open_in(&ws, Library)) != chosen {
                        failures.push(format!("shown · {case}"));
                    }
                    if next_syncs(&mut ws, views) != expected {
                        failures.push(format!("code · {case}"));
                    }
                    assert!(ws.pending_theme_references.is_empty(), "{case}");
                }
            }
        }
        assert!(failures.is_empty(), "{} failures\n{}", failures.len(), failures.join("\n"));

        // The same holds for a style that nobody undid. Only one that differs from the code waits.
        let (_parent, mut ws) = project_without_a_library(false);
        for style in ["Maia", "Vega"] {
            apply_in(&mut ws, Library, json!({"style": style.to_lowercase()}), false);
            save_profile(&mut ws);
            assert_eq!(open_in(&ws, Library)["style"], style);
            assert_eq!(ws.pending_theme_references.is_empty(), style == "Vega");
        }
    }

    #[test]
    fn a_style_synced_with_another_profile_replaces_the_one_that_waits() {
        use ThemeScope::{Frame, Library};
        let switch = |ws: &mut WorkspaceState, id: &str| {
            let mut next = ws.design_systems.clone();
            next.set_active(id).unwrap();
            crate::commit_design_systems(ws, next).unwrap();
        };
        // A color says nothing about the style, so the one of the first profile still waits.
        for (edit, expected) in [(json!({"style": "luma"}), "Luma"), (color("#123456"), "Vega")] {
            let (_parent, mut ws, id, _) = designer_after_choices("screens", true);
            apply_in(&mut ws, Frame, json!({"style": "nova", "font": "Arial"}), true);
            undo(&mut ws, &id);
            switch(&mut ws, "shadcn-base-ui");
            apply_in(&mut ws, Library, edit, true);
            switch(&mut ws, "shadcn-ui");
            assert_eq!(open_in(&ws, Library)["style"], expected);
            apply_in(&mut ws, Library, color("#654321"), true);
            assert_eq!(current::code_style(&ws), expected);
        }
    }

    #[test]
    fn undo_keeps_what_was_chosen_after_the_theme() {
        use ThemeScope::{Frame, Library};
        for place in ["screens", "own collections"] {
            let (_parent, mut ws, id, _) = designer_after_choices(place, false);
            apply_in(&mut ws, Frame, json!({"radius": "0.75rem", "radiusSource": "custom", "font": "Arial"}), false);
            apply_in(&mut ws, Library, json!({"radius": "0.25rem", "radiusSource": "custom"}), false);
            let later = references(&ws);
            undo(&mut ws, &id);
            let now = references(&ws);
            let find = |all: &Value, name: &str| {
                all.as_array().unwrap().iter().find(|v| v["cssVar"] == name).unwrap().clone()
            };
            assert_eq!(find(&now, "--radius"), find(&later, "--radius"), "{place}");
            assert_eq!(find(&now, "--font-sans")["modeValues"]["Vega"], "Georgia", "{place}");
        }
    }

    #[test]
    fn undo_gives_back_the_colors_that_the_person_chose() {
        use ThemeScope::{Frame, Library};
        // The other mode has the color of the preset when the person chose only one.
        for css in [
            ":root { --primary: #AA0000; } .dark { --primary: #00AA00; }",
            ":root { --primary: #AA0000; }",
            ".dark { --primary: #00AA00; }",
        ] {
            for sync in [true, false] {
                let case = format!("{css} · sync {sync}");
                let (_parent, mut ws) = developer_project();
                let documents = std::mem::take(&mut ws.documents);
                apply_in(&mut ws, Library, json!({"css": css}), sync);
                ws.documents = documents;
                let id = ws.documents[position(&ws, DocumentRole::DesignSystem)].id.clone();
                let kept = references(&ws);
                let theme = json!({"css": ":root { --primary: #123456; } .dark { --primary: #654321; }"});
                apply_in(&mut ws, Frame, theme, false);
                let themed = references(&ws);
                undo(&mut ws, &id);
                assert_eq!(references(&ws), kept, "{case}");
                redo(&mut ws, &id);
                assert_eq!(references(&ws), themed, "{case}");
                undo(&mut ws, &id);
                apply_in(&mut ws, Frame, json!({"css": ":root { --ring: #AABBCC; }"}), true);
                let find = |all: &[Value]| all.iter().find(|v| v["cssVar"] == "--primary").unwrap().clone();
                assert_eq!(find(&saved_references(&ws)), find(kept.as_array().unwrap()), "{case}");
            }
        }

        // A reference that only the theme created leaves with it, and comes back with the same id.
        let (_parent, mut ws) = developer_project();
        receive_figma_tokens(&mut ws);
        let id = ws.documents[position(&ws, DocumentRole::DesignSystem)].id.clone();
        for sync in [false, true] {
            let kept = references(&ws);
            apply_in(&mut ws, Frame, color("#123456"), sync);
            let themed = references(&ws);
            assert_eq!(themed.as_array().unwrap().last().unwrap()["id"], "shadcn-tok-primary-2");
            undo(&mut ws, &id);
            assert_eq!(references(&ws), kept, "sync {sync}");
            redo(&mut ws, &id);
            assert_eq!(references(&ws), themed, "sync {sync}");
            undo(&mut ws, &id);
            apply_in(&mut ws, Frame, json!({"activeColorMode": "light"}), true);
            assert_eq!(json!(saved_references(&ws)), kept, "sync {sync}");
        }
    }

    #[test]
    fn undo_gives_back_the_colors_of_the_profile_and_not_the_ones_of_the_document() {
        use ThemeScope::{Frame, Library};
        // The colors that the profile comes with, and the ones of another base.
        for (light, dark) in [("#18181B", "#FAFAFA"), ("#171717", "#FAFAFA")] {
            for place in ["library", "own collections"] {
                let start = || {
                    let (parent, mut ws, id, _) = designer_after_choices(place, true);
                    let doc = ws.documents.iter_mut().find(|d| d.id == id).unwrap();
                    let own = doc.variables.iter_mut().find(|v| v.name == "color/primary").unwrap();
                    own.mode_values.values_mut().for_each(|value| *value = json!("#FF0000"));
                    let mut next = ws.design_systems.clone();
                    let mut tokens = next.active_mut().reference_tokens.iter_mut();
                    let token = tokens.find(|t| t.css_var == "--primary").unwrap();
                    token.mode_values = [("Light", light), ("Dark", dark)].map(|(k, v)| (k.into(), v.into())).into();
                    crate::commit_design_systems(&mut ws, next).unwrap();
                    (parent, ws, id)
                };
                // What a sync that says nothing about the color writes, in the code and in the profile.
                let synced = |ws: &mut WorkspaceState, view, ring: &str| {
                    apply_in(ws, view, json!({"css": format!(":root {{ --ring: {ring}; }}")}), true);
                    let css = theme_css(ws);
                    let primary: Vec<_> = css.lines().map(str::trim).filter(|l| l.starts_with("--primary:")).collect();
                    (primary.join(" "), saved_reference(ws, "--primary"))
                };
                for views in [[Library, Frame], [Frame, Library]] {
                    let both = |ws: &mut WorkspaceState| {
                        [synced(ws, views[0], "#AABBCC"), synced(ws, views[1], "#CCBBAA")]
                    };
                    let (_parent, mut control, _) = start();
                    let kept = references(&control);
                    let expected = both(&mut control);
                    if place == "own collections" {
                        let at = views.iter().position(|view| *view == Library).unwrap();
                        assert_eq!(expected[at].0, format!("--primary: {light}; --primary: {dark};"));
                    }
                    for sync in [true, false] {
                        let case = format!("{light} · {place} · {views:?} · sync {sync}");
                        let (_parent, mut ws, id) = start();
                        let theme = json!({"css": ":root { --primary: #123456; } .dark { --primary: #654321; }"});
                        apply_in(&mut ws, Frame, theme, sync);
                        let themed = references(&ws);
                        for _ in 0..2 {
                            undo(&mut ws, &id);
                            assert_eq!(references(&ws), kept, "{case}");
                            assert_eq!(open_in(&ws, Frame)["lightTokens"]["--primary"], "#FF0000", "{case}");
                            redo(&mut ws, &id);
                            assert_eq!(references(&ws), themed, "{case}");
                        }
                        undo(&mut ws, &id);
                        assert_eq!(both(&mut ws), expected, "{case}");
                    }
                }
            }
        }
    }

    #[test]
    fn redo_never_creates_a_reference_without_its_value() {
        use ThemeScope::Frame;
        let (_parent, mut ws) = project_without_a_library(true);
        let id = ws.documents[0].id.clone();
        apply_in(&mut ws, Frame, json!({"radius": "0.75rem", "radiusSource": "custom", "font": "Arial"}), false);
        let find = |ws: &WorkspaceState, name: &str| {
            ws.active_ds().reference_tokens.iter().find(|t| t.css_var == name).cloned()
        };
        let font = find(&ws, "--font-sans").unwrap();
        undo(&mut ws, &id);
        // The radius came with the profile and the font did not. Now the profile has neither.
        assert!(find(&ws, "--radius").unwrap().mode_values.is_empty());
        assert!(find(&ws, "--font-sans").is_none());
        ws.design_systems.active_mut().reference_tokens.retain(|t| t.css_var != "--radius");
        redo(&mut ws, &id);
        assert_eq!(json!(find(&ws, "--font-sans")), json!(font));
        assert_eq!(json!(find(&ws, "--radius")), json!(null));
        assert!(ws.active_ds().reference_tokens.iter().all(|t| !t.value.is_empty()));
    }

    #[test]
    fn undo_gives_back_the_style_that_waits_for_the_code() {
        use ThemeScope::{Frame, Library};
        let (_parent, mut ws) = project_without_a_library(true);
        let id = ws.documents[0].id.clone();
        apply_in(&mut ws, Library, json!({"style": "maia"}), false);
        assert_eq!(open_in(&ws, Library)["style"], "Maia");
        apply_in(&mut ws, Frame, json!({"style": "nova", "font": "Arial"}), false);
        let style = |ws: &WorkspaceState| [Frame, Library].map(|scope| open_in(ws, scope)["style"].clone());
        let themed = style(&ws);
        for _ in 0..2 {
            undo(&mut ws, &id);
            assert_eq!(style(&ws), ["Maia", "Maia"]);
            redo(&mut ws, &id);
            assert_eq!(style(&ws), themed);
        }
        undo(&mut ws, &id);
        apply_in(&mut ws, Library, color("#123456"), true);
        assert_eq!(ws.detected_shadcn.as_ref().unwrap().style.as_deref(), Some("radix-maia"));

        // Another style that the code received after the theme is the last choice.
        for (later, expected) in [("nova", "Maia"), ("luma", "Luma")] {
            let (_parent, mut ws) = project_without_a_library(true);
            let id = ws.documents[0].id.clone();
            apply_in(&mut ws, Library, json!({"style": "maia"}), false);
            apply_in(&mut ws, Frame, json!({"style": "nova", "font": "Arial"}), false);
            apply_in(&mut ws, Library, json!({"style": later}), true);
            undo(&mut ws, &id);
            assert_eq!(open_in(&ws, Library)["style"], expected, "{later}");
        }
    }

    #[test]
    fn undo_only_takes_away_what_the_theme_created() {
        use ThemeScope::{Frame, Library};
        let radius = |value: &str| json!({"style": "vega", "radius": value, "radiusSource": "custom", "font": "Arial"});
        let names = |all: &Value| -> Vec<Value> { all.as_array().unwrap().iter().map(|v| v["cssVar"].clone()).collect() };
        for sync in [true, false] {
            let (_parent, mut ws) = project_without_a_library(true);
            let id = ws.documents[0].id.clone();
            let kept = references(&ws);
            assert!(!names(&kept).contains(&json!("--font-sans")));
            apply_in(&mut ws, Frame, radius("0.75rem"), sync);
            assert!(names(&references(&ws)).contains(&json!("--font-sans")));
            undo(&mut ws, &id);
            assert_eq!(references(&ws), kept, "sync {sync}");
            let review = apply_in(&mut ws, Library, color("#123456"), true).code_review;
            let review = serde_json::to_string(&review).unwrap();
            assert_eq!(review.contains("--font-sans · Atual → Removido"), sync, "{review}");
            assert_eq!(names(&json!(saved_references(&ws))), names(&kept), "sync {sync}");
            // The same theme again finds nothing that changed outside.
            apply_in(&mut ws, Library, radius("0.25rem"), true);
            assert_eq!(json!(saved_references(&ws)), references(&ws), "sync {sync}");
        }

        // The file has the first of two themes, and both are undone before the next sync.
        let (_parent, mut ws) = project_without_a_library(true);
        let id = ws.documents[0].id.clone();
        let kept = references(&ws);
        apply_in(&mut ws, Frame, radius("0.75rem"), true);
        apply_in(&mut ws, Frame, json!({"font": "Georgia"}), false);
        undo(&mut ws, &id);
        undo(&mut ws, &id);
        assert_eq!(references(&ws), kept);
        apply_in(&mut ws, Library, color("#123456"), true);
        assert_eq!(names(&json!(saved_references(&ws))), names(&kept));

        // A style chosen later is in the reference that the theme created.
        let (_parent, mut ws) = project_without_a_library(true);
        let id = ws.documents[0].id.clone();
        apply_in(&mut ws, Frame, radius("0.75rem"), true);
        apply_in(&mut ws, Library, json!({"style": "nova", "font": "Arial"}), true);
        undo(&mut ws, &id);
        apply_in(&mut ws, Library, color("#123456"), true);
        assert_eq!(saved_reference(&ws, "--font-sans")["modeValues"], json!({"Nova": "Arial"}));

        // And what someone else wrote in it is never deleted, even a field that Braid does not know.
        for (field, value) in [("modeValues", json!({"Vega": "Arial", "Nova": "Georgia"})), ("note", json!("Marca"))] {
            let (_parent, mut ws) = project_without_a_library(true);
            let id = ws.documents[0].id.clone();
            apply_in(&mut ws, Frame, radius("0.75rem"), true);
            undo(&mut ws, &id);
            let path = ws.target_repo_path.as_ref().unwrap().join(crate::design_systems::PROFILES_FILE);
            let mut outside: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            let mut profiles = outside["profiles"].as_array_mut().unwrap().iter_mut();
            let tokens = &mut profiles.find(|p| p["id"] == "shadcn-ui").unwrap()["referenceTokens"];
            let font = tokens.as_array_mut().unwrap().iter_mut().find(|v| v["cssVar"] == "--font-sans").unwrap();
            assert_eq!(font["modeValues"], json!({"Vega": "Arial"}));
            font[field] = value;
            let raw = outside.to_string();
            std::fs::write(&path, &raw).unwrap();
            let ctx = open_in(&ws, Library);
            let input: ShadcnThemeInput = serde_json::from_value(json!({
                "scope": Library, "sourceRevision": ctx["sourceRevision"], "syncToCode": true,
                "edits": ["css"], "css": ":root { --primary: #123456; }",
            })).unwrap();
            let review = serde_json::to_value(preview_theme(&ws, &input).unwrap().code_review).unwrap();
            assert_eq!(review["compatible"], false, "{field}");
            assert!(review["warnings"][0].as_str().unwrap().contains("Reabra o projeto"), "{review}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), raw, "{field}");
        }
    }

    #[test]
    fn undo_reaches_the_profile_that_received_the_theme() {
        let (_parent, mut ws, id, _) = designer_after_choices("library", true);
        let kept = references(&ws);
        apply_in(&mut ws, ThemeScope::Frame, json!({"radius": "0.75rem", "radiusSource": "custom"}), false);
        let themed = references(&ws);
        ws.design_systems.set_active("shadcn-base-ui").unwrap();
        let other = references(&ws);
        undo(&mut ws, &id);
        assert_eq!(references(&ws), other);
        ws.design_systems.set_active("shadcn-ui").unwrap();
        assert_eq!(references(&ws), kept);
        redo(&mut ws, &id);
        assert_eq!(references(&ws), themed);
        // The history of another project says nothing about this profile.
        ws.target_repo_path = None;
        undo(&mut ws, &id);
        assert_eq!(references(&ws), themed);
    }

    #[test]
    fn saves_only_clean_files_of_the_project() {
        let disk = |ws: &WorkspaceState, index: usize| {
            std::fs::read(ws.documents[index].file_path.as_ref().unwrap()).unwrap()
        };
        let dirty = |ws: &WorkspaceState, index: usize| {
            ws.history.by_doc.get(&ws.documents[index].id).is_some_and(|h| h.dirty)
        };
        let (_parent, mut ws) = developer_project();
        let library = position(&ws, DocumentRole::DesignSystem);
        let screen = position(&ws, DocumentRole::Screen);
        // The first change also recalculates the background of the screen, read with less precision.
        let files = apply_and_save(&mut ws, json!({"css": ":root { --chart-1: #654321; }"}));
        assert_eq!(files.saved, ["Biblioteca.ds.fig", "Telas.fig"]);
        // From here on a chart color reaches no layer of a blank screen. A style changes its mode.
        let screen_before = disk(&ws, screen);
        let files = apply_and_save(&mut ws, json!({"css": ":root { --chart-1: #123456; }"}));
        assert_eq!(files.saved, ["Biblioteca.ds.fig"]);
        assert!(files.pending.is_empty(), "{files:?}");
        assert!(!dirty(&ws, library));
        assert!(disk(&ws, screen) == screen_before);
        let (saved, _) = crate::figma::parser::parse_fig_file_with_archive(
            Path::new(ws.documents[library].file_path.as_ref().unwrap()),
            DocumentRole::DesignSystem,
        )
        .unwrap();
        let chart = saved.variables.iter().find(|v| v.name == "color/chart-1").unwrap();
        assert_eq!(chart.mode_values["10:11"], "#123456");
        let files = apply_and_save(&mut ws, json!({"style": "nova"}));
        assert_eq!(files.saved, ["Telas.fig"]);
        assert!(!dirty(&ws, screen));
        // Undo still works, and becomes the pending change of the person.
        let id = ws.documents[screen].id.clone();
        crate::editor::library::undo_in_workspace(&mut ws.documents, &mut ws.history, &id).unwrap();
        assert!(dirty(&ws, screen));

        for (case, reason) in [
            ("changed before", PendingReason::Unsaved),
            ("changed before and on disk", PendingReason::ChangedOnDisk),
            ("outside", PendingReason::NoFile),
            ("link", PendingReason::NoFile),
            ("deleted", PendingReason::NoFile),
            ("never saved", PendingReason::NoFile),
        ] {
            let (_parent, mut ws) = developer_project();
            let outside = tempfile::tempdir().unwrap();
            let path = std::path::PathBuf::from(ws.documents[library].file_path.clone().unwrap());
            let other = outside.path().join("Biblioteca.ds.fig");
            match case {
                "changed before" | "changed before and on disk" => {
                    let id = ws.documents[library].id.clone();
                    ws.history.get_or_create(&id).dirty = true;
                    if case.ends_with("on disk") {
                        std::fs::write(&path, b"another program").unwrap();
                    }
                }
                "deleted" => std::fs::remove_file(&path).unwrap(),
                "outside" => {
                    std::fs::rename(&path, &other).unwrap();
                    ws.documents[library].file_path = Some(other.to_string_lossy().into());
                }
                "link" => {
                    #[cfg(unix)]
                    {
                        std::fs::rename(&path, &other).unwrap();
                        std::os::unix::fs::symlink(&other, &path).unwrap();
                    }
                }
                _ => ws.documents[library].file_path = None,
            }
            let bytes = |ws: &WorkspaceState| {
                ws.documents[library].file_path.as_ref().and_then(|path| std::fs::read(path).ok())
            };
            let before = bytes(&ws);
            let files = apply_and_save(&mut ws, json!({"css": ":root { --chart-1: #123456; }", "style": "nova"}));
            assert_eq!(files.pending, [pending(reason)], "{case}");
            assert_eq!(files.saved, ["Telas.fig"], "{case}");
            assert!(bytes(&ws) == before, "{case}");
            assert!(dirty(&ws, library), "{case}");
            assert!(!dirty(&ws, screen), "{case}");
        }
    }

    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    #[cfg(unix)]
    #[test]
    fn a_file_that_changes_while_the_theme_is_applied_is_never_overwritten() {
        for (case, reason) in [
            ("written", PendingReason::ChangedOnDisk),
            ("replaced by a link", PendingReason::NoFile),
            ("removed", PendingReason::NoFile),
        ] {
            let (_parent, mut ws) = developer_project();
            let library = position(&ws, DocumentRole::DesignSystem);
            let path = PathBuf::from(ws.documents[library].file_path.clone().unwrap());
            let outside = tempfile::tempdir().unwrap();
            let other = outside.path().join("Biblioteca.ds.fig");
            let original = std::fs::read(&path).unwrap();

            let input = library_input(&ws, json!({"css": ":root { --chart-1: #123456; }"}));
            let review = preview_theme(&ws, &input).unwrap().review_id;
            let plan = reviewed_plan(&ws, &input, &review).unwrap();
            let changed = savable_files(&ws, &plan);
            assert!(changed.iter().all(|(_, file)| file.is_ok()));
            publish_theme(&mut ws, plan).unwrap();
            match case {
                "written" => std::fs::write(&path, b"another program").unwrap(),
                "removed" => std::fs::remove_file(&path).unwrap(),
                _ => {
                    // The same content, so only the path tells them apart.
                    std::fs::rename(&path, &other).unwrap();
                    std::os::unix::fs::symlink(&other, &path).unwrap();
                }
            }
            let files = save_files(&mut ws, changed);
            assert_eq!(files.pending, [pending(reason)], "{case}");
            assert_eq!(files.saved, ["Telas.fig"], "{case}");
            assert!(ws.history.by_doc[&ws.documents[library].id].dirty, "{case}");
            match case {
                "written" => assert!(std::fs::read(&path).unwrap() == b"another program"),
                "removed" => assert!(!path.exists()),
                _ => {
                    assert!(path.is_symlink());
                    assert!(std::fs::read(&other).unwrap() == original);
                }
            }
        }
    }

    #[test]
    fn an_automatic_save_keeps_the_last_thumbnail() {
        use base64::Engine as _;
        use std::io::Read as _;
        let picture = base64::engine::general_purpose::STANDARD.decode(PNG).unwrap();
        let thumbnail = |path: &Path| {
            let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
            let mut bytes = Vec::new();
            zip.by_name("thumbnail.png").unwrap().read_to_end(&mut bytes).unwrap();
            bytes
        };
        for archive in [true, false] {
            let (_parent, mut ws) = developer_project();
            let library = position(&ws, DocumentRole::DesignSystem);
            let path = PathBuf::from(ws.documents[library].file_path.clone().unwrap());
            if !archive {
                ws.raw_archives.remove(&ws.documents[library].id);
            }
            crate::workspace::save_document(&mut ws, library, &path, Some(PNG)).unwrap();
            assert!(thumbnail(&path) == picture);
            for color in ["#111111", "#222222"] {
                let edit = json!({"css": format!(":root {{ --chart-1: {color}; }}")});
                assert!(apply_and_save(&mut ws, edit).pending.is_empty(), "archive {archive}");
                assert!(thumbnail(&path) == picture, "archive {archive}");
            }
        }
    }

    #[test]
    fn a_file_that_changed_on_disk_is_never_overwritten() {
        let color = |value: &str| json!({"css": format!(":root {{ --chart-1: {value}; }}")});
        let (_parent, mut ws) = developer_project();
        let library = position(&ws, DocumentRole::DesignSystem);
        let path = std::path::PathBuf::from(ws.documents[library].file_path.clone().unwrap());
        let original = std::fs::read(&path).unwrap();
        // The saves of this session are not a change from outside, with or without a thumbnail.
        assert_eq!(apply_and_save(&mut ws, color("#111111")).saved, ["Biblioteca.ds.fig", "Telas.fig"]);
        assert_eq!(apply_and_save(&mut ws, color("#222222")).saved, ["Biblioteca.ds.fig"]);
        crate::workspace::save_document(&mut ws, library, &path, Some(PNG)).unwrap();
        assert_eq!(apply_and_save(&mut ws, color("#333333")).saved, ["Biblioteca.ds.fig"]);

        // Another program, or git, brought back an earlier version of the same file.
        for bytes in [original.as_slice(), b"not a figma file"] {
            std::fs::write(&path, bytes).unwrap();
            let files = apply_and_save(&mut ws, color("#444444"));
            assert_eq!(files.pending, [pending(PendingReason::ChangedOnDisk)]);
            assert!(files.saved.is_empty());
            assert!(std::fs::read(&path).unwrap() == bytes);
            let id = ws.documents[library].id.clone();
            crate::editor::library::undo_in_workspace(&mut ws.documents, &mut ws.history, &id).unwrap();
            ws.history.get_or_create(&id).mark_saved();
        }
        // A deleted file does not come back without being asked for.
        std::fs::remove_file(&path).unwrap();
        assert_eq!(apply_and_save(&mut ws, color("#555555")).pending, [pending(PendingReason::NoFile)]);
        assert!(!path.exists());

        // A library without a source file writes the variables that the theme creates in it.
        let (_parent, mut ws) = developer_project();
        let source = ws.documents[library].clone();
        let mut fresh = create_blank_document("Nova.ds.fig".into(), DocumentRole::DesignSystem, None);
        fresh.variable_collections = source.variable_collections;
        fresh.variables = source.variables;
        fresh.variable_collections.retain(|c| c.name == "Theme");
        fresh.variables.retain(|v| fresh.variable_collections.iter().any(|c| c.id == v.collection_id));
        ws.documents[library] = fresh;
        let path = ws.target_repo_path.as_ref().unwrap().join("Nova.ds.fig");
        crate::workspace::save_document(&mut ws, library, &path, None).unwrap();
        for value in ["#111111", "#222222"] {
            let mut edit = color(value);
            edit["style"] = json!("nova");
            edit["radius"] = json!("12px");
            let files = apply_and_save(&mut ws, edit);
            assert!(files.pending.is_empty(), "{files:?}");
            assert_eq!(files.saved[0], "Nova.ds.fig");
        }
        assert_eq!(ws.documents[library].variable_collections.len(), 2);

        // The same holds for a file that this session has only opened.
        let (_parent, mut ws) = developer_project();
        let path = std::path::PathBuf::from(ws.documents[library].file_path.clone().unwrap());
        let mut edited = ws.documents[library].clone();
        edited.pages[0].name = "Edited in another program".into();
        let id = edited.pages[0].id.clone();
        let bytes = crate::figma::roundtrip::serialize_document_to_fig_bytes(
            &edited,
            ws.raw_archives.get(&edited.id),
            &[id].into(),
            &Default::default(),
        )
        .unwrap();
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(
            apply_and_save(&mut ws, color("#666666")).pending,
            [pending(PendingReason::ChangedOnDisk)]
        );
        assert!(std::fs::read(&path).unwrap() == bytes);
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_save_does_not_undo_the_theme() {
        use std::os::unix::fs::PermissionsExt;
        let (_parent, mut ws) = developer_project();
        let root = ws.target_repo_path.clone().unwrap();
        let library = position(&ws, DocumentRole::DesignSystem);
        let path = ws.documents[library].file_path.clone().unwrap();
        let before = std::fs::read(&path).unwrap();
        let lock = |mode| std::fs::set_permissions(&root, std::fs::Permissions::from_mode(mode)).unwrap();
        let not_written = ["Biblioteca.ds.fig", "Telas.fig"]
            .map(|name| PendingFile { name: name.into(), reason: PendingReason::NotWritten });
        let input = library_input(&ws, json!({"css": ":root { --chart-1: #123456; }"}));
        let review = preview_theme(&ws, &input).unwrap().review_id;
        lock(0o555);
        let result = apply_and_save_theme(&mut ws, &input, &review);
        lock(0o755);
        let (preview, _, files) = result.unwrap();
        assert_eq!(files.pending, not_written);
        assert!(files.saved.is_empty());
        assert!(!preview.changes.is_empty());
        assert!(std::fs::read(&path).unwrap() == before);
        let doc = &ws.documents[library];
        assert!(ws.history.by_doc[&doc.id].dirty);
        let ctx = theme_context(&ws, None, None).unwrap();
        assert_eq!(ctx.light_tokens["--chart-1"], "#123456");

        // The code goes to folders that still accept it. Both results are told.
        let (_parent, mut ws) = developer_project();
        let root = ws.target_repo_path.clone().unwrap();
        let path = ws.documents[library].file_path.clone().unwrap();
        let before = std::fs::read(&path).unwrap();
        let lock = |mode| std::fs::set_permissions(&root, std::fs::Permissions::from_mode(mode)).unwrap();
        let mut input = library_input(&ws, json!({"css": ":root { --chart-1: #123456; }"}));
        input.sync_to_code = true;
        let review = preview_theme(&ws, &input).unwrap().review_id;
        lock(0o555);
        let result = apply_and_save_theme(&mut ws, &input, &review);
        lock(0o755);
        let (_, synced, files) = result.unwrap();
        assert_eq!(synced, [crate::design_systems::PROFILES_FILE, "src/styles/theme.css"]);
        assert_eq!(files.pending, not_written);
        assert!(files.saved.is_empty());
        assert!(theme_css(&ws).contains("--chart-1: #123456;"));
        assert!(std::fs::read(&path).unwrap() == before);
        assert!(ws.history.by_doc[&ws.documents[library].id].dirty);
    }
}
