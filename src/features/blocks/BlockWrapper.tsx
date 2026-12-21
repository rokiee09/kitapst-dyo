import {
  useEffect,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Copy, GripVertical, Move, Trash2 } from "lucide-react";
import { InsertBlockButton } from "@/features/blocks/InsertBlockButton";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  blockBoxStyle,
  canFloat,
  clampBox,
  defaultFreeStyle,
  effectiveHeadingSize,
  isFree,
  snapPercent,
} from "@/features/blocks/blockStyle";
import { findAnchorBlockId, percentToMm, snapGuides } from "@/features/blocks/mediaLayout";
import { useEditorStore } from "@/stores/editorStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { BlockStyle, ContentBlock } from "@/types/domain";

interface BlockWrapperProps {
  block: ContentBlock;
  children: ReactNode;
  editable: boolean;
  pageFit?: "next-page" | "kept";
}

export function BlockWrapper({ block, children, editable, pageFit }: BlockWrapperProps) {
  const selected = useEditorStore((state) => state.selectedBlockId === block.id);
  const locateHere = useEditorStore((state) => state.locateQuery?.blockId === block.id);
  const free = isFree(block.style);
  const book = useWorkspaceStore((state) => state.book);
  const [guides, setGuides] = useState<{ v?: number; h?: number; page: Element | null }>({
    page: null,
  });
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
    disabled: !editable || free,
  });

  const behind = block.style.placement === "freeBehind";
  const style: CSSProperties = {
    ...blockBoxStyle(block.style, free, block.type),
    transform: free ? undefined : CSS.Transform.toString(transform),
    transition: free ? undefined : transition,
    zIndex: free ? (selected ? (behind ? 3 : 12) : behind ? 1 : 6) : undefined,
  };

  function currentStyle(): BlockStyle {
    return useEditorStore.getState().blocks.find((item) => item.id === block.id)?.style ?? block.style;
  }

  function freePlacement(styleNow: BlockStyle): BlockStyle["placement"] {
    if (styleNow.placement === "freeBehind") return "freeBehind";
    return "freeFront";
  }

  function withMm(styleNow: BlockStyle, boxed: { x: number; y: number; width: number }): BlockStyle {
    const mm = percentToMm(boxed.x, boxed.y, boxed.width, book);
    const blocks = useEditorStore.getState().blocks;
    return {
      ...styleNow,
      placement: freePlacement(styleNow),
      ...boxed,
      xMm: mm.xMm,
      yMm: mm.yMm,
      widthMm: mm.widthMm,
      anchorBlockId: styleNow.anchorBlockId ?? findAnchorBlockId(blocks, block.id),
    };
  }

  function patchStyle(next: BlockStyle) {
    useEditorStore.getState().updateBlockLocal(block.id, { style: next });
    useEditorStore.getState().scheduleSave(block.id);
  }

  function enableFree() {
    const index = useEditorStore.getState().blocks.findIndex((item) => item.id === block.id);
    const base = defaultFreeStyle(block.type, Math.max(0, index));
    const blocks = useEditorStore.getState().blocks;
    const mm = percentToMm(base.x ?? 58, base.y ?? 8, base.width ?? 36, book);
    patchStyle({
      ...currentStyle(),
      ...base,
      xMm: mm.xMm,
      yMm: mm.yMm,
      widthMm: mm.widthMm,
      anchorBlockId: findAnchorBlockId(blocks, block.id),
    });
  }

  function disableFree() {
    const styleNow = currentStyle();
    const media = block.type === "image" || block.type === "video";
    patchStyle({
      ...styleNow,
      placement: media ? "inline" : "flow",
      x: undefined,
      y: undefined,
      width: undefined,
      xMm: undefined,
      yMm: undefined,
      widthMm: undefined,
      heightMm: undefined,
      anchorBlockId: undefined,
    });
  }

  function startMove(event: ReactPointerEvent<HTMLElement>) {
    if (!editable || !free) return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, button, a, [contenteditable='true']")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const page = event.currentTarget.closest(".book-page");
    if (!page) return;
    const surface = page;
    const startX = event.clientX;
    const startY = event.clientY;
    const orig = currentStyle();
    const origX = orig.x ?? 6;
    const origY = orig.y ?? 8;
    const origW = orig.width ?? 88;

    function onMove(moveEvent: PointerEvent) {
      const hover = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest(".book-page") ?? surface;
      const rect = hover.getBoundingClientRect();
      const pageIndex = Number((hover as HTMLElement).dataset.pageIndex ?? 0) || 0;
      const samePage = hover === surface;
      const dx = samePage ? ((moveEvent.clientX - startX) / Math.max(rect.width, 1)) * 100 : 0;
      const dy = samePage ? ((moveEvent.clientY - startY) / Math.max(rect.height, 1)) * 100 : 0;
      const nextX = samePage ? origX + dx : ((moveEvent.clientX - rect.left) / Math.max(rect.width, 1)) * 100 - origW / 2;
      const nextY = samePage ? origY + dy : ((moveEvent.clientY - rect.top) / Math.max(rect.height, 1)) * 100;
      const snapped = snapGuides(nextX, nextY, origW);
      const boxed = clampBox(snapped.x, snapped.y, origW);
      const styleNow = currentStyle();
      useEditorStore.getState().updateBlockLocal(block.id, {
        style: { ...withMm(styleNow, boxed), pageIndex },
      });
      setGuides({ ...snapped.guides, page: hover });
    }

    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setGuides({ page: null });
      useEditorStore.getState().scheduleSave(block.id);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>, edge: "e" | "w" | "se") {
    if (!editable || !free) return;
    event.preventDefault();
    event.stopPropagation();
    const page = event.currentTarget.closest(".book-page");
    if (!page) return;
    const surface = page;
    const startX = event.clientX;
    const orig = currentStyle();
    const origX = orig.x ?? 6;
    const origY = orig.y ?? 8;
    const origW = orig.width ?? 88;

    function onMove(moveEvent: PointerEvent) {
      const rect = surface.getBoundingClientRect();
      const dx = ((moveEvent.clientX - startX) / Math.max(rect.width, 1)) * 100;
      const width = edge === "w" ? origW - dx : origW + dx;
      const x = edge === "w" ? origX + dx : origX;
      const snapped = snapGuides(x, origY, width);
      const boxed = clampBox(snapPercent(snapped.x), origY, snapPercent(width));
      const styleNow = currentStyle();
      useEditorStore.getState().updateBlockLocal(block.id, {
        style: withMm(styleNow, boxed),
      });
      setGuides({ v: snapped.guides.v, h: snapped.guides.h, page: surface });
    }

    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setGuides({ page: null });
      useEditorStore.getState().scheduleSave(block.id);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  useEffect(() => {
    if (!editable || !selected || !free) return;
    function onKey(event: KeyboardEvent) {
      if (!event.altKey) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const step = event.shiftKey ? 5 : 1;
      const styleNow = currentStyle();
      let x = styleNow.x ?? 6;
      let y = styleNow.y ?? 8;
      const width = styleNow.width ?? 88;
      if (event.key === "ArrowLeft") x -= step;
      if (event.key === "ArrowRight") x += step;
      if (event.key === "ArrowUp") y -= step;
      if (event.key === "ArrowDown") y += step;
      patchStyle(withMm(styleNow, clampBox(x, y, width)));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, selected, free, block.id, book]);

  useEffect(() => {
    if (!locateHere) return;
    document.getElementById(`block-${block.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [locateHere, block.id]);

  const guidePortal =
    guides.page && (guides.v != null || guides.h != null)
      ? createPortal(
          <>
            {guides.v != null ? (
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-50 w-px bg-sky-500/80"
                style={{ left: `${guides.v}%` }}
              />
            ) : null}
            {guides.h != null ? (
              <div
                className="pointer-events-none absolute left-0 right-0 z-50 h-px bg-sky-500/80"
                style={{ top: `${guides.h}%` }}
              />
            ) : null}
          </>,
          guides.page,
        )
      : null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-list-marker={block.type === "heading" ? undefined : block.style.listMarker?.trim() || undefined}
      data-block-kind={block.type}
      data-text-style={block.style.textStyle}
      data-heading-size={block.style.fontSize ? undefined : effectiveHeadingSize(block.style, block.data)}
      data-block-font={block.style.fontSize ? "" : undefined}
      data-spaced={block.style.marginTop != null || block.style.marginBottom != null ? "" : undefined}
      id={`block-${block.id}`}
      data-block-id={block.id}
      className={cn(
        "group relative rounded-md px-0",
        block.style.marginTop != null || block.style.marginBottom != null ? "py-0" : "py-1",
        selected && !free && "ring-2 ring-blue-500",
        pageFit && !selected && "ring-1 ring-amber-400",
        locateHere && "ring-2 ring-amber-400",
        isDragging && "opacity-70",
        free && "cursor-grab rounded-sm p-0 active:cursor-grabbing",
        selected && free && "outline outline-1 outline-blue-500/80",
        block.style.align === "center" && "text-center",
        block.style.align === "right" && "text-right",
        block.style.align === "justify" && "text-justify",
        block.style.padding === "sm" && "py-0.5",
        block.style.padding === "lg" && "py-4",
      )}
      onClick={() => useEditorStore.getState().selectBlock(block.id)}
      onPointerDown={free && editable ? startMove : undefined}
    >
      {guidePortal}
      {pageFit ? (
        <p className="pointer-events-none absolute -top-3 left-2 z-10 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
          {pageFit === "next-page" ? "Sonraki sayfaya alındı, düzen korundu" : "Sayfadan uzun, bölünmeden bırakıldı"}
        </p>
      ) : null}
      {editable && !free ? (
        <div className="absolute -left-7 top-2 hidden flex-col items-center gap-1 group-hover:flex">
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded text-[#94a3b8] hover:bg-[#e8e0d0]"
            aria-label="Sıralamayı değiştir"
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} />
          </button>
        </div>
      ) : null}

      <div>{children}</div>

      {editable && free && selected && block.type !== "image" && block.type !== "video" ? (
        <>
          <button
            type="button"
            aria-label="Soldan boyut"
            className="absolute top-1/2 left-0 z-20 h-6 w-1.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "w")}
          />
          <button
            type="button"
            aria-label="Sağdan boyut"
            className="absolute top-1/2 right-0 z-20 h-6 w-1.5 -translate-y-1/2 translate-x-1/2 cursor-ew-resize rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "e")}
          />
          <button
            type="button"
            aria-label="Köşeden boyut"
            className="absolute right-0 bottom-0 z-20 h-2.5 w-2.5 translate-x-1/2 translate-y-1/2 cursor-nwse-resize rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "se")}
          />
        </>
      ) : null}

      {editable && selected && block.type !== "image" && block.type !== "video" ? (
        <div className="absolute -top-9 left-0 z-30 flex gap-1 rounded bg-white/95 p-0.5 shadow">
          {canFloat(block.type) ? (
            <Button
              size="sm"
              variant="paper"
              title={free ? "Standart akışa al" : "Sayfada serbest taşı"}
              onClick={() => (free ? disableFree() : enableFree())}
            >
              <Move size={12} />
              {free ? "Akış" : "Taşı"}
            </Button>
          ) : null}
          <InsertBlockButton afterBlockId={block.id} size="icon" />
          <Button
            size="icon"
            variant="paper"
            onClick={() => void useEditorStore.getState().duplicateBlock(block.id)}
            aria-label="Çoğalt"
          >
            <Copy size={12} />
          </Button>
          <Button
            size="icon"
            variant="paper"
            onClick={() => void useEditorStore.getState().removeBlock(block.id)}
            aria-label="Sil"
          >
            <Trash2 size={12} />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
