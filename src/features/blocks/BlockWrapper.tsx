import {
  useEffect,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Copy, GripVertical, Move, Trash2 } from "lucide-react";
import { InsertBlockButton } from "@/features/blocks/InsertBlockButton";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { blockBoxStyle, canFloat, effectiveHeadingSize, isFree } from "@/features/blocks/blockStyle";
import { freeBounds } from "@/features/blocks/freeBounds";
import {
  beginFreeDrag,
  beginWidthResize,
  liftBlockInPlace,
  nudgeFreeBlock,
  type ResizeEdge,
} from "@/features/blocks/freeDrag";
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
  const media = block.type === "image" || block.type === "video";
  const floatable = canFloat(block.type);
  const book = useWorkspaceStore((state) => state.book);
  const bounds = freeBounds(book);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
    disabled: !editable || free,
  });

  const behind = block.style.placement === "freeBehind";
  const style: CSSProperties = {
    ...blockBoxStyle(block.style, free, block.type, bounds),
    transform: free ? undefined : CSS.Transform.toString(transform),
    transition: free ? undefined : transition,
    zIndex: free ? (selected ? (behind ? 3 : 12) : behind ? 1 : 6) : undefined,
  };

  function currentStyle(): BlockStyle {
    return useEditorStore.getState().blocks.find((item) => item.id === block.id)?.style ?? block.style;
  }

  function disableFree() {
    useEditorStore.getState().updateBlockLocal(block.id, {
      style: {
        ...currentStyle(),
        placement: media ? "inline" : "flow",
        x: undefined,
        y: undefined,
        width: undefined,
        xMm: undefined,
        yMm: undefined,
        widthMm: undefined,
        heightMm: undefined,
        pageIndex: undefined,
        anchorBlockId: undefined,
      },
    });
    useEditorStore.getState().scheduleSave(block.id);
  }

  function startMove(event: ReactPointerEvent<HTMLElement>) {
    if (!editable || !free || event.button !== 0) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("input, textarea, select, button, a, video, iframe, [contenteditable='true']")
    ) {
      return;
    }
    event.preventDefault();
    useEditorStore.getState().selectBlock(block.id);
    beginFreeDrag({ blockId: block.id, clientX: event.clientX, clientY: event.clientY, threshold: 3 });
  }

  function startHandleDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!editable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    useEditorStore.getState().selectBlock(block.id);
    beginFreeDrag({ blockId: block.id, clientX: event.clientX, clientY: event.clientY, threshold: 3 });
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>, edge: ResizeEdge) {
    if (!editable || !free || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    beginWidthResize({ blockId: block.id, edge, clientX: event.clientX });
  }

  useEffect(() => {
    if (!editable || !selected || !free) return;
    function onKey(event: KeyboardEvent) {
      if (!event.altKey) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const step = event.shiftKey ? 5 : 1;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      nudgeFreeBlock(block.id, dx, dy);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, selected, free, block.id]);

  useEffect(() => {
    if (!locateHere) return;
    document.getElementById(`block-${block.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [locateHere, block.id]);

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
        free && "rounded-sm p-0",
        free && editable && !selected && "hover:outline hover:outline-1 hover:outline-dashed hover:outline-blue-400/70",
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
      {pageFit ? (
        <p className="pointer-events-none absolute -top-3 left-2 z-10 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
          {pageFit === "next-page" ? "Sonraki sayfaya alındı, düzen korundu" : "Sayfadan uzun, bölünmeden bırakıldı"}
        </p>
      ) : null}
      {editable && !free ? (
        <div
          className={cn(
            "absolute top-1.5 hidden items-center gap-0.5 group-hover:flex",
            floatable ? "-left-[52px]" : "-left-7",
            selected && "flex",
          )}
        >
          {floatable ? (
            <button
              type="button"
              className="flex h-6 w-6 cursor-grab touch-none items-center justify-center rounded text-blue-600 hover:bg-blue-100 active:cursor-grabbing"
              aria-label="Sayfada serbest taşı"
              title="Sürükleyin: sayfada istediğiniz yere taşıyın"
              onPointerDown={startHandleDrag}
              onClick={(event) => event.stopPropagation()}
            >
              <Move size={13} />
            </button>
          ) : null}
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded text-[#94a3b8] hover:bg-[#e8e0d0]"
            aria-label="Sıralamayı değiştir"
            title="Sürükleyin: satır sırasını değiştirin"
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} />
          </button>
        </div>
      ) : null}
      {editable && free ? (
        <button
          type="button"
          className={cn(
            "absolute -left-3 -top-3 z-30 flex h-6 w-6 cursor-grab touch-none items-center justify-center rounded-full border border-blue-500 bg-white text-blue-600 shadow active:cursor-grabbing",
            !selected && "opacity-0 group-hover:opacity-100",
          )}
          aria-label="Taşı"
          title="Sürükleyin: sayfada taşıyın (Alt+ok ile ince ayar)"
          onPointerDown={startHandleDrag}
          onClick={(event) => event.stopPropagation()}
        >
          <Move size={12} />
        </button>
      ) : null}

      <div>{children}</div>

      {editable && free && selected && !media ? (
        <>
          <button
            type="button"
            aria-label="Soldan boyut"
            className="absolute top-1/2 left-0 z-20 h-6 w-1.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "w")}
          />
          <button
            type="button"
            aria-label="Sağdan boyut"
            className="absolute top-1/2 right-0 z-20 h-6 w-1.5 -translate-y-1/2 translate-x-1/2 cursor-ew-resize touch-none rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "e")}
          />
          <button
            type="button"
            aria-label="Köşeden boyut"
            className="absolute right-0 bottom-0 z-20 h-2.5 w-2.5 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none rounded-sm border border-blue-500 bg-white"
            onPointerDown={(event) => startResize(event, "se")}
          />
        </>
      ) : null}

      {editable && selected && !media ? (
        <div
          className="absolute -top-9 left-4 z-30 flex gap-1 rounded bg-white/95 p-0.5 shadow"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {floatable ? (
            <Button
              size="sm"
              variant="paper"
              title={free ? "Satır akışına geri al" : "Durduğu yerde serbest bırak; sonra sürükleyin"}
              onClick={(event) => {
                event.stopPropagation();
                if (free) disableFree();
                else liftBlockInPlace(block.id);
              }}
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
