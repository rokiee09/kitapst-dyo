import type { CSSProperties } from "react";
import {
  boundsSpan,
  clampFreeBox,
  clampWrapWidth,
  readFreeBox,
  type FreeBounds,
} from "@/features/blocks/freeBounds";
import type { BlockStyle, BlockType } from "@/types/domain";

export const LIST_STYLE_KEYWORDS = new Set([
  "disc",
  "circle",
  "square",
  "decimal",
  "decimal-leading-zero",
  "lower-alpha",
  "upper-alpha",
  "lower-roman",
  "upper-roman",
  "none",
]);

export const LIST_MARKER_OPTIONS = [
  { value: "", label: "Varsayılan" },
  { value: "disc", label: "• Nokta" },
  { value: "circle", label: "○ Boş daire" },
  { value: "square", label: "■ Kare" },
  { value: "decimal", label: "1. 2. 3." },
  { value: "decimal-leading-zero", label: "01. 02. 03." },
  { value: "lower-alpha", label: "a. b. c." },
  { value: "upper-alpha", label: "A. B. C." },
  { value: "lower-roman", label: "i. ii. iii." },
  { value: "upper-roman", label: "I. II. III." },
  { value: "–", label: "– Tire" },
  { value: "—", label: "— Uzun çizgi" },
  { value: "→", label: "→ Ok" },
  { value: "★", label: "★ Yıldız" },
  { value: "✦", label: "✦ Işıltı" },
  { value: "✓", label: "✓ Onay" },
  { value: "❖", label: "❖ Elmas" },
  { value: "▸", label: "▸ Üçgen" },
  { value: "▪", label: "▪ Küçük kare" },
  { value: "none", label: "İşaretsiz" },
] as const;

export function listMarkerCss(marker: string | undefined): CSSProperties {
  const value = marker?.trim();
  if (!value) return {};
  if (LIST_STYLE_KEYWORDS.has(value)) {
    return {
      ["--ks-list-type" as string]: value,
    };
  }
  const escaped = value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
  return {
    ["--ks-list-type" as string]: `"${escaped} "`,
  };
}

export const FREEABLE_TYPES: BlockType[] = ["paragraph", "heading", "image", "video", "qr"];

export const LINE_SPACINGS = [
  { value: 1, label: "1,0" },
  { value: 1.15, label: "1,15" },
  { value: 1.5, label: "1,5" },
  { value: 2, label: "2,0" },
  { value: 2.5, label: "2,5" },
  { value: 3, label: "3,0" },
] as const;

export const HEADING_SIZE_OPTIONS = [
  { value: "", label: "Varsayılan" },
  { value: "1", label: "H1" },
  { value: "2", label: "H2" },
  { value: "3", label: "H3" },
] as const;

export const HEADING_SIZE_PX: Record<1 | 2 | 3, number> = {
  1: 28,
  2: 22,
  3: 18,
};

export function parseHeadingSize(value: unknown): 1 | 2 | 3 | undefined {
  const level = typeof value === "number" ? value : Number(value);
  if (level === 1 || level === 2 || level === 3) return level;
  return undefined;
}

export function effectiveHeadingSize(style: BlockStyle | undefined, data: unknown): 1 | 2 | 3 | undefined {
  const fromStyle = parseHeadingSize(style?.headingSize);
  if (fromStyle) return fromStyle;
  if (!data || typeof data !== "object") return undefined;
  return parseHeadingSize((data as { level?: unknown }).level);
}

export const PAGE_FONTS = [
  { value: "Segoe UI", label: "Segoe UI" },
  { value: "Georgia, serif", label: "Georgia" },
  { value: "Times New Roman, serif", label: "Times" },
  { value: "Arial, sans-serif", label: "Arial" },
  { value: "Calibri, sans-serif", label: "Calibri" },
  { value: "Trebuchet MS, sans-serif", label: "Trebuchet" },
];

export function canFloat(type: BlockType): boolean {
  return FREEABLE_TYPES.includes(type);
}

export function isFree(style: BlockStyle | undefined): boolean {
  const placement = style?.placement;
  return placement === "free" || placement === "freeFront" || placement === "freeBehind";
}

