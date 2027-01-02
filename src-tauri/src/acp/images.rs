//! The images that the person adds to a request. They only go to the agent: the history of the chat has their number.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

const MAX_IMAGES: usize = 5;
/// The largest one that every provider takes.
const MAX_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Image {
    pub mime_type: String,
    /// In base64.
    pub data: String,
}

/// By the content, because the name of a file can tell another type.
fn mime_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// The blocks of the request.
pub(super) fn blocks(images: &[Image]) -> AppResult<Vec<Value>> {
    let refused = |reason: &str| AppError::InvalidInput(reason.into());
    if images.len() > MAX_IMAGES {
        return Err(refused(&format!("Envie até {MAX_IMAGES} imagens por pedido.")));
    }
    images
        .iter()
        .map(|image| {
            // Before decoding, which takes as much memory as the image.
            if image.data.len() > MAX_BYTES.div_ceil(3) * 4 {
                return Err(refused("Cada imagem pode ter até 5 MB."));
            }
            let bytes = STANDARD.decode(&image.data).unwrap_or_default();
            if mime_type(&bytes) != Some(image.mime_type.as_str()) {
                return Err(refused("Use uma imagem PNG, JPEG, WebP ou GIF."));
            }
            Ok(json!({"type": "image", "mimeType": image.mime_type, "data": image.data}))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(mime_type: &str, bytes: &[u8]) -> Image {
        Image { mime_type: mime_type.into(), data: STANDARD.encode(bytes) }
    }

    #[test]
    fn only_an_image_of_a_known_type_and_size_goes_to_the_agent() {
        let png = b"\x89PNG\r\n\x1a\n";
        let refused = |images: &[Image]| blocks(images).unwrap_err().to_string();
        for (kind, bytes) in [
            ("image/png", &png[..]),
            ("image/jpeg", b"\xff\xd8\xff\xe0"),
            ("image/gif", b"GIF89a"),
            ("image/webp", b"RIFF\0\0\0\0WEBPVP8 "),
        ] {
            assert_eq!(blocks(&[image(kind, bytes)]).unwrap()[0]["mimeType"], kind);
        }
        for (kind, bytes) in [("image/png", &b"GIF89a"[..]), ("image/svg+xml", b"<svg/>"), ("image/png", b"")] {
            assert!(refused(&[image(kind, bytes)]).contains("PNG"), "{kind}");
        }
        assert!(refused(&[Image { mime_type: "image/png".into(), data: "não é base64".into() }]).contains("PNG"));
        let mut large = png.to_vec();
        large.resize(MAX_BYTES, 0);
        assert!(blocks(&[image("image/png", &large)]).is_ok());
        large.resize(MAX_BYTES + 3, 0);
        assert!(refused(&[image("image/png", &large)]).contains("5 MB"));
        assert!(refused(&vec![image("image/png", png); MAX_IMAGES + 1]).contains("até 5"));
    }
}
