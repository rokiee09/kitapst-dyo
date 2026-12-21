import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { assetService } from "@/services/assets";
import { pickLocalFile } from "@/utils/filePicker";
import { insertQrBlock } from "@/features/blocks/insertQr";
import { MediaCaption } from "@/features/blocks/MediaCaption";
import { MediaChrome } from "@/features/blocks/MediaChrome";
import { readImageData } from "@/features/blocks/blockData";
import { isFree, isWrap } from "@/features/blocks/blockStyle";
import { clampWrapWidth } from "@/features/blocks/freeBounds";
import { beginFreeDrag, beginWidthResize, setFreeWidth, type ResizeEdge } from "@/features/blocks/freeDrag";
import { pagePixels, resolvePageSpec } from "@/page/pageSpec";
import { useEditorStore } from "@/stores/editorStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { cn } from "@/lib/utils";
import type { ContentBlock } from "@/types/domain";

export function ImageBlock({ block, editable }: { block: ContentBlock; editable: boolean }) {
  const data = readImageData(block.data);
  const selected = useEditorStore((state) => state.selectedBlockId === block.id);
  const book = useWorkspaceStore((state) => state.book);
  const [src, setSrc] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);
  const figureRef = useRef<HTMLElement>(null);
  const free = isFree(block.style);
  const wrap = isWrap(block.style);
  const widthPercent = free
    ? (block.style.width ?? data.width)
    : wrap
      ? clampWrapWidth(block.style.width)
      : data.width;
  const maxInlineHeight = pagePixels(resolvePageSpec(book)).contentHeight;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!data.relativePath) {
        await Promise.resolve();
        if (!cancelled) setSrc(null);
        return;
      }
      try {
        const url = await assetService.readDataUrl(data.relativePath);
        if (!cancelled) setSrc(url);
      } catch (error) {
        console.error("[kitap-studiosu] image", error);
        if (!cancelled) setSrc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data.relativePath]);

  function patch(next: Record<string, unknown>) {
    useEditorStore.getState().updateBlockLocal(block.id, { data: { ...data, ...next } });
    useEditorStore.getState().scheduleSave(block.id);
  }

  function setWidth(next: number) {
    const clamped = Math.min(100, Math.max(8, Math.round(next)));
    if (free) {
      setFreeWidth(block.id, clamped);
      return;
    }
    if (wrap) {
      useEditorStore.getState().updateBlockLocal(block.id, {
        style: { ...block.style, width: clampWrapWidth(clamped) },
      });
    } else {
      useEditorStore.getState().updateBlockLocal(block.id, { data: { ...data, width: clamped } });
    }
    useEditorStore.getState().scheduleSave(block.id);
  }

  async function chooseImage() {
    try {
      const path = await pickLocalFile("image");
      if (!path) return;
      const asset = await assetService.import(path, "image");
      patch({ assetId: asset.id, relativePath: asset.relativePath, alt: data.alt || asset.filename });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Görsel eklenemedi.");
    }
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>, edge: ResizeEdge) {
    if (!editable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setResizing(true);
    beginWidthResize({
      blockId: block.id,
      edge,
      clientX: event.clientX,
      keepRatio: true,
      centered: data.align === "center",
      writeInlineWidth: (width) => {
        const current = useEditorStore.getState().blocks.find((item) => item.id === block.id);
        if (!current) return;
        useEditorStore.getState().updateBlockLocal(block.id, {
          data: { ...(current.data as Record<string, unknown>), width },
        });
      },
      onEnd: () => setResizing(false),
    });
  }

  function startLift(event: ReactPointerEvent<HTMLImageElement>) {
    if (!editable || free || event.button !== 0) return;
    beginFreeDrag({ blockId: block.id, clientX: event.clientX, clientY: event.clientY, threshold: 6 });
  }

  const alignClass =
    free || wrap
      ? "w-full"
      : data.align === "left"
        ? "mr-auto"
        : data.align === "right"
          ? "ml-auto"
          : "mx-auto";

  return (
    <figure
      ref={figureRef}
      className={cn("relative max-w-full", alignClass)}
      style={{ width: free || wrap ? "100%" : `${data.width}%` }}
    >
      {editable && selected ? (
        <MediaChrome
          block={block}
          widthPercent={Math.round(widthPercent)}
          onWidth={setWidth}
          captionVisible={data.captionVisible}
          onCaptionToggle={() => patch({ captionVisible: !data.captionVisible })}
        />
      ) : null}
      <div data-free-extent="">
        <div className="relative">
          {src ? (
            <img
              src={src}
              alt={data.alt}
              className={cn(
                "block h-auto w-full select-none shadow-sm",
                !free && "object-contain",
                editable && "cursor-grab active:cursor-grabbing",
              )}
              draggable={false}
              style={{ borderRadius: data.borderRadius || 0, maxHeight: free ? undefined : maxInlineHeight }}
              onPointerDown={startLift}
            />
          ) : (
            <div className="flex min-h-36 items-center justify-center rounded-md border border-dashed border-[#d6d0c4] bg-[#f6f1e6] px-4 text-sm text-[#5b6578]">
              Görsel seçilmedi
            </div>
          )}
          {editable && selected && src ? (
            <>
              <button
                type="button"
                aria-label="Soldan boyutlandır"
                className="absolute top-1/2 left-0 z-10 h-8 w-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none rounded-sm border border-blue-500 bg-white shadow"
                onPointerDown={(event) => startResize(event, "w")}
              />
              <button
                type="button"
                aria-label="Sağdan boyutlandır"
                className="absolute top-1/2 right-0 z-10 h-8 w-3 -translate-y-1/2 translate-x-1/2 cursor-ew-resize touch-none rounded-sm border border-blue-500 bg-white shadow"
                onPointerDown={(event) => startResize(event, "e")}
              />
              <button
                type="button"
                aria-label="Köşeden boyutlandır"
                className="absolute right-0 bottom-0 z-10 h-3.5 w-3.5 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none rounded-sm border border-blue-500 bg-white shadow"
                onPointerDown={(event) => startResize(event, "se")}
              />
              <div className="pointer-events-none absolute right-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                %{Math.round(widthPercent)}
                {resizing ? " · oran kilitli" : ""}
              </div>
            </>
          ) : null}
        </div>
        <MediaCaption
          blockId={block.id}
          kind="image"
          note={data.caption}
          custom={data.captionCustom}
          visible={data.captionVisible}
          editable={editable}
          onChange={(next) => patch(next)}
        />
      </div>
      {editable && !src ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="paper" onClick={() => void chooseImage()}>
            Bilgisayardan görsel seç
          </Button>
        </div>
      ) : null}
      {editable && selected && src ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="paper" onClick={() => void chooseImage()}>
            Görseli değiştir
          </Button>
          <Button
            size="sm"
            variant="paper"
            onClick={() =>
              void insertQrBlock({
                afterBlockId: block.id,
                target: "chapter",
                chapterId: useWorkspaceStore.getState().selectedChapterId,
                title: data.caption || data.alt || "Görsel",
                description: "Sayfa içi yönlendirme",
              })
            }
          >
            QR olarak ekle
          </Button>
        </div>
      ) : null}
    </figure>
  );
}