export function freePageIndex(style: BlockStyle | undefined): number {
  const value = style?.pageIndex;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function freeBlocksOnPage<T extends { style: BlockStyle }>(blocks: T[], pageIndex: number): T[] {
  return blocks.filter((block) => isFree(block.style) && freePageIndex(block.style) === pageIndex);
}

/** Serbest blokların durduğu en son sayfaya kadar sayfa sayısı. */
export function pageCountWithFree<T extends { style: BlockStyle }>(flowPages: number, blocks: T[]): number {
  const lastFree = blocks.reduce(
    (max, block) => (isFree(block.style) ? Math.max(max, freePageIndex(block.style)) : max),
    -1,
  );
  return Math.max(1, flowPages, lastFree + 1);
}

export function isWrap(style: BlockStyle | undefined): boolean {
  return style?.placement === "wrapLeft" || style?.placement === "wrapRight";
}

/** Yeni serbest blok için yazı alanı içinde başlangıç kutusu. */
export function defaultFreeStyle(type: BlockType, index: number, bounds: FreeBounds): BlockStyle {
  const span = boundsSpan(bounds);
  const step = (bounds.maxY - bounds.minY) / 10;
  const y = bounds.minY + (index % 7) * step;
  if (type === "qr") {
    const width = Math.min(18, span);
    return { placement: "freeFront", ...clampFreeBox({ x: bounds.maxX - width, y: bounds.minY, width }, bounds) };
  }
  if (type === "image" || type === "video") {
    const width = Math.min(40, span);
    return { placement: "freeFront", ...clampFreeBox({ x: bounds.maxX - width, y, width }, bounds) };
  }
  return { placement: "freeFront", ...clampFreeBox({ x: bounds.minX, y, width: span }, bounds) };
}

export function blockLabel(type: BlockType): string {
  switch (type) {
    case "image":
      return "Görsel";
    case "video":
      return "Video";
    case "qr":
      return "QR";
    case "heading":
      return "Başlık";
    default:
      return "Yazı";
  }
}

export function blockBoxStyle(
  style: BlockStyle,
  free: boolean,
  type?: BlockType,
  bounds?: FreeBounds,
): CSSProperties {
  const css: CSSProperties = {
    ...(type === "heading" ? {} : listMarkerCss(style.listMarker)),
  };
  if (style.color) css.color = style.color;
  if (style.background) css.background = style.background;
  if (style.fontFamily) css.fontFamily = style.fontFamily;
  if (style.fontSize) css.fontSize = `${style.fontSize}px`;
  if (style.align) css.textAlign = style.align;
  if (style.lineHeight) css.lineHeight = style.lineHeight;
  if (style.marginTop != null || style.marginBottom != null) {
    css.marginTop = `${style.marginTop ?? 0}px`;
    css.marginBottom = `${style.marginBottom ?? 0}px`;
  }
  if (style.marginLeft != null) css.marginLeft = `${style.marginLeft}px`;
  if (style.marginRight != null) css.marginRight = `${style.marginRight}px`;
  if (style.textIndent != null) css.textIndent = `${style.textIndent}px`;
  if (free) {
    const box = bounds
      ? readFreeBox(style, bounds)
      : { x: style.x ?? 6, y: style.y ?? 8, width: style.width ?? 88 };
    css.position = "absolute";
    css.left = `${box.x}%`;
    css.top = `${box.y}%`;
    css.width = `${box.width}%`;
    css.boxSizing = "border-box";
    css.zIndex = style.placement === "freeBehind" ? 1 : 4;
  } else if (style.placement === "wrapLeft") {
    const width = `${clampWrapWidth(style.width)}%`;
    css.float = "left";
    css.clear = "left";
    css.width = width;
    css.maxWidth = width;
    css.margin = "0 16px 12px 0";
  } else if (style.placement === "wrapRight") {
    const width = `${clampWrapWidth(style.width)}%`;
    css.float = "right";
    css.clear = "right";
    css.width = width;
    css.maxWidth = width;
    css.margin = "0 0 12px 16px";
  }
  return css;
}
