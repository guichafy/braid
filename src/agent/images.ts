import type { PromptImage } from "../types";

// The same limits as `src-tauri/src/acp/images.rs`, which also looks at the content.
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_IMAGES = 5;
const MAX_BYTES = 5 * 1024 * 1024;

export const imageUrl = ({ mimeType, data }: PromptImage) => `data:${mimeType};base64,${data}`;

export const countImages = (count: number) => `${count} ${count === 1 ? "imagem" : "imagens"}`;

/** `current` with the chosen files. Fails with the reason for the person. */
export async function addImages(current: PromptImage[], files: File[]): Promise<PromptImage[]> {
  if (files.some((file) => !IMAGE_TYPES.includes(file.type))) throw new Error("Use uma imagem PNG, JPEG, WebP ou GIF.");
  if (files.some((file) => file.size > MAX_BYTES)) throw new Error("Cada imagem pode ter até 5 MB.");
  if (current.length + files.length > MAX_IMAGES) throw new Error(`Envie até ${MAX_IMAGES} imagens por pedido.`);
  const added = files.map((file) => new Promise<PromptImage>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Não foi possível ler a imagem."));
    reader.onload = () => resolve({ mimeType: file.type, data: String(reader.result).split(",")[1] });
    reader.readAsDataURL(file);
  }));
  return [...current, ...(await Promise.all(added))];
}
