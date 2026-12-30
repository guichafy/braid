use super::super::commands::tests::*;
use super::super::download::tests::COMMIT;
use super::super::review::tests::*;
use super::super::review::{approve, review_by_hand, updates};
use super::super::secrets::tests::give;
use super::super::{PackageFile, SetupScope};
use super::credentials::{is_credential_text, HIDE};
use super::CustomInput;
use serde_json::{json, Value};

const DOCS: &str = "mcp:docs";

/// With the form of a real one, in parts because the services look for them in public repositories.
const GITHUB: &str = concat!("ghp", "_0123456789abcdefghijABCDEFGHIJ012345");

async fn custom(screen: &Screen, host: &Host, scope: SetupScope, input: Value) -> Result<Value, (String, String)> {
    let input: CustomInput = serde_json::from_value(input).unwrap();
    let done = review_by_hand(&screen.state, &host.hosts(), scope, input).await;
    done.map(|review| json!(review)).map_err(|error| {
        let error = json!(error);
        (text(&error["field"]), text(&error["message"]))
    })
}

fn npm(package: &str, args: &[&str], variables: &[&str]) -> Value {
    json!({ "kind": "npm", "package": package, "args": args, "variables": variables })
}

fn remote(name: &str, url: &str, headers: &[&str]) -> Value {
    json!({ "kind": "remote", "name": name, "url": url, "headers": headers })
}

fn repository(kind: &str, repository: &str, path: &str) -> Value {
    json!({ "kind": kind, "repository": repository, "path": path })
}

async fn docs_host() -> Host {
    Remote::default().npm("@team/docs", &["1.0.0", "1.2.0"]).host().await
}

/// Reviews and installs with what comes checked.
async fn added(screen: &Screen, host: &Host, scope: SetupScope, input: Value) -> Value {
    let review = custom(screen, host, scope.clone(), input).await.unwrap();
    approved(screen, scope, &review, &all(&list_of(&review["on"]))).await.unwrap()
}

#[tokio::test]
async fn a_custom_server_is_pinned_and_reviewed() {
    let (screen, host) = (screen().await, docs_host().await);
    let before = (screen.files("files"), json!(screen.saved()), tree(&screen.repo));
    let asked = npm("@team/docs", &["--stdio", "./docs"], &["DOCS_KEY"]);
    let review = custom(&screen, &host, project(), asked).await.unwrap();
    assert!(before == (screen.files("files"), json!(screen.saved()), tree(&screen.repo)), "a review saves nothing");
    let docs = item(&review, DOCS);
    let command = text(&docs["detail"]).lines().next().unwrap().to_owned();
    assert_eq!(command, "npx --yes @team/docs@1.2.0 --stdio ./docs");
    assert_eq!((&docs["state"], &docs["variables"]), (&json!("needsKey"), &json!(["DOCS_KEY"])));
    assert_eq!((list_of(&review["on"]), &review["update"]), (vec![DOCS.to_owned()], &json!(false)));
    assert_eq!((&review["repository"], &review["commit"]), (&Value::Null, &Value::Null));
    let package = &review["package"];
    assert_eq!([&package["key"], &package["source"], &package["version"], &package["byHand"], &package["entry"]],
        [&json!(DOCS), &json!("npm"), &json!("1.2.0"), &json!(true), &Value::Null]);
    assert_eq!(package["docs"], "https://www.npmjs.com/package/@team/docs/v/1.2.0");

    // It is still there after everything is read again, and goes to the session once it has the key.
    approved(&screen, project(), &review, &[DOCS]).await.unwrap();
    let setup = screen.get().await;
    let known = super::super::commands::tests::package(&setup, DOCS);
    assert_eq!((&known["known"], &known["byHand"], &known["items"][0]["state"]), (&json!(true), &json!(true), &json!("needsKey")));
    assert!(!without_digits(&screen.sent().await).contains(&"mcp:docs/mcp:docs".into()));
    give(&screen.state, project(), DOCS, (DOCS, "DOCS_KEY"), "PRIVATE").await.unwrap();
    assert!(without_digits(&screen.sent().await).contains(&"mcp:docs/mcp:docs".into()));
}

