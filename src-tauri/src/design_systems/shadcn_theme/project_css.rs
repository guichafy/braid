//! Reads the colors and the radius that a repository already has in its CSS. It is not a complete CSS
//! parser: a value it does not understand keeps the default and is reported, and only values that
//! `Color::parse` accepts leave this file.
use super::{known_semantic_vars, parse_radius_px};
use crate::acp::files::scoped_entry;
use crate::design_systems::registry::DetectedShadcnConfig;
use crate::dev_server::read_up_to;
use crate::workspace::web_app::color::Color;
use std::collections::HashMap;
use std::fmt::Write;
use std::path::{Component, Path, PathBuf};

/// Of each file, the same limit as an imported theme.
const MAX_CSS_BYTES: u64 = 256 * 1024;
const MAX_IMPORTS: usize = 16;
/// Variables replaced in one value. It also ends a cycle.
const MAX_STEPS: usize = 8;
const MAX_VALUE_BYTES: usize = 1024;

/// The theme of a project, ready for the theme engine.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProjectTheme {
    /// `:root` and `.dark`, both complete and without variables.
    pub css: String,
    pub radius: Option<String>,
    /// Names the project declares with a value that is not understood.
    pub skipped: Vec<String>,
}

/// `None` when the CSS is missing or has no color that can be used.
pub(crate) fn read_project_theme(root: &Path, config: &DetectedShadcnConfig) -> Option<ProjectTheme> {
    let root = root.canonicalize().ok()?;
    let path = scoped_entry(&root, config.tailwind_css.as_deref()?).ok()?;
    let css = read_css(&path)?;
    let folder = path.parent()?.strip_prefix(&root).ok()?;

    let mut modes = Modes::default();
    // Imports come before the rules of the file. The ones that are missing are packages.
    for (imported, layered) in pieces(&css).into_iter().filter_map(imported_file).take(MAX_IMPORTS) {
        let css = inside(folder, imported)
            .and_then(|path| scoped_entry(&root, path.to_str()?).ok())
            .and_then(|path| read_css(&path));
        if let Some(css) = css {
            modes.read(&css, layered);
        }
    }
    modes.read(&css, false);
    modes.into_theme()
}

fn read_css(path: &Path) -> Option<String> {
    let css = read_up_to(path, MAX_CSS_BYTES).ok()??;
    Some(without_comments(&css.trim_start_matches('\u{feff}').replace("\r\n", "\n")))
}

/// The relative `.css` file of an `@import` that always applies, and whether it goes to `@layer base`.
/// Conditions work like `@media`.
fn imported_file<'a>((statement, block): (&'a str, Option<&str>)) -> Option<(&'a str, bool)> {
    let (rule, rest) = statement.split_at_checked("@import".len())?;
    if block.is_some() || !rule.eq_ignore_ascii_case("@import") {
        return None;
    }
    let rest = rest.trim_start();
    let (source, conditions) = match rest.get(..4) {
        Some(start) if start.eq_ignore_ascii_case("url(") => rest[4..].split_once(')')?,
        _ => {
            let quote = rest.chars().next().filter(|first| "\"'".contains(*first))?;
            rest[1..].split_once(quote)?
        }
    };
    let path = source.trim().trim_matches(['"', '\'']);
    let layered = match plain(conditions).as_str() {
        "" => false,
        "layer(base)" => true,
        _ => return None,
    };
    (path.ends_with(".css") && !path.contains(':')).then_some((path, layered))
}

/// `path` from `folder`, without `..`, which the scope of the repository refuses. `None` when it
/// leaves the repository.
fn inside(folder: &Path, path: &str) -> Option<PathBuf> {
    let mut inside = folder.to_owned();
    for part in Path::new(path).components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) => inside.push(name),
            Component::ParentDir if inside.pop() => {}
            _ => return None,
        }
    }
    Some(inside)
}

/// How strong each rule is in a mode. Among rules of the same strength, the last one wins.
const ROOT: u8 = 0;
const DARK: u8 = 1;
/// What an export of Figmify writes for the page as it is, over the colors of the design.
const PAGE: u8 = 2;
/// Any rule outside layers wins over all the ones in `@layer base`.
const OUTSIDE_LAYERS: u8 = 3;

