import { describe, it, expect } from "vitest";
import { linesFromWords, mergeWords, type WordBox } from "@/core/services/ocr";

// Pure layout-reconstruction tests: synthetic word boxes from a table-style
// receipt (item rows with a right-hand amount column).
function row(top: number, name: string, amount: string): WordBox[] {
  return [
    { text: name, x0: 100, y0: top, x1: 100 + name.length * 10, y1: top + 16 },
    { text: amount, x0: 400, y0: top, x1: 400 + amount.length * 10, y1: top + 16 },
  ];
}

describe("OCR line reconstruction", () => {
  it("keeps table rows in visual order with column gaps", () => {
    const words = [
      ...row(0, "Cappuccino", "3.50"),
      ...row(40, "Sandwich", "8.00"),
      { text: "TOTAL", x0: 100, y0: 120, x1: 150, y1: 136 },
      { text: "11.50", x0: 400, y0: 120, x1: 440, y1: 136 },
    ];
    const text = linesFromWords(words);
    expect(text).toBe("Cappuccino  3.50\nSandwich  8.00\nTOTAL  11.50");
  });

  it("groups slightly skewed words onto the same line", () => {
    const words = [
      { text: "Cafe", x0: 100, y0: 100, x1: 140, y1: 116 },
      { text: "Hackersquad", x0: 150, y0: 103, x1: 260, y1: 119 },
      { text: "12.50", x0: 400, y0: 102, x1: 440, y1: 118 },
    ];
    expect(linesFromWords(words)).toBe("Cafe Hackersquad  12.50");
  });

  it("keeps adjacent lines separate when close together", () => {
    const words = [
      { text: "Cafe", x0: 100, y0: 100, x1: 140, y1: 116 },
      { text: "Hackersquad", x0: 100, y0: 130, x1: 210, y1: 146 },
    ];
    expect(linesFromWords(words)).toBe("Cafe\nHackersquad");
  });

  it("orders lines top to bottom regardless of input order", () => {
    const words = [
      { text: "TOTAL", x0: 100, y0: 200, x1: 150, y1: 216 },
      { text: "Cafe", x0: 100, y0: 100, x1: 140, y1: 116 },
    ];
    expect(linesFromWords(words)).toBe("Cafe\nTOTAL");
  });

  it("returns an empty string for no words", () => {
    expect(linesFromWords([])).toBe("");
  });
});

describe("OCR two-pass merge", () => {
  it("keeps secondary-only tokens that the primary pass missed", () => {
    const block = [{ text: "3.00-", x0: 400, y0: 100, x1: 440, y1: 116 }];
    const sparse = [
      { text: "RGGD", x0: 100, y0: 100, x1: 140, y1: 116 },
      { text: "17.99", x0: 420, y0: 30, x1: 470, y1: 46 },
    ];
    const merged = mergeWords(sparse, block);
    expect(merged.map((w) => w.text).sort()).toEqual(["17.99", "3.00-", "RGGD"]);
  });

  it("the primary pass wins on overlapping boxes", () => {
    const sparse = [{ text: "17.99", x0: 400, y0: 100, x1: 450, y1: 116 }];
    const block = [{ text: "3.00-", x0: 402, y0: 102, x1: 448, y1: 114 }];
    const merged = mergeWords(sparse, block);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe("17.99");
  });
});