#[tokio::test]
async fn a_declared_reference_survives_review_and_reload() {
    let (screen, host) = (screen().await, docs_host().await);
    let name = "example";
    let reference = format!("${{{name}}}");
    let option = format!("--{}", "token");
    let input = npm("@team/docs", &[&option, &reference], &[name]);
    let review = custom(&screen, &host, project(), input).await;
    assert!(review.is_ok());
    let review = review.unwrap();
    assert!(!review.to_string().contains(&reference));
    approved(&screen, project(), &review, &[DOCS]).await.unwrap();
    let setup = screen.get().await;
    let saved = super::super::commands::tests::package(&setup, DOCS);
    assert!(saved["known"] == true && saved["items"][0]["state"] == "needsKey");
    assert!(!setup.to_string().contains(&reference));
    let value = uuid::Uuid::new_v4().to_string();
    let updated = give(&screen.state, project(), DOCS, (DOCS, name), &value).await.unwrap();
    assert!(!updated.to_string().contains(&value));
    assert!(without_digits(&screen.sent().await).contains(&"mcp:docs/mcp:docs".into()));
}

#[tokio::test]
async fn argument_references_must_be_declared_and_never_hide_literal_credentials() {
    let (screen, host) = (screen().await, docs_host().await);
    let name = "example";
    let reference = format!("${{{name}}}");
    let option = format!("--{}", "token");
    for value in [
        format!("${{{name}x}}"), format!("${{{name}:-fallback}}"), format!("${{{name}"),
        format!("{reference}${{other}}"), format!("{reference}{GITHUB}"), GITHUB.to_owned(),
    ] {
        let result = custom(&screen, &host, project(), npm("@team/docs", &[&option, &value], &[name])).await;
        assert!(matches!(result, Err((field, message)) if field == "args" && !message.contains(&value) && !message.contains(name)));
    }
    assert!(asked(&host).is_empty());
}

#[tokio::test]
async fn an_exact_version_is_only_taken_when_npm_has_it() {
    let (screen, host) = (screen().await, docs_host().await);
    let review = custom(&screen, &host, project(), npm(" @team/docs@1.0.0 ", &[], &[])).await.unwrap();
    assert_eq!(item(&review, DOCS)["detail"], "npx --yes @team/docs@1.0.0");
    assert!(!asked(&host).is_empty());
    for package in ["@team/docs@3.0.0", "absent", "@team/docs@latest", "@team/docs@^1.0.0", "", "--package=x", "-y", "@team/docs --call=x",
        "./docs", "../docs", "github:team/docs", "team/docs", "https://example.com/docs.tgz", "docs@npm:other@1.0.0", "file:docs"] {
        let (field, message) = custom(&screen, &host, project(), npm(package, &[], &[])).await.unwrap_err();
        assert_eq!(field, "package", "{package}: {message}");
        assert!(package.is_empty() || !message.contains(package), "{message}");
    }
    // Not that npm does not have it.
    for package in ["@team/docs@latest", "@team/docs@^1.0.0"] {
        let (_, message) = custom(&screen, &host, project(), npm(package, &[], &[])).await.unwrap_err();
        assert!(message.starts_with("Informe a versão exata"), "{message}");
    }
}

#[tokio::test]
async fn a_key_in_the_wrong_field_goes_nowhere() {
    let (screen, host) = (screen().await, docs_host().await);
    let before = (screen.files("files"), json!(screen.saved()), tree(&screen.repo));
    for (field, input) in [
        ("package", npm(GITHUB, &[], &[])),
        ("package", npm(concat!("sk", "-abcdefghijklmnop1234"), &[], &[])),
        ("package", npm(&format!("@team/{GITHUB}@1.0.0"), &[], &[])),
        ("name", remote(GITHUB, "https://a.example/mcp", &[])),
    ] {
        let (at, message) = custom(&screen, &host, project(), input).await.unwrap_err();
        assert_eq!(at, field, "{message}");
        assert!(message.contains("parece uma chave") && !message.contains("0123") && !message.contains("abcd"), "{message}");
    }
    assert!(asked(&host).is_empty(), "npm would keep it in its logs");
    assert!(before == (screen.files("files"), json!(screen.saved()), tree(&screen.repo)));
}