/// The strength and the value of each variable.
type Variables = HashMap<String, (u8, String)>;

/// What `<html>` has in each mode. It matches `:root` in both, so a variable that only `.dark`
/// changes also changes what `:root` derives from it.
#[derive(Default)]
struct Modes {
    light: Variables,
    dark: Variables,
}

impl Modes {
    fn read(&mut self, css: &str, layered: bool) {
        for (prelude, block) in pieces(css) {
            let Some(block) = block else { continue };
            if plain(prelude) == "@layer base" {
                for (selectors, block) in pieces(block) {
                    self.rule(selectors, block.unwrap_or_default(), true);
                }
            } else {
                self.rule(prelude, block, layered);
            }
        }
    }

    fn rule(&mut self, selectors: &str, block: &str, layered: bool) {
        let (mut light, mut dark) = (None, None);
        let mut depth = 0;
        // A comma inside `:not()` does not separate selectors.
        for selector in selectors.split(|c| {
            depth += i32::from(c == '(') - i32::from(c == ')');
            c == ',' && depth == 0
        }) {
            let matched = match plain(selector).replace(['"', '\''], "").as_str() {
                ":root" => (Some(ROOT), Some(ROOT)),
                ".dark" | ":root.dark" | "[data-theme=dark]" => (None, Some(DARK)),
                ":root:not(.dark):not([data-theme])" => (Some(PAGE), None),
                ":root.dark:not([data-theme])" => (None, Some(PAGE)),
                _ => continue,
            };
            (light, dark) = (light.max(matched.0), dark.max(matched.1));
        }
        if light.is_none() && dark.is_none() {
            return;
        }
        let layer = if layered { 0 } else { OUTSIDE_LAYERS };
        for (declaration, block) in pieces(block) {
            let Some((name, value)) = declaration.split_once(':') else { continue };
            if block.is_some() || !name.starts_with("--") {
                continue;
            }
            let name = name.trim_end();
            for (strength, mode) in [(light, &mut self.light), (dark, &mut self.dark)] {
                let Some(strength) = strength.map(|strength| strength + layer) else { continue };
                if mode.get(name).is_none_or(|(current, _)| *current <= strength) {
                    mode.insert(name.to_owned(), (strength, plain(value)));
                }
            }
        }
    }

    fn into_theme(self) -> Option<ProjectTheme> {
        let mut css = String::new();
        let mut unread = Vec::new();
        let mut colors = 0;
        for (selector, mode) in [(":root", &self.light), (".dark", &self.dark)] {
            let _ = writeln!(css, "{selector} {{");
            for name in known_semantic_vars() {
                if !mode.contains_key(name) {
                    continue;
                }
                match resolve(name, mode).map(with_function).filter(|value| Color::parse(value).is_some()) {
                    Some(value) => {
                        let _ = writeln!(css, "  {name}: {value};");
                        colors += 1;
                    }
                    None => unread.push(name),
                }
            }
            css.push_str("}\n");
        }
        if colors == 0 {
            return None;
        }

        let mut skipped: Vec<String> =
            known_semantic_vars().into_iter().filter(|name| unread.contains(name)).map(Into::into).collect();
        // The base has one radius, and an export for a dark page may only have it there.
        let mode = if self.light.contains_key("--radius") { &self.light } else { &self.dark };
        let radius = resolve("--radius", mode).filter(|value| parse_radius_px(value).is_some());
        if radius.is_none() && mode.contains_key("--radius") {
            skipped.push("--radius".into());
        }
        Some(ProjectTheme { css, radius, skipped })
    }
}

