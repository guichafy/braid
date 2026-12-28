// Inspect the composited pixels, including WebGL canvases with a discarded drawing buffer.
async function pixels(encoded, region, poster) {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes]));
  const canvas = document.createElement("canvas");
  const [x, y, w, h] = region || [0, 0, image.width, image.height];
  // Keep fine strokes at capture resolution. A thumbnail can erase a sparse grid.
  canvas.width = Math.min(1040, w);
  canvas.height = Math.min(1000, h);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let changed = 0;
  for (let i = 4; i < data.length && changed < 12; i += 4) {
    if (Math.abs(data[i] - data[0]) + Math.abs(data[i+1] - data[1]) +
        Math.abs(data[i+2] - data[2]) + Math.abs(data[i+3] - data[3]) > 24) changed++;
  }
  if (changed < 12) return null;
  if (!poster) return true;
  canvas.width = 1040;
  canvas.height = Math.min(1000, Math.round(1040 * image.height / image.width));
  const width = canvas.height * image.width / image.height;
  ctx.drawImage(image, (1040 - width) / 2, 0, width, canvas.height);
  return canvas.toDataURL("image/webp", 0.87).split(",")[1];
}