#[tokio::test]
async fn an_answer_of_npm_that_cannot_be_read_does_not_repeat_what_was_typed() {
    let screen = screen().await;
    let host = Remote::default().answer("/typed-by-mistake", "{").host().await;
    let (field, message) = custom(&screen, &host, project(), npm("typed-by-mistake", &[], &[])).await.unwrap_err();
    assert!(!asked(&host).is_empty());
    assert_eq!((&*field, &*message), ("package", "Não foi possível conferir este pacote no npm. Tente de novo."));
}

#[tokio::test]
async fn a_program_that_brings_another_is_refused_like_the_one_of_a_plugin() {
    let host = Remote::default().npm("docker", &["1.0.0"]).npm("@pnpm/exe", &["1.0.0"]).npm("shadcn", &["4.0.0"])
        .npm("@a/mcp", &["1.0.0"]).npm("@b/mcp", &["1.0.0"]).npm("chrome-devtools", &["1.0.0"]).host().await;
    let screen = screen().await;
    for (package, args) in [("docker", vec!["run", "x"]), ("@pnpm/exe", vec!["dlx", "x"])] {
        let (field, message) = custom(&screen, &host, project(), npm(package, &args, &[])).await.unwrap_err();
        assert!(field.is_empty() && message.contains("não é compatível"), "{field} {message}");
    }
    for package in ["shadcn", "chrome-devtools"] {
        let (_, message) = custom(&screen, &host, project(), npm(package, &[], &[])).await.unwrap_err();
        assert!(message.contains("nome reservado"), "{message}");
    }
    // Two authors can call their package only `mcp`.
    for (package, name) in [("@a/mcp", "a-mcp"), ("@b/mcp", "b-mcp")] {
        let review = custom(&screen, &host, project(), npm(package, &[], &[])).await.unwrap();
        assert_eq!(review["package"]["name"], name);
    }
}

#[tokio::test]
async fn a_variable_is_only_a_name_that_the_server_can_ask_for() {
    let (screen, host) = (screen().await, docs_host().await);
    for names in [&["HOME"][..], &["npm_config_registry"], &["NODE_OPTIONS"], &["HTTPS_PROXY"], &["A-B"], &["API_KEY=PRIVATE"], &["1A"],
        &[""], &["A", "A"], &["KEY", "key"], &["CLAUDE_PLUGIN_ROOT"], &["CLAUDE_PROJECT_DIR"], &[GITHUB]] {
        let (field, message) = custom(&screen, &host, project(), npm("@team/docs", &[], names)).await.unwrap_err();
        assert_eq!(field, "variables", "{names:?}: {message}");
        assert!(!message.contains("PRIVATE") && !message.contains("ghp_"), "{message}");
    }
    let many: Vec<_> = (0..21).map(|at| format!("KEY_{at}")).collect();
    let many: Vec<_> = many.iter().map(String::as_str).collect();
    assert!(custom(&screen, &host, project(), npm("@team/docs", &[], &many)).await.is_err());
    // The key of a provider, given to this server, is of the person to give.
    let review = custom(&screen, &host, project(), npm("@team/docs", &[], &["OPENAI_API_KEY"])).await.unwrap();
    assert_eq!(item(&review, DOCS)["variables"], json!(["OPENAI_API_KEY"]));
}

