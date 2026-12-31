//! Explicit checks against the user's local Figma exports. Never fall back to samples.
#[path = "support/figma.rs"]
mod figma;
#[path = "support/figma_prototype.rs"]
mod figma_prototype;
use std::{env, path::PathBuf};

fn file(variable: &str, expected: &str) -> figma::Check<PathBuf> {
    let path = env::var_os(variable)
        .filter(|value| !value.to_string_lossy().trim().is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            format!("Defina {variable} com o caminho absoluto de {expected}. Consulte o README.")
        })?;
    if !path.is_file() {
        return Err(format!(
            "{variable} precisa apontar para um arquivo acessível. Esperado {expected}."
        )
        .into());
    }
    Ok(path)
}

#[test]
#[ignore = "BRAID_FIG"]
fn external_fig_round_trip() -> figma::Check {
    let input = file("BRAID_FIG", "uma cópia local .fig do Figma")?;
    figma::round_trip(&input)?;
    Ok(())
}

#[test]
#[ignore = "BRAID_SELECTION_FIG and BRAID_SOURCE_FIG"]
fn local_fig_image_recovery() -> figma::Check {
    let selection = file(
        "BRAID_SELECTION_FIG",
        "uma seleção .fig com imagens ausentes",
    )?;
    let source = file(
        "BRAID_SOURCE_FIG",
        "um arquivo .fig original com as imagens da seleção",
    )?;
    figma::recover_images(&selection, &source)?;
    Ok(())
}

#[test]
#[ignore = "BRAID_CLIPBOARD"]
fn external_clipboard() -> figma::Check {
    let path = file("BRAID_CLIPBOARD", "um arquivo HTML copiado do Figma")?;
    figma::clipboard(&path)?;
    Ok(())
}

#[test]
#[ignore = "BRAID_PROTOTYPE_DIR"]
fn write_prototype_files() -> figma::Check {
    let folder = env::var_os("BRAID_PROTOTYPE_DIR").map(PathBuf::from).filter(|path| path.is_absolute())
        .ok_or("Defina BRAID_PROTOTYPE_DIR com o caminho absoluto de uma pasta fora do repositório.")?;
    figma_prototype::write_all(&folder)?;
    println!("Arquivos gravados em {}. Siga a tabela de docs/testes-e-qualidade.md.", folder.display());
    Ok(())
}