/// The value of `name` with every `var()` replaced.
fn resolve(name: &str, variables: &Variables) -> Option<String> {
    let mut value = variables.get(name)?.1.clone();
    for step in 0..=MAX_STEPS {
        if value.len() > MAX_VALUE_BYTES {
            return None;
        }
        let Some(start) = value.find("var(") else { return Some(value) };
        if step == MAX_STEPS {
            break;
        }
        let inside = start + "var(".len();
        let (mut depth, mut comma, mut end) = (0, None, None);
        for (at, byte) in value.bytes().enumerate().skip(inside) {
            match byte {
                b'(' => depth += 1,
                b')' if depth == 0 => {
                    end = Some(at);
                    break;
                }
                b')' => depth -= 1,
                b',' if depth == 0 && comma.is_none() => comma = Some(at),
                _ => {}
            }
        }
        let end = end?;
        let name = value[inside..comma.unwrap_or(end)].trim();
        let fallback = comma.map(|comma| value[comma + 1..end].trim());
        let replacement = variables.get(name).map(|(_, value)| value.as_str()).or(fallback)?.to_owned();
        value.replace_range(start..=end, &replacement);
    }
    None
}

/// Projects of Tailwind CSS v3 keep only the channels of `hsl()`. Channels of `rgb()` and `oklch()`
/// have no function either, so only the percentages tell that a value is `hsl()`.
fn with_function(value: String) -> String {
    let channels: Vec<&str> = value.split('/').next().unwrap_or_default().split_whitespace().collect();
    match channels[..] {
        [_, saturation, lightness]
            if !value.contains('(') && saturation.ends_with('%') && lightness.ends_with('%') =>
        {
            format!("hsl({value})")
        }
        _ => value,
    }
}

