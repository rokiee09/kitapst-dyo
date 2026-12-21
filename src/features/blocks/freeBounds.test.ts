import { describe, expect, it } from "vitest";
import { boxPresets, clampFreeBox, clampWrapWidth, freeBounds, readFreeBox, snapFreeBox } from "@/features/blocks/freeBounds";
import { bookPageFields, BOOK_1621_PAGE } from "@/page/pageSpec";

const book = bookPageFields(BOOK_1621_PAGE);

describe("freeBounds", () => {
  it("160 mm sayfada 15 mm kenar boşluğunu yüzdeye çevirir", () => {
    const bounds = freeBounds(book);
    expect(bounds.minX).toBeCloseTo((15 / 160) * 100, 2);
    expect(bounds.maxX).toBeCloseTo(100 - (15 / 160) * 100, 2);
    expect(bounds.minY).toBeCloseTo((15 / 210) * 100, 2);
    expect(bounds.maxY).toBeCloseTo(100 - (18 / 210) * 100, 2);
  });

  it("özel kenar boşluğunu izler", () => {
    const bounds = freeBounds({ ...book, pageSizePreset: "custom", marginLeftMm: 30 });
    expect(bounds.minX).toBeCloseTo((30 / 160) * 100, 2);
  });
});

describe("clampFreeBox", () => {
  const bounds = freeBounds(book);

  it("sol kenar boşluğuna giren kutuyu yazı alanına çeker", () => {
    const box = clampFreeBox({ x: 0, y: 0, width: 40 }, bounds);
    expect(box.x).toBeCloseTo(bounds.minX, 2);
    expect(box.y).toBeCloseTo(bounds.minY, 2);
  });

  it("sağdan taşan kutuyu içeride tutar", () => {
    const box = clampFreeBox({ x: 80, y: 20, width: 40 }, bounds);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.maxX + 0.01);
  });

  it("yazı alanından geniş kutuyu alan genişliğine indirir", () => {
    const box = clampFreeBox({ x: 58, y: 8, width: 100 }, bounds);
    expect(box.width).toBeCloseTo(bounds.maxX - bounds.minX, 2);
    expect(box.x).toBeCloseTo(bounds.minX, 2);
  });

  it("yükseklik verilince alt kenarı sayfa içinde tutar", () => {
    const box = clampFreeBox({ x: 20, y: 95, width: 30 }, bounds, 25);
    expect(box.y + 25).toBeLessThanOrEqual(bounds.maxY + 0.01);
  });

  it("eksik stil değerlerini yazı alanına yerleştirir", () => {
    const box = readFreeBox({}, bounds);
    expect(box.x).toBeCloseTo(bounds.minX, 2);
    expect(box.width).toBeCloseTo(bounds.maxX - bounds.minX, 2);
  });
});

describe("snapFreeBox", () => {
  const bounds = freeBounds(book);

  it("sol kenara yaklaşınca yapışır", () => {
    const snapped = snapFreeBox({ x: bounds.minX + 0.6, y: 40, width: 30 }, bounds);
    expect(snapped.x).toBeCloseTo(bounds.minX, 5);
    expect(snapped.guides.v).toBeCloseTo(bounds.minX, 5);
  });

  it("ortaya yaklaşınca ortalar", () => {
    const snapped = snapFreeBox({ x: 35.5, y: 40, width: 30 }, bounds);
    expect(snapped.x + 15).toBeCloseTo(50, 5);
  });
});

describe("yardımcılar", () => {
  it("hazır kutu yerleşimleri yazı alanında kalır", () => {
    const bounds = freeBounds(book);
    for (const preset of boxPresets(bounds)) {
      expect(preset.x).toBeGreaterThanOrEqual(bounds.minX - 0.01);
      expect(preset.x + preset.width).toBeLessThanOrEqual(bounds.maxX + 0.01);
    }
  });

  it("metni saran görsel genişliğini sınırlar", () => {
    expect(clampWrapWidth(undefined)).toBe(46);
    expect(clampWrapWidth(5)).toBe(15);
    expect(clampWrapWidth(95)).toBe(70);
  });
});