#[tokio::test]
async fn a_remote_address_refuses_http_credentials_and_queries() {
    let (screen, host) = (screen().await, docs_host().await);
    for url in ["http://a.example/mcp", "https://person@a.example/mcp", "https://person:PRIVATE@a.example/mcp", "https://a.example/mcp?key=PRIVATE",
        "https://a.example/mcp?", "https://a.example/mcp#part", "https://a.example/mcp#", "https://${HOST}/mcp", "https://a.example/${KEY}",
        "https://a.example\\@b.example/", "a.example/mcp", "ftp://a.example", "https://", "", "file:///etc/passwd", "https://a.exa mple/",
        "https://a\u{200b}.example/", "HTTP://a.example"] {
        let (field, message) = custom(&screen, &host, project(), remote("docs", url, &[])).await.unwrap_err();
        assert_eq!(field, "url", "{url}: {message}");
        assert!(!message.contains("PRIVATE") && !message.contains("a.example"), "{message}");
    }
    for name in ["", "with space", "-docs", "braid", "shadcn", "Braid", "chrome-devtools", "context7"] {
        let (field, message) = custom(&screen, &host, project(), remote(name, "https://a.example/mcp", &[])).await.unwrap_err();
        assert_eq!(field, "name", "{name}: {message}");
    }
    assert!(asked(&host).is_empty(), "nobody else hears about the address");
    let review = custom(&screen, &host, project(), remote("docs", "HTTPS://A.Example:8443/mcp", &[])).await.unwrap();
    assert_eq!(item(&review, DOCS)["detail"], "https://a.example:8443/mcp");
}

#[tokio::test]
async fn a_header_is_a_name_whose_whole_value_is_a_key() {
    let (screen, host) = (screen().await, docs_host().await);
    let address = "https://a.example/mcp";
    for headers in [&["Authorization: Bearer PRIVATE"][..], &["Authorization PRIVATE"], &["X Key"], &[""], &["X-Key", "x-key"], &["Chávé"],
        &[GITHUB]] {
        let (field, message) = custom(&screen, &host, project(), remote("docs", address, headers)).await.unwrap_err();
        assert_eq!(field, "headers", "{headers:?}: {message}");
        assert!(!message.contains("PRIVATE") && !message.contains("ghp_"), "{message}");
    }
    // Never the name of a variable that the agent can already have, nor one name for two headers.
    let headers = ["Authorization", "OpenAI-Api-Key", "X-A", "X_A"];
    let review = custom(&screen, &host, project(), remote("docs", address, &headers)).await.unwrap();
    let variables = ["HEADER_AUTHORIZATION", "HEADER_OPENAI_API_KEY", "HEADER_X_A", "HEADER_X_A_2"];
    assert_eq!(item(&review, DOCS)["variables"], json!(variables));
    approved(&screen, project(), &review, &[DOCS]).await.unwrap();
    for name in variables {
        give(&screen.state, project(), DOCS, (DOCS, name), "Bearer PRIVATE").await.unwrap();
    }
    assert_eq!(state_of(&screen.get().await, "mcp:docs/mcp:docs"), "on");
}

#[tokio::test]
async fn a_private_address_is_only_in_the_review() {
    let (screen, host) = (screen().await, docs_host().await);
    let review = custom(&screen, &host, project(), remote("docs", "https://internal.example/team/mcp", &["Authorization"])).await.unwrap();
    assert!(text(&item(&review, DOCS)["detail"]).starts_with("https://internal.example/team/mcp"));
    assert_eq!((&review["package"]["source"], &review["package"]["docs"]), (&json!(""), &Value::Null));
    let setup = approved(&screen, project(), &review, &[DOCS]).await.unwrap();
    for shown in [setup, screen.get().await] {
        assert!(!shown.to_string().contains("internal.example"));
        assert_eq!(super::super::commands::tests::package(&shown, DOCS)["byHand"], true);
    }
    let chosen = std::fs::read_to_string(screen.repo.join(".braid/design-systems.json")).unwrap();
    assert!(chosen.contains(DOCS) && !chosen.contains("internal.example"), "{chosen}");
    let input = remote("docs", &screen.saved().packages["shadcn-ui"][DOCS].source, &[]);
    let next = custom(&screen, &host, project(), input).await.unwrap();
    assert!(next["changes"]["items"][0]["previous"].is_string());
    assert!(!next.to_string().contains("internal.example"));
}

