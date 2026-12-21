import { isFree } from "@/features/blocks/blockStyle";
import {
  MIN_FREE_WIDTH,
  WRAP_WIDTH_MAX,
  WRAP_WIDTH_MIN,
  clampFreeBox,
  clampWrapWidth,
  freeBounds,
  readFreeBox,
  snapFreeBox,
  type FreeBox,
} from "@/features/blocks/freeBounds";
import { findAnchorBlockId, percentToMm } from "@/features/blocks/mediaLayout";
import { useEditorStore } from "@/stores/editorStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { BlockStyle, ContentBlock } from "@/types/domain";

type FreePlacement = "freeFront" | "freeBehind";

function blockElement(blockId: string): HTMLElement | null {
  return document.getElementById(`block-${blockId}`);
}

function pageOf(element: Element | null): HTMLElement | null {
  return (element?.closest(".book-page") as HTMLElement | null) ?? null;
}

/** İmlece en yakın sayfa. Sayfa aralarında ve kenar dışında da en yakın sayfayı verir. */
function pageAtPoint(scope: ParentNode, clientX: number, clientY: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const page of Array.from(scope.querySelectorAll<HTMLElement>(".book-page"))) {
    const rect = page.getBoundingClientRect();
    const dx = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
    const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      best = page;
      bestDistance = distance;
    }
  }
  return best;
}

const EDGE_SCROLL_ZONE = 56;
const EDGE_SCROLL_STEP = 18;

/** İmleç kaydırma alanının üst ya da alt kenarına yaklaşınca kaydırılacak miktar. */
function edgeScrollDelta(scroller: HTMLElement, clientY: number): number {
  const rect = scroller.getBoundingClientRect();
  if (clientY < rect.top + EDGE_SCROLL_ZONE) {
    const strength = Math.min(1, (rect.top + EDGE_SCROLL_ZONE - clientY) / EDGE_SCROLL_ZONE);
    return -Math.ceil(EDGE_SCROLL_STEP * strength);
  }
  if (clientY > rect.bottom - EDGE_SCROLL_ZONE) {
    const strength = Math.min(1, (clientY - (rect.bottom - EDGE_SCROLL_ZONE)) / EDGE_SCROLL_ZONE);
    return Math.ceil(EDGE_SCROLL_STEP * strength);
  }
  return 0;
}

function pageIndexOf(page: HTMLElement): number {
  return Number(page.dataset.pageIndex ?? 0) || 0;
}

/** Bloğun sayfada kapladığı alan; düzenleme düğmeleri ölçüye girmez. */
function extentRect(wrapper: HTMLElement): DOMRect {
  const extent = wrapper.querySelector<HTMLElement>("[data-free-extent]") ?? wrapper;
  return extent.getBoundingClientRect();
}

function findBlock(blockId: string): ContentBlock | undefined {
  return useEditorStore.getState().blocks.find((item) => item.id === blockId);
}

/** Bloğun bulunduğu sayfaya göre yüzde cinsinden kutusu. */
export function measureBlockBox(blockId: string): (FreeBox & { height: number; pageIndex: number }) | null {
  const wrapper = blockElement(blockId);
  const page = pageOf(wrapper);
  if (!wrapper || !page) return null;
  const pageRect = page.getBoundingClientRect();
  const rect = extentRect(wrapper);
  const width = Math.max(pageRect.width, 1);
  const height = Math.max(pageRect.height, 1);
  return {
    x: ((rect.left - pageRect.left) / width) * 100,
    y: ((rect.top - pageRect.top) / height) * 100,
    width: (rect.width / width) * 100,
    height: (rect.height / height) * 100,
    pageIndex: pageIndexOf(page),
  };
}