/// One space between the words, which is what `Color::parse` accepts.
fn plain(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn without_comments(css: &str) -> String {
    let mut clean = String::with_capacity(css.len());
    let (mut at, mut kept) = (0, 0);
    while at < css.len() {
        if css.as_bytes()[at..].starts_with(b"/*") {
            clean.push_str(&css[kept..at]);
            clean.push(' ');
            at = css[at + 2..].find("*/").map_or(css.len(), |end| at + 2 + end + 2);
            kept = at;
        } else {
            at = after_token(css.as_bytes(), at);
        }
    }
    clean.push_str(&css[kept..]);
    clean
}

/// The statements (`text;`) and blocks (`text { block }`) at the first level of `css`, without
/// comments. Like in a browser, the end of the file closes what is open.
fn pieces(css: &str) -> Vec<(&str, Option<&str>)> {
    let bytes = css.as_bytes();
    let mut pieces = Vec::new();
    let mut open = Vec::new();
    let (mut start, mut block, mut at) = (0, None, 0);
    while at < bytes.len() {
        let byte = bytes[at];
        match byte {
            b'(' => open.push(b')'),
            b'[' => open.push(b']'),
            b'{' => {
                if open.is_empty() {
                    block = Some(at);
                }
                open.push(b'}');
            }
            b';' if open.is_empty() => {
                pieces.push((css[start..at].trim(), None));
                start = at + 1;
            }
            _ if open.last() == Some(&byte) => {
                open.pop();
                if let (true, Some(from)) = (open.is_empty(), block) {
                    pieces.push((css[start..from].trim(), Some(&css[from + 1..at])));
                    (start, block) = (at + 1, None);
                }
            }
            _ => {}
        }
        at = after_token(bytes, at);
    }
    pieces.push(match block {
        Some(from) => (css[start..from].trim(), Some(&css[from + 1..])),
        None => (css[start..].trim(), None),
    });
    pieces
}

/// Where what starts at `at` ends. Strings, `url()` without quotes and escapes may have punctuation
/// that means nothing there. An escape can end inside a character, so cut the text only at ASCII.
fn after_token(css: &[u8], at: usize) -> usize {
    let url = |at: usize| {
        let word = css[..at].last().is_some_and(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(byte));
        let quoted = css[at + 4..].iter().find(|byte| !byte.is_ascii_whitespace());
        !word && !quoted.is_some_and(|byte| b"\"'".contains(byte))
    };
    match css[at] {
        b'\\' => (at + 2).min(css.len()),
        quote @ (b'"' | b'\'') => closed(css, at + 1, |byte| byte == quote || byte == b'\n'),
        b'u' | b'U' if css[at..].len() >= 4 && css[at..at + 4].eq_ignore_ascii_case(b"url(") && url(at) => {
            closed(css, at + 4, |byte| byte == b')')
        }
        _ => at + 1,
    }
}

/// After the first byte from `at` that ends the token.
fn closed(css: &[u8], mut at: usize, ends: impl Fn(u8) -> bool) -> usize {
    while at < css.len() {
        match css[at] {
            b'\\' => at += 2,
            byte if ends(byte) => return at + 1,
            _ => at += 1,
        }
    }
    css.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design_systems::registry::detect_shadcn_components_json;
    use crate::design_systems::{DesignSystemProfile, DesignSystemStore};
    use crate::workspace::project::{ProjectRequest, Source};
    use crate::workspace::web_app::THEME_FILE;
    use crate::workspace::web_app::color::Color;
    use std::fs;

    fn config(css: &str) -> DetectedShadcnConfig {
        serde_json::from_value(serde_json::json!({ "uiAlias": "@/components/ui", "registries": [], "tailwindCss": css })).unwrap()
    }

    /// The theme of a project with `src/index.css` and the colors file that it imports.
    fn theme_of(css: &str, colors: &str) -> Option<ProjectTheme> {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/index.css"), css).unwrap();
        fs::write(dir.path().join("src/cores.css"), colors).unwrap();
        read_project_theme(dir.path(), &config("src/index.css"))
    }

    /// The value of a name in each mode.
    fn values<'a>(theme: &'a ProjectTheme, name: &str) -> [Option<&'a str>; 2] {
        let (light, dark) = theme.css.split_once(".dark").unwrap();
        let start = format!("  {name}: ");
        [light, dark].map(|mode| mode.lines().find_map(|line| line.strip_prefix(&start)?.strip_suffix(';')))
    }

    #[test]
    fn reads_the_css_of_a_real_project() {
        let theme = theme_of(r#"
@import "tailwindcss";
@import "./cores.css";
@layer base { :root { --background: 0 0% 100%; --primary: var(--marca); --radius: 0.5rem; --ring: color-mix(in oklab, red, blue); }
              * { border-color: var(--border); } }
.dark { --background: oklch(0.145 0 0); }"#, ":root { --marca: #123456; }").unwrap();
        let (light, dark) = theme.css.split_once(".dark").unwrap();
        assert!(light.contains("--background: hsl(0 0% 100%)") && dark.contains("oklch(0.145 0 0)"));
        assert!(light.contains("--primary: #123456") && dark.contains("--primary: #123456"));
        assert_eq!(theme.radius.as_deref(), Some("0.5rem"));
        assert_eq!(theme.skipped, ["--ring"]);
    }

    #[test]
    fn dark_can_change_only_the_raw_variable() {
        let theme = theme_of(
            ":root { --primary: var(--marca); --card: #FFF; } .dark { --marca: #abcdef; }",
            "",
        );
        assert_eq!(theme.as_ref().map(|theme| values(theme, "--primary")), Some([None, Some("#abcdef")]));
        let theme = theme_of(
            "@import './cores.css'; :root { --primary: var(--marca); } .dark { --marca: #abcdef; }",
            ":root { --marca: #123456; }",
        ).unwrap();
        assert_eq!(values(&theme, "--primary"), [Some("#123456"), Some("#abcdef")]);
        assert!(theme.skipped.is_empty());
    }

    #[test]
    fn reads_the_app_that_figmify_writes() {
        let store = DesignSystemStore::with_builtin_presets();
        for profile_id in ["shadcn-ui", "shadcn-base-ui"] {
            let parent = tempfile::tempdir().unwrap();
            let ws = ProjectRequest::Create {
                parent: parent.path().into(),
                name: "app".into(),
                profile_id: profile_id.into(),
                source: Source::Code,
            }.load(&store).unwrap();
            let root = ws.target_repo_path.as_deref().unwrap();
            let theme = read_project_theme(root, &detect_shadcn_components_json(root).unwrap()).unwrap();
            let primary = values(&theme, "--primary").map(|value| Color::parse(value.unwrap()).unwrap());
            let written = fs::read_to_string(root.join(THEME_FILE)).unwrap();
            let expected = written.split_once("--primary: ").unwrap().1.split_once(';').unwrap().0;
            assert_eq!(primary, [Color::parse(expected).unwrap(); 2], "{profile_id}");
            assert!(theme.radius.is_some() && theme.skipped.is_empty(), "{:?}", theme.skipped);
        }
    }

    #[test]
    fn gives_up_without_colors() {
        assert_eq!(theme_of("", ""), None);
        assert_eq!(theme_of("@import 'tailwindcss'; :root { --radius: 1rem; --marca: #123456; }", ""), None);
        assert_eq!(theme_of(":root { --primary: var(--a); --a: var(--b); --b: var(--a); }", ""), None);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_project_theme(dir.path(), &config("src/index.css")), None);
        assert_eq!(read_project_theme(dir.path(), &config(".")), None);
        fs::write(dir.path().join("index.css"), ":root { --primary: #123456; }").unwrap();
        assert!(read_project_theme(dir.path(), &config("index.css")).is_some());
        let without_css = DetectedShadcnConfig { tailwind_css: None, ..config("") };
        assert_eq!(read_project_theme(dir.path(), &without_css), None);
        let large = format!(":root {{ --primary: #123456; }}{}", " ".repeat(MAX_CSS_BYTES as usize));
        fs::write(dir.path().join("index.css"), large).unwrap();
        assert_eq!(read_project_theme(dir.path(), &config("index.css")), None);
    }

    #[test]
    fn never_leaves_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let (outside, root) = (dir.path().join("fora.css"), dir.path().join("app"));
        fs::create_dir_all(root.join("src/app")).unwrap();
        fs::write(&outside, ":root { --primary: #ff0000; }").unwrap();
        let main = |css: &str| {
            fs::write(root.join("src/app/index.css"), css).unwrap();
            read_project_theme(&root, &config("src/app/index.css")).unwrap()
        };
        let own = ":root { --card: #123456; }";
        for path in [
            "../../fora.css", "../../../fora.css", "../../../app/../fora.css", "/fora.css",
            outside.to_str().unwrap(), "https://example.com/fora.css", "//example.com/fora.css",
        ] {
            let theme = main(&format!("@import \"{path}\"; {own}"));
            assert_eq!(values(&theme, "--primary"), [None; 2], "{path}");
        }
        assert_eq!(read_project_theme(&root, &config("../fora.css")), None);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("src/app/link.css")).unwrap();
            assert_eq!(values(&main(&format!("@import './link.css'; {own}")), "--primary"), [None; 2]);
            assert_eq!(read_project_theme(&root, &config("src/app/link.css")), None);
        }
        // A folder beside the one of the main file is still inside the project.
        fs::create_dir(root.join("src/styles")).unwrap();
        fs::write(root.join("src/styles/theme.css"), ":root { --primary: #654321; }").unwrap();
        let theme = main(&format!("@import '../styles/theme.css'; {own}"));
        assert_eq!(values(&theme, "--primary"), [Some("#654321"); 2]);
    }

    #[test]
    fn only_the_rules_of_the_two_modes_count() {
        let theme = theme_of(r#"
@charset "utf-8";
@import "./cores.css" layer(base);
@custom-variant dark (&:is(.dark *));
@layer theme, base;
:root, :host { --primary: #111111; }
:root { --primary: #222222; & .a { --primary: #ff0000; } @media print { --primary: #ff0000; } --card: #333333 }
.tema, [data-theme='dark'] { --card: #444444; }
@theme inline { --primary: #ff0000; }
@media (prefers-color-scheme: dark) { :root { --primary: #ff0000; } }
@layer components { :root { --primary: #ff0000; } }
:not(.a, :root, .b) { --primary: #ff0000; }
.dark .menu, .darker { --primary: #ff0000; }
"#, ":root, .dark { --border: #555555; } :root { --primary: #ff0000; }").unwrap();
        assert_eq!(values(&theme, "--primary"), [Some("#222222"); 2]);
        assert_eq!(values(&theme, "--card"), [Some("#333333"), Some("#444444")]);
        assert_eq!(values(&theme, "--border"), [Some("#555555"); 2]);
    }

    #[test]
    fn a_rule_outside_layers_wins_over_layer_base() {
        let check = |css: &str, colors: &str, primary: [&str; 2]| {
            assert_eq!(values(&theme_of(css, colors).unwrap(), "--primary"), primary.map(Some), "{css} {colors}");
        };
        let layered = "@layer base { :root { --primary: #111111; } .dark { --primary: #222222; } }";
        let root = ":root { --primary: #333333; }";
        let dark = ".dark { --primary: #444444; }";
        check(layered, "", ["#111111", "#222222"]);
        check(&format!("{layered} {root}"), "", ["#333333"; 2]);
        check(&format!("{root} {layered}"), "", ["#333333"; 2]);
        check(&format!("{layered} {dark}"), "", ["#111111", "#444444"]);
        check(&format!("{dark} {root} {layered}"), "", ["#333333", "#444444"]);

        // The layer of the import decides, and not that its file comes first.
        check(&format!("@import './cores.css'; {layered}"), root, ["#333333"; 2]);
        check(&format!("@import './cores.css' layer(base); {root}"), dark, ["#333333"; 2]);
        check(&format!("@import './cores.css' layer(base); {layered}"), root, ["#111111", "#222222"]);
    }

    /// An export has the colors of the design and, after them, the ones that are legible on the page.
    #[test]
    fn reads_the_colors_that_an_export_adjusted_for_the_page() {
        for (background, illegible, page) in [("#FFFFFF", "#EEEEEE", 0), ("#101014", "#222222", 1)] {
            let change = |profile: &mut DesignSystemProfile, name: &str, value: &str| {
                let token = profile.reference_tokens.iter_mut().find(|token| token.css_var == name).unwrap();
                token.value = value.into();
                token.mode_values.clear();
            };
            let mut store = DesignSystemStore::with_builtin_presets();
            change(store.profiles.iter_mut().find(|profile| profile.id == "shadcn-ui").unwrap(), "--background", background);
            let parent = tempfile::tempdir().unwrap();
            let mut ws = ProjectRequest::Create {
                parent: parent.path().into(),
                name: "app".into(),
                profile_id: "shadcn-ui".into(),
                source: Source::Code,
            }.load(&store).unwrap();
            // A repository without a design exports the colors of the profile.
            ws.documents.clear();
            change(ws.active_ds_mut(), "--muted-foreground", illegible);

            let root = ws.target_repo_path.clone().unwrap();
            let config = detect_shadcn_components_json(&root).unwrap();
            let tokens = ws.design_tokens();
            for (format, export) in [("css", tokens.css_variables), ("tailwind", tokens.tailwind_theme)] {
                let export = ws.complete_export(export);
                let adjusted = export.rsplit_once("\n  --muted-foreground: ").unwrap().1.split_once(';').unwrap().0;
                assert_ne!(adjusted, illegible, "{format} {background}");
                fs::write(root.join(THEME_FILE), &export).unwrap();
                let theme = read_project_theme(&root, &config).unwrap();
                let found = values(&theme, "--muted-foreground");
                assert_eq!(found[page], Some(adjusted), "{format} {background}");
                // The adjusted color is only for the page as it is, and the design has the other mode.
                let other = (format == "css").then_some(illegible);
                assert_eq!(found[1 - page], other, "{format} {background}");
                assert_eq!(theme.radius.as_deref(), Some("8px"), "{format} {background}");
            }
        }
    }

    #[test]
    fn only_one_level_of_imports_is_read() {
        let theme = theme_of(
            "@import url('./cores.css'); @import './cores.css' print; :root { --card: #123456; }",
            "@import './index.css'; @import './cores.css'; :root { --primary: #654321; }",
        ).unwrap();
        assert_eq!(values(&theme, "--primary"), [Some("#654321"); 2]);
        let theme = theme_of("@import './cores.css' print; :root { --card: #123456; }", ":root { --primary: #654321; }").unwrap();
        assert_eq!(values(&theme, "--primary"), [None; 2]);
    }

    #[test]
    fn punctuation_inside_comments_strings_and_urls_ends_nothing() {
        let css = concat!(
            "\u{feff}/* :root { --primary: #ff0000; } é } */\r\n",
            ":root {\r\n",
            "  --logo: url(data:image/svg+xml;utf8,</*.svg}\\));\r\n",
            "  --aspas: \"; } /* ç \\\" { \";\r\n",
            "  --primary: #ABCDEF; /* } */\r\n",
            "  --card:\r\n\thsl(var(--canais)\r\n\t\t/ 0.5);\r\n",
            "  --canais: 210 40% 98%;\r\n",
            "  --border: 0 0% 100%/0.5\r\n",
            "}\r\n",
            ".dark { --primary: #012345",
        );
        let theme = theme_of(css, "").unwrap();
        assert_eq!(values(&theme, "--primary"), [Some("#ABCDEF"), Some("#012345")]);
        assert_eq!(values(&theme, "--card"), [Some("hsl(210 40% 98% / 0.5)"); 2]);
        assert_eq!(values(&theme, "--border"), [Some("hsl(0 0% 100%/0.5)"); 2]);
        assert!(theme.skipped.is_empty());
    }

    #[test]
    fn what_is_not_understood_stays_in_the_default() {
        let theme = theme_of(r#"
:root { --primary: #123456; --card: 15 23 42; --border: red; --ring: var(--falta); --input: var(--falta, #abc);
        --accent: var(--falta, var(--outra, 0 0% 50%)); --muted: ; --popover: #123456 !important; --radius: calc(1rem - 2px); }
.dark { --primary: light-dark(#fff, #000); --border: var(--border); --sidebar: "}"; }"#, "").unwrap();
        assert_eq!(theme.skipped, [
            "--card", "--popover", "--primary", "--muted", "--border", "--ring", "--sidebar", "--radius",
        ]);
        assert_eq!(values(&theme, "--primary"), [Some("#123456"), None]);
        assert_eq!(values(&theme, "--input"), [Some("#abc"); 2]);
        assert_eq!(values(&theme, "--accent"), [Some("hsl(0 0% 50%)"); 2]);
        assert_eq!(theme.radius, None);
    }

    #[test]
    fn variables_have_a_limit_of_steps_and_size() {
        let chain = |steps: usize| {
            let links: String = (1..steps).map(|step| format!("--v{step}: var(--v{});", step + 1)).collect();
            theme_of(&format!(":root {{ --primary: var(--v1); {links} --v{steps}: #123456; }}"), "")
        };
        assert_eq!(values(&chain(8).unwrap(), "--primary"), [Some("#123456"); 2]);
        assert_eq!(chain(9), None);
        // Both are colors. Only their size is different.
        let opacity = |digits: usize| {
            let digits = "5".repeat(digits);
            theme_of(&format!(":root {{ --primary: var(--a); --a: rgb(18 52 86 / 0.{digits}); }}"), "")
        };
        assert!(opacity(900).is_some());
        assert_eq!(opacity(MAX_VALUE_BYTES), None);
        let nested = "var(--a,".repeat(20_000);
        assert_eq!(theme_of(&format!(":root {{ --primary: {nested}; }}"), ""), None);
    }

    #[test]
    fn broken_css_never_panics() {
        let css = "@import url(./cores.css); @layer base { :root{--primary:#123456;--card:\"é\\ü;}\\é\";--logo:url( é\\é );} } .dark{--ring:var(--a,(é))} /*é*/";
        for (end, _) in css.char_indices() {
            theme_of(&css[..end], &css[end..]);
        }
        for text in ["}", "{", "(", ")", "\\", "\"", "/*", "/*/", "@", ";", ":", "@import", "@import ;", "url(", ":root{--primary:var(", ":root{--primary:var()}", ":root{{{{"] {
            assert_eq!(theme_of(text, text), None, "{text}");
        }
    }
}