#[test]
fn credentials_are_refused_in_arguments() {
    let random = "Zk3vT9qLw8Xb2NfR7mYc5HsD1pGj6KaE";
    let refused = [
        vec!["--token=abc123def"], vec!["--token", "abc123def"], vec!["--api-key", "x1"], vec!["--api_key=x1"], vec!["--apikey", "x1"],
        vec!["--access-token", "x1"], vec!["--client-secret=x1"], vec!["--password", "hunter2"], vec!["--db-password=hunter2"],
        vec!["API_KEY=x1"], vec!["GITHUB_TOKEN=x1"], vec!["--env", "GITHUB_TOKEN=x1"], vec!["--header", "Authorization: Bearer x1"],
        vec!["--header=X-Api-Key: x1"], vec!["Bearer abcdef"], vec!["--accessToken", "x1"], vec!["--authorization=x1"],
        vec!["postgres://person:hunter2@db.example/app"], vec!["https://person@example.com/"], vec!["https://a.example/mcp?token=x1"],
        vec!["https://a.example/mcp?a=1&api_key=x1"], vec![concat!("sk", "-abcdefghijklmnop1234")], vec![concat!("sk", "_live_abcdefghijkl1234")],
        vec![GITHUB], vec![concat!("github", "_pat_11AAAAAAA0abcdefghijkl")], vec![concat!("glpat", "-abcdefghij1234567890")],
        vec![concat!("xoxb", "-123456789012-abcdefghijkl")], vec![concat!("AKIA", "IOSFODNN7EXAMPLE")], vec![concat!("AIza", "SyA1234567890abcdefghijklmnopqrstuv")],
        vec![concat!("figd", "_abcdefghijklmnopqrst")], vec![concat!("npm", "_abcdefghijklmnopqrstuvwxyz0123456789")], vec![concat!("hf", "_abcdefghijklmnopqrstuvwxyz")],
        vec![concat!("sbp", "_0123456789abcdef0123456789abcdef01234567")],
        vec![concat!("pat", "AbCdEfGhIjKlMn", ".0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")],
        vec![concat!("eyJ", "hbGciOiJIUzI1NiJ9.", "eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk")], vec![concat!("-----BEGIN ", "PRIVATE KEY-----")],
        vec![concat!("--config=ghp", "_0123456789abcdefghijABCDEFGHIJ012345")], vec![random], vec!["--value", random], vec!["--value=Zk3vT9qLw8Xb2NfR7mYc5HsD1pGj6KaE=="],
        vec!["0123456789abcdef0123456789abcdef01234567"], vec!["--pass", "hunter2"], vec!["--db-pass=hunter2"], vec!["--pat", "x1"],
        // The option and its value in one line, as in a README.
        vec!["--token abc123def"], vec!["--api-key 1234567890abcdef"], vec!["--password\thunter2"], vec!["--stdio", "--pat x1"],
    ];
    for args in refused {
        assert!(super::credentials::has_credential(&args.iter().map(|it| it.to_string()).collect::<Vec<_>>()), "{args:?}");
    }
    let accepted = [
        vec!["--stdio"], vec!["--max-tokens=100"], vec!["--max-tokens", "100"], vec!["--token-file", "/run/secrets/token"], vec!["--token-file=./token"],
        vec!["--api-key-env", "TEAM_KEY"], vec!["--token-limit=4000"], vec!["/Users/person/Projects/App2024/docs"], vec!["./src/components/Button3.tsx"],
        vec!["C:\\Users\\person\\Projects"], vec!["--project", "123e4567-e89b-12d3-a456-426614174000"], vec!["--spreadsheet-id", "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"],
        vec!["--spreadsheetId=1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"], vec!["--database", "0123456789abcdef0123456789abcdef"],
        vec!["https://a.example/docs?page=2"], vec!["--port", "3000"], vec!["--no-auth"], vec!["--password=false"], vec!["--token", "--stdio"], vec!["--token"],
        vec!["--allow-origin=https://a.example"], vec!["--transport", "stdio"], vec!["--features=accounts,docs,development"], vec!["--region", "sa-east-1"],
        vec!["postgres://localhost:5432/app"], vec!["person@example.com"], vec!["@scope/package@1.0.0"], vec!["risk-assessment-model-for-teams"],
        vec!["-y"], vec!["--keyboard", "br"], vec!["--tokenizer=cl100k"], vec!["get-user-by-id-and-organization-2024-Report"], vec!["--key", "./certs/server.pem"],
        vec!["--no-token", "./docs"], vec!["--no-password ./docs"], vec!["--root ./docs"], vec!["--bypass", "all"], vec!["patterns.for-each-of-the-teams"],
    ];
    for args in accepted {
        assert!(!super::credentials::has_credential(&args.iter().map(|it| it.to_string()).collect::<Vec<_>>()), "{args:?}");
    }
    assert!(!is_credential_text("Authorization") && is_credential_text(GITHUB));
}

