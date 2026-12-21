import type { BlockStyle, ContentBlock } from "@/types/domain";
import { boundsSpan, clampFreeBox, freeBounds, type FreeBounds } from "@/features/blocks/freeBounds";
import { resolvePageSpec, type PageBookFields } from "@/page/pageSpec";

/** Word benzeri yerleşim: satır içi, metni sar, serbest (önde/arkada). */
export type MediaLayoutMode = "inline" | "wrapLeft" | "wrapRight" | "freeFront" | "freeBehind";

export const MEDIA_LAYOUT_OPTIONS: { id: MediaLayoutMode; label: string }[] = [
  { id: "inline", label: "Satır içi" },
  { id: "wrapLeft", label: "Metni sar (sol)" },
  { id: "wrapRight", label: "Metni sar (sağ)" },
  { id: "freeFront", label: "Serbest (önde)" },
  { id: "freeBehind", label: "Serbest (arkada)" },
];

export function readLayoutMode(style: BlockStyle | undefined): MediaLayoutMode {
  const value = style?.placement;
  if (value === "wrapLeft" || value === "wrapRight" || value === "freeFront" || value === "freeBehind") {
    return value;
  }
  if (value === "free") return "freeFront";
  return "inline";
}

export function isFreeLayout(mode: MediaLayoutMode): boolean {
  return mode === "freeFront" || mode === "freeBehind";
}

export function isWrapLayout(mode: MediaLayoutMode): boolean {
  return mode === "wrapLeft" || mode === "wrapRight";
}

export function layoutToPlacement(mode: MediaLayoutMode): BlockStyle["placement"] {
  return mode;
}

export function findAnchorBlockId(blocks: ContentBlock[], mediaId: string): string | null {
  const index = blocks.findIndex((block) => block.id === mediaId);
  if (index < 0) return null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = blocks[i];
    if (candidate && (candidate.type === "paragraph" || candidate.type === "heading")) {
      return candidate.id;
    }
  }
  for (const candidate of blocks) {
    if (candidate.id !== mediaId && (candidate.type === "paragraph" || candidate.type === "heading")) {
      return candidate.id;
    }
  }
  return null;
}

/** Sayfa yüzdesi → mm (sayfanın sol üst köşesinden). */
export function percentToMm(
  xPercent: number,
  yPercent: number,
  widthPercent: number,
  book: PageBookFields | null | undefined,
) {
  const spec = resolvePageSpec(book);
  return {
    xMm: round((xPercent / 100) * spec.widthMm),
    yMm: round((yPercent / 100) * spec.heightMm),
    widthMm: round((widthPercent / 100) * spec.widthMm),
  };
}

export function mmToPercent(
  xMm: number,
  yMm: number,
  widthMm: number,
  book: PageBookFields | null | undefined,
) {
  const spec = resolvePageSpec(book);
  return {
    x: (xMm / spec.widthMm) * 100,
    y: (yMm / spec.heightMm) * 100,
    width: (widthMm / spec.widthMm) * 100,
  };
}

export function applyLayoutMode(
  style: BlockStyle,
  mode: MediaLayoutMode,
  blocks: ContentBlock[],
  mediaId: string,
  book?: PageBookFields | null,
): BlockStyle {
  if (mode === "inline") {
    return {
      ...style,
      placement: "inline",
      x: undefined,
      y: undefined,
      width: undefined,
      xMm: undefined,
      yMm: undefined,
      widthMm: undefined,
      heightMm: undefined,
      pageIndex: undefined,
      anchorBlockId: undefined,
    };
  }
  if (mode === "wrapLeft" || mode === "wrapRight") {
    return {
      ...style,
      placement: mode,
      x: undefined,
      y: undefined,
      width: undefined,
      xMm: undefined,
      yMm: undefined,
      widthMm: undefined,
      heightMm: undefined,
      pageIndex: undefined,
      anchorBlockId: undefined,
    };
  }
  const bounds = freeBounds(book);
  const fallback = defaultMediaStyle(mode, bounds);
  const box = clampFreeBox(
    {
      x: style.x ?? fallback.x ?? bounds.minX,
      y: style.y ?? fallback.y ?? bounds.minY,
      width: style.width ?? fallback.width ?? 40,
    },
    bounds,
  );
  const mm = percentToMm(box.x, box.y, box.width, book);
  return {
    ...style,
    placement: mode,
    ...box,
    ...mm,
    heightMm: style.heightMm,
    anchorBlockId: style.anchorBlockId ?? findAnchorBlockId(blocks, mediaId),
  };
}

export function defaultMediaStyle(mode: MediaLayoutMode = "inline", bounds?: FreeBounds): BlockStyle {
  if (mode === "inline") return { placement: "inline" };
  if (mode === "wrapLeft") return { placement: "wrapLeft" };
  if (mode === "wrapRight") return { placement: "wrapRight" };
  const area = bounds ?? freeBounds(null);
  const width = Math.min(40, boundsSpan(area));
  return {
    placement: mode,
    ...clampFreeBox({ x: area.maxX - width, y: area.minY, width }, area),
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
