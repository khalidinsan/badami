/** Own icons are stored with the project as a small picture, so they sync and need no file. */
const SIZE = 128;
const MAX_FILE = 20 * 1024 * 1024;

export const isProjectImage = (icon: string | null | undefined): icon is string => !!icon?.startsWith("data:image/");

async function load(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new Error("Badami can't read this picture. Use a PNG, JPG, WebP, or SVG file.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A square picture for the plate. A photo fills it, a logo without background sits on the colour. */
export async function projectImageFrom(file: File): Promise<string> {
  if (file.size > MAX_FILE) throw new Error("This picture is too big. Use one below 20 MB.");
  const image = await load(file);
  // An SVG can come without a size
  const width = image.naturalWidth || SIZE;
  const height = image.naturalHeight || SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Badami couldn't prepare this picture. Try again.");
  context.imageSmoothingQuality = "high";
  const draw = (scale: number) => {
    context.clearRect(0, 0, SIZE, SIZE);
    const [w, h] = [width * scale, height * scale];
    context.drawImage(image, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  };

  draw(SIZE / Math.max(width, height));
  // Only what the picture itself covers counts, not the room beside a wide one
  const scale = SIZE / Math.max(width, height);
  const [w, h] = [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
  const { data } = context.getImageData(Math.ceil((SIZE - w) / 2), Math.ceil((SIZE - h) / 2), w, h);
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
  // An app icon only has clear corners, and fills the plate like a photo
  if (clear / (w * h) > 0.12) {
    draw((SIZE * 0.72) / Math.max(width, height));
    return canvas.toDataURL("image/png");
  }
  draw(SIZE / Math.min(width, height));
  return canvas.toDataURL(clear > 0 ? "image/png" : "image/jpeg", 0.88);
}