#[tokio::test]
async fn an_argument_never_reaches_the_review_with_a_secret() {
    let (screen, host) = (screen().await, docs_host().await);
    let (field, message) = custom(&screen, &host, project(), npm("@team/docs", &["--token", "PRIVATE"], &[])).await.unwrap_err();
    assert_eq!((&*field, &*message), ("args", HIDE));
    assert_eq!(HIDE, "Guarde credenciais em Variáveis. Argumentos ficam visíveis na revisão.");
    for args in [&["${TEAM_KEY}"][..], &["one\ntwo"], &["a\u{202e}b"]] {
        let (field, message) = custom(&screen, &host, project(), npm("@team/docs", args, &[])).await.unwrap_err();
        assert_eq!(field, "args", "{message}");
    }
    assert!(asked(&host).is_empty(), "npm is only asked after the arguments are right");
}

fn lint() -> Vec<PackageFile> {
    vec![file("skills/lint/SKILL.md", "---\nname: lint\ndescription: Reviews.\n---\n"), file("README.md", "")]
}

#[tokio::test]
async fn a_skill_and_a_plugin_come_from_a_folder_at_one_commit() {
    let screen = screen().await;
    let mut files = lint();
    files.extend(plugin("flow", &["one"], json!({})).into_iter().map(|it| PackageFile { path: format!("plugins/flow/{}", it.path.display()).into(), ..it }));
    let host = Remote::default().repository("team/tools", COMMIT, &files).host().await;
    let review = custom(&screen, &host, project(), repository("skill", "https://github.com/Team/Tools", "skills/lint/")).await.unwrap();
    assert_eq!((&review["repository"], &review["commit"]), (&json!("team/tools"), &json!(COMMIT)));
    assert_eq!((list_of(&review["on"]), &review["package"]["key"]), (vec!["skill:lint".to_owned()], &json!("skill:lint")));
    assert_eq!(review["package"]["docs"], format!("https://github.com/team/tools/tree/{COMMIT}/skills/lint"));
    approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    added(&screen, &host, project(), repository("plugin", "team/tools", "./plugins/flow")).await;
    let setup = screen.get().await;
    for (key, item) in [("skill:lint", "skill:lint/skill:lint"), ("plugin:flow", "plugin:flow/skill:one")] {
        let package = super::super::commands::tests::package(&setup, key);
        assert_eq!((&package["byHand"], &package["known"], &package["entry"]), (&json!(true), &json!(true), &Value::Null));
        assert_eq!(state_of(&setup, item), "on");
        assert!(without_digits(&screen.sent().await).contains(&item.into()));
    }
    // Nothing says whether there is another version, and **Explorar** does not offer it as if a source had it.
    assert_eq!(json!(updates(&screen.state, &host.hosts(), project()).await.unwrap()), json!({ "updates": [], "unchecked": [] }));
    let offered = setup["market"]["items"].as_array().unwrap();
    assert!(offered.iter().all(|it| it["id"] != "lint"), "{offered:?}");
}