function writeFreeBox(blockId: string, box: FreeBox, pageIndex: number, placement?: FreePlacement) {
  const block = findBlock(blockId);
  if (!block) return;
  const book = useWorkspaceStore.getState().book;
  const styleNow = block.style;
  const mm = percentToMm(box.x, box.y, box.width, book);
  const style: BlockStyle = {
    ...styleNow,
    placement: placement ?? (styleNow.placement === "freeBehind" ? "freeBehind" : "freeFront"),
    ...box,
    ...mm,
    pageIndex,
    anchorBlockId: styleNow.anchorBlockId ?? findAnchorBlockId(useEditorStore.getState().blocks, blockId),
  };
  useEditorStore.getState().updateBlockLocal(blockId, { style });
}

/** Akıştaki bloğu durduğu yerde serbest hale getirir. */
export function liftBlockInPlace(blockId: string, placement: FreePlacement = "freeFront"): boolean {
  const measured = measureBlockBox(blockId);
  if (!measured) return false;
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const box = clampFreeBox(measured, bounds, measured.height);
  writeFreeBox(blockId, box, measured.pageIndex, placement);
  useEditorStore.getState().scheduleSave(blockId);
  return true;
}

/** Boyut değiştikten sonra bloğun alt kenarını sayfa içine geri alır. */
export function settleFreeBlock(blockId: string) {
  const block = findBlock(blockId);
  if (!block || !isFree(block.style)) return;
  const measured = measureBlockBox(blockId);
  if (!measured) return;
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const current = readFreeBox(block.style, bounds);
  const box = clampFreeBox(current, bounds, measured.height);
  if (box.x === block.style.x && box.y === block.style.y && box.width === block.style.width) return;
  writeFreeBox(blockId, box, measured.pageIndex);
  useEditorStore.getState().scheduleSave(blockId);
}

export function settleFreeBlockSoon(blockId: string) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => settleFreeBlock(blockId));
  });
}

/** Serbest bloğu ok tuşlarıyla kaydırır (yüzde adım). */
export function nudgeFreeBlock(blockId: string, dx: number, dy: number) {
  const block = findBlock(blockId);
  if (!block || !isFree(block.style)) return;
  const measured = measureBlockBox(blockId);
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const current = readFreeBox(block.style, bounds);
  const box = clampFreeBox(
    { x: current.x + dx, y: current.y + dy, width: current.width },
    bounds,
    measured?.height ?? 0,
  );
  writeFreeBox(blockId, box, measured?.pageIndex ?? block.style.pageIndex ?? 0);
  useEditorStore.getState().scheduleSave(blockId);
}

function createGuides() {
  const vertical = document.createElement("div");
  const horizontal = document.createElement("div");
  vertical.style.cssText =
    "position:absolute;top:0;bottom:0;width:1px;background:rgba(14,165,233,.85);z-index:50;pointer-events:none";
  horizontal.style.cssText =
    "position:absolute;left:0;right:0;height:1px;background:rgba(14,165,233,.85);z-index:50;pointer-events:none";
  return {
    show(page: HTMLElement, guides: { v?: number; h?: number }) {
      if (guides.v != null) {
        vertical.style.left = `${guides.v}%`;
        if (vertical.parentElement !== page) page.appendChild(vertical);
      } else {
        vertical.remove();
      }
      if (guides.h != null) {
        horizontal.style.top = `${guides.h}%`;
        if (horizontal.parentElement !== page) page.appendChild(horizontal);
      } else {
        horizontal.remove();
      }
    },
    clear() {
      vertical.remove();
      horizontal.remove();
    },
  };
}

/**
 * Bloğu fareyle sayfada taşır. Akıştaki blok ilk harekette serbest hale gelir.
 * Konum her zaman yazı alanının içinde kalır; sayfalar arasında taşınabilir.
 */
