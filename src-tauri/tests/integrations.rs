//! Fixed synthetic inputs. No desktop, network or environment variables required.
#[path = "support/figma.rs"]
mod figma;
#[path = "support/figma_prototype.rs"]
mod figma_prototype;
use std::path::Path;

const SOURCE: &str = "tests/fixtures/figma/laranjapay.fig";

#[test]
fn fig_round_trip_preserves_laranjapay_layers_and_images() -> figma::Check {
    let doc = figma::round_trip(Path::new(SOURCE))?;
    assert_eq!(
        (doc.pages.len(), doc.node_count, doc.images.len()),
        (3, 117, 1)
    );
    Ok(())
}

#[test]
fn local_fig_image_recovery() -> figma::Check {
    let (images, frames) = figma::recover_images(
        Path::new("tests/fixtures/figma/selection.fig"),
        Path::new(SOURCE),
    )?;
    assert_eq!((images, frames), (1, 3));
    Ok(())
}

#[test]
fn clipboard_import_preserves_three_frames_and_embedded_avatar() -> figma::Check {
    let doc = figma::clipboard(Path::new("tests/fixtures/figma/selection.clipboard.html"))?;
    let ids = doc
        .pages
        .iter()
        .flat_map(|p| &p.children)
        .map(|n| n.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["20:100", "20:200", "20:300"]);
    assert_eq!(doc.images.len(), 1);
    assert!(braid_lib::figma::image_recovery::missing(&doc).is_empty());
    Ok(())
}

/// The files are for people to open in Figma, so nothing else would notice that one lost its subject.
#[test]
fn the_prototype_files_for_figma_keep_their_subject_after_reopening() -> figma::Check {
    let folder = tempfile::tempdir()?;
    let files = figma_prototype::write_all(folder.path())?;
    let subjects: [&[&str]; 13] = [
        &["\"CLOSE_ON_CLICK_OUTSIDE\"", "\"MANUAL\"", "overlayRelativePosition", "\"SWAP\"", "\"SOLID_COLOR\"", "\"TOP_RIGHT\""],
        &["\"VERTICAL\"", "\"HORIZONTAL\"", "\"STICKY_SCROLLS\"", "extraScrollOffset", "transitionPreserveScroll", "transitionResetScrollPosition"],
        &["\"DRAG\"", "\"MAX\"", "\"CENTER\"", "\"width\":160.0", "\"height\":60.0"],
        &["\"SET_VARIABLE\"", "\"SET_VARIABLE_MODE\"", "\"CONDITIONAL\"", "VARIANT_PROPERTIES", "\"OPACITY\"", "\"ON_HOVER\"", "\"MULTIPLE\""],
        &["\"Título da pessoa\"", "\"Fora de um conjunto\"", "\"SWAP_STATE\"", "\"durationMs\":2000.0"],
        &["\"SMART_ANIMATE\"", "\"isMask\":true", "\"LUMINANCE\"", "\"OUTLINE\""],
        &["\"AFTER_TIMEOUT\"", "\"timeoutMs\":1500.0", "\"CLOSE\""],
        &["\"keyCodes\":[17,75]", "\"keyCodes\":[32]"],
        &["\"CCW_90\"", "\"Segundo fluxo\""],
        &["\"PUSH_FROM_RIGHT\"", "\"durationMs\":300.0"],
        &["\"stateManagementVersion\":1", "transitionResetScrollPosition", "transitionResetInteractiveComponents", "\"Opção no cartão\""],
        &["\"activeModes\":{\"12:90\":\"12:93\"}", "\"SET_VARIABLE\"", "TEXT_DATA"],
        &["\"ON_HOVER\"", "\"Alvo de dentro\"", "\"Frame sem ligação\""],
    ];
    assert_eq!(files.len(), subjects.len());
    let mut instances = 0;
    for ((doc, archive), subject) in files.iter().zip(subjects) {
        let content = serde_json::to_string(&doc.pages)?;
        assert!(content.contains("flowStart"), "{} has no flow", doc.name);
        for part in subject {
            assert!(content.contains(part), "{} lost {part}", doc.name);
        }
        let changes = archive.raw_message["nodeChanges"].as_array().unwrap();
        let ids: std::collections::HashSet<_> = changes.iter().map(|change| change["guid"].to_string()).collect();
        assert_eq!(ids.len(), changes.len(), "{} repeats an ID", doc.name);
        // Over the same destination, Braid says what the new action of the instance does not have and the one of the component does.
        let defaults = ["enableJitSmartAnimate", "transitionOverridesEnabled", "transitionResetInteractiveComponents"];
        let written = changes.iter().flat_map(|change| change["symbolData"]["symbolOverrides"].as_array().into_iter().flatten())
            .filter(|edit| defaults.iter().all(|key| edit["prototypeInteractions"][0]["actions"][0][key] == false)).count();
        assert_eq!(written, usize::from(content.contains("Mesmo destino, sem transição")), "{}", doc.name);
        instances += changes.iter().filter(|change| change["type"] == "INSTANCE").count();
    }
    // An instance that the file cannot describe would be saved as a frame.
    assert_eq!(instances, 31);
    // What is already in the folder may have been changed in Figma.
    assert!(figma_prototype::write_all(folder.path()).is_err());
    let inside = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/compat-prototype/new");
    for path in [inside.clone(), folder.path().join("..").join("new")] {
        assert!(figma_prototype::write_all(&path).is_err(), "{}", path.display());
        assert!(!path.exists());
    }
    Ok(())
}
