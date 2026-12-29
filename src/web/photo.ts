export async function openImage(file: File) {
  return createImageBitmap(file).catch(() => {
    throw new Error("That file can't be opened as a photo. Try a JPEG or PNG.");
  });
}

/** Shrinks a photo so its longer side is at most `longest` pixels. */
export function shrink(image: ImageBitmap, longest: number) {
  const scale = Math.min(1, longest / Math.max(image.width, image.height));
  return draw(image, 0, 0, image.width, image.height, Math.round(image.width * scale), Math.round(image.height * scale));
}

/** Cuts the largest square from the middle of a photo. */
export function square(image: ImageBitmap, size: number) {
  const side = Math.min(image.width, image.height);
  return draw(image, (image.width - side) / 2, (image.height - side) / 2, side, side, size, size);
}

function draw(image: ImageBitmap, x: number, y: number, fromWidth: number, fromHeight: number, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, x, y, fromWidth, fromHeight, 0, 0, width, height);
  return canvas;
}

export const toJpeg = (canvas: HTMLCanvasElement, quality: number) => canvas.toDataURL("image/jpeg", quality).split(",")[1]!;