#[tokio::test]
async fn a_repository_that_cannot_be_read_says_what_to_check() {
    let screen = screen().await;
    let host = Remote::default().repository("team/tools", COMMIT, &lint()).host().await;
    for (address, path, field) in [("team", "", "repository"), ("https://gitlab.com/team/tools", "", "repository"), ("", "", "repository"),
        ("https://github.com/team/tools/tree/main", "", "repository"), ("team/tools", "../x", "path"), ("team/tools", "a b", "path"),
        ("team/tools", "/skills", "path"), ("team/tools", "skills/absent", "path"), ("team/tools", "", "path"), ("team/absent", "", "repository")] {
        let (found, message) = custom(&screen, &host, project(), repository("skill", address, path)).await.unwrap_err();
        assert_eq!(found, field, "{address} {path}: {message}");
        assert!(!message.contains("Explorar"), "{message}");
    }
    let (field, message) = custom(&screen, &host, project(), repository("plugin", "team/tools", "")).await.unwrap_err();
    assert!(field == "path" && message.contains("plugin.json"), "{message}");
}

#[tokio::test]
async fn adding_the_same_origin_again_is_an_update() {
    let (screen, host) = (screen().await, docs_host().await);
    added(&screen, &host, project(), npm("@team/docs@1.0.0", &[], &["DOCS_KEY"])).await;
    give(&screen.state, project(), DOCS, (DOCS, "DOCS_KEY"), "PRIVATE").await.unwrap();
    let same = custom(&screen, &host, project(), npm("@team/docs@1.0.0", &[], &["DOCS_KEY"])).await.unwrap();
    assert_eq!((&same["update"], &item(&same, DOCS)["savedKeys"]), (&json!(true), &json!(["DOCS_KEY"])));
    // Another version is another program, so it asks for the key again.
    let next = custom(&screen, &host, project(), npm("@team/docs", &[], &["DOCS_KEY"])).await.unwrap();
    assert_eq!((&next["update"], changes(&next)), (&json!(true), vec!["edited mcp:docs".to_owned()]));
    for shown in [&next["changes"]["items"][0]["previous"], &item(&next, DOCS)["detail"]] {
        assert!(shown.as_str() == Some("Programa: npx. Argumentos ocultos."));
    }
    assert_eq!((&item(&next, DOCS)["savedKeys"], list_of(&next["on"])), (&json!([]), vec![DOCS.to_owned()]));
    approved(&screen, project(), &next, &[DOCS]).await.unwrap();
    assert!(screen.vault.values().is_empty());
    // What was off stays off.
    screen.turn(DOCS, &[DOCS], false).await.unwrap();
    let off = custom(&screen, &host, project(), npm("@team/docs@1.0.0", &[], &["DOCS_KEY"])).await.unwrap();
    assert!(list_of(&off["on"]).is_empty());
}

#[tokio::test]
async fn a_name_added_by_hand_is_of_one_origin() {
    let screen = screen().await;
    let skill = |folder: &str| file(&format!("{folder}/lint/SKILL.md"), "---\nname: lint\ndescription: Reviews.\n---\n");
    let host = Remote::default().npm("@team/docs", &["1.0.0"]).npm("@other/docs", &["1.0.0"])
        .repository("team/tools", COMMIT, &[skill("skills"), skill("more")]).host().await;
    added(&screen, &host, project(), npm("@team/docs", &[], &[])).await;
    added(&screen, &host, project(), repository("skill", "team/tools", "skills/lint")).await;
    for (input, called) in [(npm("@other/docs", &[], &[]), "Já existe um MCP “docs” de outra origem neste projeto. Remova-o"),
        (remote("docs", "https://a.example/mcp", &[]), "Já existe um MCP “docs” de outra origem"),
        (repository("skill", "team/tools", "more/lint"), "Já existe uma skill “lint” de outra origem neste projeto. Remova-a")] {
        let (_, message) = custom(&screen, &host, project(), input).await.unwrap_err();
        assert!(message.contains(called), "{message}");
    }
    // One address can have two names, such as for two accounts.
    added(&screen, &host, project(), remote("one", "https://a.example/mcp", &["Authorization"])).await;
    let review = custom(&screen, &host, project(), remote("two", "https://a.example/mcp", &["Authorization"])).await.unwrap();
    assert_eq!(review["update"], false);
}

