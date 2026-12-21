import { pagePixels, resolvePageSpec, type PageBookFields } from "@/page/pageSpec";

/**
 * Serbest blok koordinatları sayfanın tamamına göre yüzdedir (sol üst = 0,0).
 * Yazı alanı, kitap ayarlarındaki sayfa ölçüsü ve kenar boşluklarından hesaplanır;
 * serbest bloklar bu alanın içinde tutulur.
 */
export interface FreeBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface FreeBox {
  x: number;
  y: number;
  width: number;
}

export const MIN_FREE_WIDTH = 8;
export const WRAP_WIDTH_DEFAULT = 46;
export const WRAP_WIDTH_MIN = 15;
export const WRAP_WIDTH_MAX = 70;

export function freeBounds(book: PageBookFields | null | undefined): FreeBounds {
  const px = pagePixels(resolvePageSpec(book));
  const width = Math.max(px.width, 1);
  const height = Math.max(px.height, 1);
  return {
    minX: (px.paddingLeft / width) * 100,
    maxX: 100 - (px.paddingRight / width) * 100,
    minY: (px.paddingTop / height) * 100,
    maxY: 100 - (px.paddingBottom / height) * 100,
  };
}

export function boundsSpan(bounds: FreeBounds): number {
  return Math.max(1, bounds.maxX - bounds.minX);
}

/** Kutuyu yazı alanına sığdırır. heightPercent verilirse alt kenar da sayfa içinde kalır. */
export function clampFreeBox(box: FreeBox, bounds: FreeBounds, heightPercent = 0): FreeBox {
  const span = boundsSpan(bounds);
  const width = Math.min(span, Math.max(Math.min(MIN_FREE_WIDTH, span), finite(box.width, span)));
  const x = Math.min(bounds.maxX - width, Math.max(bounds.minX, finite(box.x, bounds.minX)));
  const lowest = Math.max(bounds.minY, bounds.maxY - Math.max(0, heightPercent));
  const y = Math.min(lowest, Math.max(bounds.minY, finite(box.y, bounds.minY)));
  return { x: round(x), y: round(y), width: round(width) };
}

/** Kayıtlı stilden kutu okur; eksik değerler yazı alanının sol üstüne ve tam genişliğe düşer. */
export function readFreeBox(
  style: { x?: number; y?: number; width?: number } | undefined,
  bounds: FreeBounds,
): FreeBox {
  return clampFreeBox(
    {
      x: style?.x ?? bounds.minX,
      y: style?.y ?? bounds.minY,
      width: style?.width ?? boundsSpan(bounds),
    },
    bounds,
  );
}

export function clampWrapWidth(width: number | undefined): number {
  const value = typeof width === "number" && Number.isFinite(width) ? width : WRAP_WIDTH_DEFAULT;
  return Math.min(WRAP_WIDTH_MAX, Math.max(WRAP_WIDTH_MIN, value));
}

/** Yazı alanının kenarlarına ve ortasına yapışma. Kılavuz konumları sayfa yüzdesidir. */
export function snapFreeBox(
  box: FreeBox,
  bounds: FreeBounds,
  heightPercent = 0,
  threshold = 1.2,
): FreeBox & { guides: { v?: number; h?: number } } {
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  let x = box.x;
  let y = box.y;
  let v: number | undefined;
  let h: number | undefined;

  if (Math.abs(box.x - bounds.minX) < threshold) {
    x = bounds.minX;
    v = bounds.minX;
  } else if (Math.abs(box.x + box.width - bounds.maxX) < threshold) {
    x = bounds.maxX - box.width;
    v = bounds.maxX;
  } else if (Math.abs(box.x + box.width / 2 - centerX) < threshold) {
    x = centerX - box.width / 2;
    v = centerX;
  }

  if (Math.abs(box.y - bounds.minY) < threshold) {
    y = bounds.minY;
    h = bounds.minY;
  } else if (heightPercent > 0 && Math.abs(box.y + heightPercent - bounds.maxY) < threshold) {
    y = bounds.maxY - heightPercent;
    h = bounds.maxY;
  } else if (heightPercent > 0 && Math.abs(box.y + heightPercent / 2 - centerY) < threshold) {
    y = centerY - heightPercent / 2;
    h = centerY;
  }

  return { x, y, width: box.width, guides: { v, h } };
}

export function boxPresets(bounds: FreeBounds) {
  const span = boundsSpan(bounds);
  return [
    { id: "left", label: "Sol", x: bounds.minX, width: span * 0.48 },
    { id: "center", label: "Orta", x: bounds.minX + span * 0.1, width: span * 0.8 },
    { id: "right", label: "Sağ", x: bounds.maxX - span * 0.48, width: span * 0.48 },
    { id: "full", label: "Tam", x: bounds.minX, width: span },
  ] as const;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
