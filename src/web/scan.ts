import { shrink } from "./photo.ts";
import coreUrl from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url";
import workerUrl from "tesseract.js/dist/worker.min.js?url";

/** Reads the text on a receipt. Everything runs in this browser, with files served by Hearth itself. */
export async function readText(image: ImageBitmap, korean: boolean) {
  const { createWorker, OEM, PSM } = await import("tesseract.js");
  // When a file can't load, createWorker never settles and only tells errorHandler.
  let fail: (e: Error) => void;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const starting = createWorker(korean ? "eng+kor" : "eng", OEM.LSTM_ONLY, {
    workerPath: new URL(workerUrl, location.href).href, corePath: new URL(coreUrl, location.href).href, langPath: `${location.origin}/ocr`, workerBlobURL: false,
    errorHandler: (e: unknown) => {
      console.error("Receipt reader:", e);
      fail(new Error("Couldn't read the receipt. The photo is attached, so type the details in."));
    },
  });
  const worker = await Promise.race([starting, failed]);
  try {
    // Keeps names and prices on one line. The modes that look for columns drop the prices.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1" });
    return (await Promise.race([worker.recognize(shrink(image, 2400)), failed])).data.text;
  } finally {
    await worker.terminate();
  }
}