#[tokio::test]
async fn the_default_takes_what_is_added_by_hand() {
    let (screen, host) = (screen().await, docs_host().await);
    added(&screen, &host, default(), npm("@team/docs", &[], &["DOCS_KEY"])).await;
    let setup = screen.get().await;
    let package = super::super::commands::tests::package(&setup, DOCS);
    assert_eq!((&package["inDefault"], &package["known"]), (&json!(true), &json!(true)));
    let error = give(&screen.state, project(), DOCS, (DOCS, "DOCS_KEY"), "PRIVATE").await.unwrap_err();
    assert!(error.contains("Configurações"), "{error}");
    give(&screen.state, default(), DOCS, (DOCS, "DOCS_KEY"), "PRIVATE").await.unwrap();
    assert!(without_digits(&screen.sent().await).contains(&"mcp:docs/mcp:docs".into()));
}

/// The saved data does not prove that the rules were followed.
#[tokio::test]
async fn what_was_added_by_hand_is_judged_again_when_it_is_read() {
    let (screen, host) = (screen().await, docs_host().await);
    added(&screen, &host, project(), npm("@team/docs", &[], &["DOCS_KEY"])).await;
    let write = |definition: Value, source: &str| {
        let files = [file(".mcp.json", json!({ "mcpServers": { "docs": definition } }).to_string())];
        let digest = screen.store.save_files(&files).unwrap();
        let source = source.to_owned();
        let change = move |state: &mut super::super::store::ProjectState| {
            let own = state.packages.get_mut("shadcn-ui").unwrap().get_mut(DOCS).unwrap();
            (own.digest, own.source) = (digest, source);
            Ok(())
        };
        screen.store.update_project(&screen.repo, change).unwrap();
    };
    let npx = |args: Value| json!({ "command": "npx", "args": args });
    for (definition, source, known) in [
        (npx(json!(["--yes", "@team/docs@1.2.0", "--stdio"])), "npm:@team/docs", true),
        (npx(json!(["--yes", "@team/docs@1.2.0", format!("${{{}}}", "missing")])), "npm:@team/docs", false),
        (npx(json!(["--yes", "@team/docs@1.2.0"])), "npm:other", false),
        (npx(json!(["--yes", "@team/docs"])), "npm:@team/docs", false),
        (npx(json!(["--yes", "--package=x", "@team/docs@1.2.0"])), "npm:@team/docs", false),
        (json!({ "command": "npx", "args": ["--yes", "@team/docs@1.2.0"], "env": { "HOME": "/x" } }), "npm:@team/docs", false),
        (json!({ "command": "node", "args": ["server.js"] }), "npm:@team/docs", false),
        (json!({ "type": "http", "url": "https://a.example/mcp" }), "npm:@team/docs", false),
    ] {
        write(definition.clone(), source);
        let setup = screen.get().await;
        assert_eq!(super::super::commands::tests::package(&setup, DOCS)["known"], known);
    }

}

#[tokio::test]
async fn a_review_by_hand_is_of_its_scope_and_ends_with_the_project() {
    let (screen, host) = (screen().await, docs_host().await);
    let review = custom(&screen, &host, project(), npm("@team/docs", &[], &[])).await.unwrap();
    assert!(approve(&screen.state, default(), text(&review["token"]), vec![DOCS.into()]).await.is_err());
    screen.state.reviews.clear();
    assert!(approved(&screen, project(), &review, &[DOCS]).await.is_err());
    // Without the default there is nothing to add to.
    let fresh = Screen::new();
    let (field, message) = custom(&fresh, &host, project(), npm("@team/docs", &[], &[])).await.unwrap_err();
    assert!(field.is_empty() && message.contains("Use o padrão do shadcn/ui"), "{message}");
}