export function beginFreeDrag(options: { blockId: string; clientX: number; clientY: number; threshold?: number }) {
  const { blockId, clientX, clientY } = options;
  const threshold = options.threshold ?? 4;
  const start = measureBlockBox(blockId);
  const startPage = pageOf(blockElement(blockId));
  if (!start || !startPage) return;
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const startRect = startPage.getBoundingClientRect();
  const grabX = ((clientX - startRect.left) / Math.max(startRect.width, 1)) * 100 - start.x;
  const grabY = ((clientY - startRect.top) / Math.max(startRect.height, 1)) * 100 - start.y;
  const width = clampFreeBox(start, bounds).width;
  const guides = createGuides();
  const previousSelect = document.body.style.userSelect;
  const scroller = startPage.closest<HTMLElement>(".paper-scroll");
  const scope: ParentNode = scroller ?? document;
  let moved = false;
  let pointer = { x: clientX, y: clientY };
  let scrollFrame = 0;

  function place() {
    const live = blockElement(blockId);
    const page = pageAtPoint(scope, pointer.x, pointer.y) ?? pageOf(live);
    if (!page) return;
    const rect = page.getBoundingClientRect();
    const pageWidth = Math.max(rect.width, 1);
    const pageHeight = Math.max(rect.height, 1);
    const height = live ? (extentRect(live).height / pageHeight) * 100 : start!.height;
    const raw = {
      x: ((pointer.x - rect.left) / pageWidth) * 100 - grabX,
      y: ((pointer.y - rect.top) / pageHeight) * 100 - grabY,
      width,
    };
    const snapped = snapFreeBox(raw, bounds, height);
    const box = clampFreeBox(snapped, bounds, height);
    writeFreeBox(blockId, box, pageIndexOf(page));
    guides.show(page, snapped.guides);
  }

  /** İmleç kenarda beklerken sayfayı kaydırır; böylece blok görünmeyen sayfaya da taşınır. */
  function scrollStep() {
    scrollFrame = 0;
    if (!moved || !scroller) return;
    const delta = edgeScrollDelta(scroller, pointer.y);
    if (delta === 0) return;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + delta;
    if (scroller.scrollTop === before) return;
    place();
    scrollFrame = window.requestAnimationFrame(scrollStep);
  }

  function onMove(event: PointerEvent) {
    if (!moved && Math.hypot(event.clientX - clientX, event.clientY - clientY) < threshold) return;
    if (!moved) {
      moved = true;
      document.body.style.userSelect = "none";
    }
    event.preventDefault();
    pointer = { x: event.clientX, y: event.clientY };
    place();
    if (!scrollFrame) scrollFrame = window.requestAnimationFrame(scrollStep);
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    guides.clear();
    if (!moved) return;
    document.body.style.userSelect = previousSelect;
    useEditorStore.getState().scheduleSave(blockId);
    settleFreeBlockSoon(blockId);
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

export type ResizeEdge = "e" | "w" | "se";

/**
 * Genişlik tutamacı. Serbest blokta kutu yazı alanının içinde kalır ve oran korunarak
 * alt kenar sayfayı aşmaz; metni saran ve satır içi blokta genişlik yazı alanına göredir.
 */
export function beginWidthResize(options: {
  blockId: string;
  edge: ResizeEdge;
  clientX: number;
  /** Serbest blokta yükseklik genişlikle birlikte büyür (görsel, video). */
  keepRatio?: boolean;
  /** Satır içi ortalanmış blok iki yana birlikte büyür. */
  centered?: boolean;
  /** Satır içi blokta genişliği veriye yazar. */
  writeInlineWidth?: (width: number) => void;
  /** Serbest ve saran blokta veriyle eşitlemek için. */
  onWidth?: (width: number) => void;
  onEnd?: () => void;
}) {
  const { blockId, edge, clientX } = options;
  const block = findBlock(blockId);
  const wrapper = blockElement(blockId);
  const page = pageOf(wrapper);
  if (!block || !wrapper || !page) return;
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const pageRect = page.getBoundingClientRect();
  const pageWidth = Math.max(pageRect.width, 1);
  const pageHeight = Math.max(pageRect.height, 1);
  const extent = extentRect(wrapper);
  const free = isFree(block.style);
  const wrap = block.style.placement === "wrapLeft" || block.style.placement === "wrapRight";
  const contentWidth = Math.max(((bounds.maxX - bounds.minX) / 100) * pageWidth, 1);
  const origin = free ? readFreeBox(block.style, bounds) : null;
  const ratio = extent.width > 0 ? extent.height / extent.width : 0;
  const pageIndex = pageIndexOf(page);
  const startInline = (extent.width / contentWidth) * 100;
  const startWrap = clampWrapWidth(block.style.width);
  const previousSelect = document.body.style.userSelect;
  document.body.style.userSelect = "none";

  function onMove(event: PointerEvent) {
    event.preventDefault();
    const dxPx = event.clientX - clientX;
    const signedPx = edge === "w" ? -dxPx : dxPx;
    if (origin) {
      const delta = (signedPx / pageWidth) * 100;
      const heightPerWidth = options.keepRatio ? ratio * (pageWidth / pageHeight) : 0;
      const byHeight = heightPerWidth > 0 ? (bounds.maxY - origin.y) / heightPerWidth : Number.POSITIVE_INFINITY;
      const right = origin.x + origin.width;
      const room = edge === "w" ? right - bounds.minX : bounds.maxX - origin.x;
      const limit = Math.max(MIN_FREE_WIDTH, Math.min(room, byHeight));
      const width = Math.min(limit, Math.max(MIN_FREE_WIDTH, origin.width + delta));
      const x = edge === "w" ? right - width : origin.x;
      const box = clampFreeBox({ x, y: origin.y, width }, bounds);
      writeFreeBox(blockId, box, pageIndex);
      options.onWidth?.(box.width);
      return;
    }
    if (wrap) {
      const width = Math.min(WRAP_WIDTH_MAX, Math.max(WRAP_WIDTH_MIN, startWrap + (signedPx / contentWidth) * 100));
      const current = findBlock(blockId);
      if (!current) return;
      useEditorStore.getState().updateBlockLocal(blockId, {
        style: { ...current.style, width: Math.round(width) },
      });
      options.onWidth?.(Math.round(width));
      return;
    }
    const grow = options.centered ? 2 : 1;
    const width = Math.min(100, Math.max(MIN_FREE_WIDTH, startInline + (signedPx / contentWidth) * 100 * grow));
    options.writeInlineWidth?.(Math.round(width));
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    document.body.style.userSelect = previousSelect;
    useEditorStore.getState().scheduleSave(blockId);
    if (free) settleFreeBlockSoon(blockId);
    options.onEnd?.();
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

/** Genişliği doğrudan ayarlar (kaydırıcı). Serbest blokta yazı alanını aşmaz. */
export function setFreeWidth(blockId: string, width: number): number | null {
  const block = findBlock(blockId);
  if (!block || !isFree(block.style)) return null;
  const bounds = freeBounds(useWorkspaceStore.getState().book);
  const current = readFreeBox(block.style, bounds);
  const limit = bounds.maxX - current.x;
  const box = clampFreeBox({ ...current, width: Math.min(limit, width) }, bounds);
  writeFreeBox(blockId, box, block.style.pageIndex ?? 0);
  useEditorStore.getState().scheduleSave(blockId);
  settleFreeBlockSoon(blockId);
  return box.width;
}

/** Seçili bloğun bulunduğu sayfa ve hemen altı; yeni serbest blok buraya konur. */
export function insertionPoint(): { pageIndex: number; y: number | null } {
  const selectedId = useEditorStore.getState().selectedBlockId;
  const measured = selectedId ? measureBlockBox(selectedId) : null;
  if (measured) return { pageIndex: measured.pageIndex, y: measured.y + measured.height };
  const pages = Array.from(document.querySelectorAll<HTMLElement>(".book-page[data-page-index]"));
  const middle = window.innerHeight / 2;
  let best: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const page of pages) {
    const rect = page.getBoundingClientRect();
    const distance = middle < rect.top ? rect.top - middle : middle > rect.bottom ? middle - rect.bottom : 0;
    if (distance < bestDistance) {
      best = page;
      bestDistance = distance;
    }
  }
  return { pageIndex: best ? pageIndexOf(best) : 0, y: null };
}
