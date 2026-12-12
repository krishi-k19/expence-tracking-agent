// Layout-aware OCR: tesseract returns word-level bounding boxes; this module
// reconstructs the visual layout (reading order, line structure, column
// gaps) so the LLM sees the receipt the way a human does.
import type { PSM } from "tesseract.js";

export type WordBox = { text: string; x0: number; y0: number; x1: number; y1: number };

// Rebuild the visual layout from word bounding boxes: group words into lines
// by vertical overlap (tolerant of slight baseline skew), order lines top to
// bottom and words left to right, and mark wide gaps with extra spaces so
// table-style receipts keep their column structure.
export function linesFromWords(words: WordBox[]): string {
  if (words.length === 0) return "";
  const sorted = [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  type Line = { words: WordBox[]; top: number; bottom: number };
  const lines: Line[] = [];
  for (const w of sorted) {
    const center = (w.y0 + w.y1) / 2;
    const height = Math.max(w.y1 - w.y0, 1);
    const line = lines.find((l) => {
      const lineCenter = (l.top + l.bottom) / 2;
      const lineHeight = Math.max(l.bottom - l.top, height);
      // 60% of the line height tolerates baseline skew; adjacent lines sit
      // further apart than that.
      return Math.abs(center - lineCenter) <= lineHeight * 0.6;
    });
    if (line) {
      line.words.push(w);
      line.top = Math.min(line.top, w.y0);
      line.bottom = Math.max(line.bottom, w.y1);
    } else {
      lines.push({ words: [w], top: w.y0, bottom: w.y1 });
    }
  }

  return lines
    .map((line) => {
      let out = "";
      let prevEnd: number | null = null;
      for (const w of line.words.sort((a, b) => a.x0 - b.x0)) {
        if (prevEnd !== null) {
          // A gap wider than 1.5x the estimated character width is a column
          // break, not a word boundary.
          const charWidth = Math.max(w.x1 - w.x0, 1) / Math.max(w.text.length, 1);
          out += w.x0 - prevEnd > charWidth * 1.5 ? "  " : " ";
        }
        out += w.text;
        prevEnd = w.x1;
      }
      return out.trim();
    })
    .filter((s) => s.length > 0)
    .join("\n");
}

// Merge the words of two OCR passes. The primary pass wins on overlaps;
// secondary-only words are kept, so tokens that one pass misreads or misses
// (e.g. a price column that block segmentation garbles but sparse detection
// finds) survive.
export function mergeWords(primary: WordBox[], secondary: WordBox[]): WordBox[] {
  const out = [...primary];
  for (const w of secondary) {
    const cx = (w.x0 + w.x1) / 2;
    const cy = (w.y0 + w.y1) / 2;
    const h = Math.max(w.y1 - w.y0, 1);
    const duplicate = primary.some((p) => {
      const pcx = (p.x0 + p.x1) / 2;
      const pcy = (p.y0 + p.y1) / 2;
      const ph = Math.max(p.y1 - p.y0, 1);
      return (
        Math.abs(pcx - cx) < (p.x1 - p.x0 + w.x1 - w.x0) / 2 &&
        Math.abs(pcy - cy) < Math.max(ph, h) * 0.75
      );
    });
    if (!duplicate) out.push(w);
  }
  return out;
}

function stripNoise(words: WordBox[]): WordBox[] {
  return words.filter((w) => w.text.trim() && !/^[\|^\[\]\-_=~*<>]+$/.test(w.text.trim()));
}

async function wordsFor(fullPath: string, pagesegMode: PSM): Promise<WordBox[]> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, { cachePath: "/app/.tesseract" });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: pagesegMode });
    const { data } = await worker.recognize(fullPath, {}, { text: true, blocks: true });
    return stripNoise(
      (data.blocks ?? [])
        .flatMap((b) => b.paragraphs ?? [])
        .flatMap((p) => p.lines ?? [])
        .flatMap((l) =>
          (l.words ?? []).map((w) => ({
            text: w.text,
            x0: w.bbox.x0,
            y0: w.bbox.y0,
            x1: w.bbox.x1,
            y1: w.bbox.y1,
          })),
        ),
    );
  } finally {
    await worker.terminate();
  }
}

// Two-pass OCR: block segmentation (PSM 6) reads clean lines coherently,
// sparse detection (PSM 11) also finds isolated tokens — prices in a column,
// amounts next to check marks — that block fusion drops or garbles on
// low-quality photos. The passes are merged sparse-first and reconstructed
// into one layout-preserving text.
export async function ocrImage(fullPath: string, mimeType: string): Promise<string | null> {
  const OCR_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!OCR_MIME.has(mimeType)) return null;
  try {
    const { PSM: pagesegModes } = await import("tesseract.js");
    const [blockWords, sparseWords] = [
      await wordsFor(fullPath, pagesegModes.SINGLE_BLOCK),
      await wordsFor(fullPath, pagesegModes.SPARSE_TEXT),
    ];
    const text = linesFromWords(mergeWords(sparseWords, blockWords));
    return text || null;
  } catch (err) {
    console.error("OCR failed (receipt kept without text):", err);
    return null;
  }
}
