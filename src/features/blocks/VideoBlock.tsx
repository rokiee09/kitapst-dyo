import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/services/tauri/invoke";
import { assetService } from "@/services/assets";
import { pickLocalFile } from "@/utils/filePicker";
import { insertQrBlock } from "@/features/blocks/insertQr";
import { MediaCaption } from "@/features/blocks/MediaCaption";
import { MediaChrome } from "@/features/blocks/MediaChrome";
import { readVideoData } from "@/features/blocks/blockData";
import { isFree, isWrap } from "@/features/blocks/blockStyle";
import { clampWrapWidth } from "@/features/blocks/freeBounds";
import { beginWidthResize, setFreeWidth, type ResizeEdge } from "@/features/blocks/freeDrag";
import { useEditorStore } from "@/stores/editorStore";
import { isSafeExternalUrl } from "@/utils/security";
import { vimeoEmbedUrl, vimeoVideoId, youtubeEmbedUrl, youtubeVideoId } from "@/utils/videoUrls";
import { cn } from "@/lib/utils";
import type { ContentBlock } from "@/types/domain";

export function VideoBlock({ block, editable }: { block: ContentBlock; editable: boolean }) {
  const data = readVideoData(block.data);
  const selected = useEditorStore((state) => state.selectedBlockId === block.id);
  const [localSrc, setLocalSrc] = useState<string | null>(null);
  const [thumbSrc, setThumbSrc] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const free = isFree(block.style);
  const wrap = isWrap(block.style);
  const widthPercent = Math.round(
    free ? (block.style.width ?? data.width) : wrap ? clampWrapWidth(block.style.width) : data.width,
  );
  const hasLocal = Boolean(data.relativePath);
  const hasUrl = Boolean(data.url.trim());
  const urlOk = hasUrl && isSafeExternalUrl(data.url);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!data.relativePath) {
        await Promise.resolve();
        if (!cancelled) setLocalSrc(null);
        return;
      }
      try {
        const abs = await assetService.resolvePath(data.relativePath);
        if (!cancelled) setLocalSrc(isTauriRuntime() ? convertFileSrc(abs) : abs);
      } catch (error) {
        console.error("[kitap-studiosu] video", error);
        if (!cancelled) setLocalSrc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data.relativePath]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!data.thumbnailPath) {
        await Promise.resolve();
        if (!cancelled) setThumbSrc(null);
        return;
      }
      try {
        const url = await assetService.readDataUrl(data.thumbnailPath);
        if (!cancelled) setThumbSrc(url);
      } catch {
        if (!cancelled) setThumbSrc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data.thumbnailPath]);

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

  async function chooseVideo() {
    try {
      const path = await pickLocalFile("video");
      if (!path) return;
      const asset = await assetService.import(path, "video");
      patch({
        sourceType: data.url.trim() ? data.sourceType : "local",
        assetId: asset.id,
        relativePath: asset.relativePath,
        title: data.title || asset.filename,
        width: data.width || 100,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Video eklenemedi.");
    }
  }

  async function chooseThumb() {
    try {
      const path = await pickLocalFile("image");
      if (!path) return;
      const asset = await assetService.import(path, "image");
      patch({ thumbnailAssetId: asset.id, thumbnailPath: asset.relativePath });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Küçük resim eklenemedi.");
    }
  }

  const youtubeId = urlOk ? youtubeVideoId(data.url) : null;
  const vimeoId = urlOk ? vimeoVideoId(data.url) : null;
  const alignClass =
    free || wrap
      ? "w-full"
      : data.align === "left"
        ? "mr-auto"
        : data.align === "right"
          ? "ml-auto"
          : "mx-auto";
  const floatClass =
    data.tile && data.align === "left"
      ? "float-left mr-3 mb-2"
      : data.tile && data.align === "right"
        ? "float-right ml-3 mb-2"
        : "";

  return (
    <div className={cn("relative", data.tile ? "min-h-[8rem]" : "space-y-3")}>
      {editable && selected ? (
        <MediaChrome
          block={block}
          widthPercent={widthPercent}
          onWidth={setWidth}
          captionVisible={data.captionVisible}
          onCaptionToggle={() => patch({ captionVisible: !data.captionVisible })}
          extra={
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-[10px] text-[#9fb3c9] hover:bg-[#163056] hover:text-white"
              onClick={() => void chooseThumb()}
            >
              Kapak
            </button>
          }
        />
      ) : null}
      <div
        data-free-extent=""
        className={cn("min-w-0", !data.tile && "space-y-3", alignClass, floatClass)}
        style={{
          width: free || wrap ? "100%" : `${data.width}%`,
          maxWidth: free || wrap ? "100%" : `${data.width}%`,
        }}
      >
      <div className="relative">
      <div
        ref={frameRef}
        className={cn(
          "relative min-w-0 overflow-hidden rounded-lg bg-slate-900",
          !data.tile && "border border-[#dbe4ef]",
        )}
      >
        <div className="relative w-full min-w-0 overflow-hidden pt-[56.25%]">
          <div className={cn("absolute inset-0 min-h-0 min-w-0 overflow-hidden", resizing && "pointer-events-none")}>
            {data.previewAsPdf || (!localSrc && !youtubeId && !vimeoId && thumbSrc) ? (
              thumbSrc ? (
                <img src={thumbSrc} alt="" className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-slate-300">
                  Kapak karesi yok
                </div>
              )
            ) : (
              <VideoPlayer
                localSrc={localSrc}
                youtubeId={youtubeId}
                vimeoId={vimeoId}
                url={data.url}
                urlOk={urlOk}
                fit={data.fit}
                poster={thumbSrc}
              />
            )}
          </div>
        </div>
        {!data.tile && (data.title || data.description || data.duration) ? (
          <div className="border-t border-white/10 bg-[#f8fafc] px-3 py-2 text-[#152033]">
            <div className="text-sm font-semibold">{data.title || "Eğitim Videosu"}</div>
            {data.description ? <p className="mt-1 text-xs text-[#5b6578]">{data.description}</p> : null}
            {data.duration ? <div className="mt-1 text-xs text-[#5b6578]">Süre: {data.duration}</div> : null}
          </div>
        ) : null}
      </div>
        {editable && selected ? (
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
              %{widthPercent}
              {resizing ? " · oran kilitli" : ""}
            </div>
          </>
        ) : null}
      </div>
      <MediaCaption
        blockId={block.id}
        kind="video"
        note={data.caption}
        custom={data.captionCustom}
        visible={data.captionVisible}
        editable={editable}
        onChange={(next) => patch(next)}
      />
      </div>
      {data.tile ? <div className="clear-both" /> : null}
      {editable && selected ? (
        <div className="mt-2 space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-[#dbe4ef] bg-white p-2">
              <div className="mb-1 text-[11px] font-medium text-[#152033]">Yerel video</div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="paper" onClick={() => void chooseVideo()}>
                  {hasLocal ? "Dosyayı değiştir" : "Dosya seç"}
                </Button>
                {hasLocal ? (
                  <Button
                    size="sm"
                    variant="paper"
                    onClick={() =>
                      patch({
                        assetId: null,
                        relativePath: null,
                        sourceType: hasUrl ? "external" : "local",
                      })
                    }
                  >
                    Kaldır
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="rounded-lg border border-[#dbe4ef] bg-white p-2">
              <div className="mb-1 text-[11px] font-medium text-[#152033]">Bağlantı / QR</div>
              <input
                className="h-8 w-full rounded-md border border-[#dbe4ef] bg-white px-2 text-sm outline-none focus:border-blue-400"
                placeholder="https://..."
                value={data.url}
                onChange={(event) =>
                  patch({
                    url: event.target.value,
                    sourceType: data.relativePath ? "local" : "external",
                  })
                }
              />
              {hasUrl && !urlOk ? (
                <p className="mt-1 text-[10px] text-red-600">Yalnızca http/https kabul edilir.</p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="paper" onClick={() => void chooseThumb()}>
              {thumbSrc ? "Kapak karesini değiştir" : "Kapak karesi seç"}
            </Button>
            <Button
              size="sm"
              variant="paper"
              onClick={() => {
                if (!urlOk) {
                  toast.error("QR için önce bir https video bağlantısı yazın.");
                  return;
                }
                void insertQrBlock({
                  afterBlockId: block.id,
                  target: "video",
                  value: data.url.trim(),
                  title: data.title || "Video",
                  description: "Videoya telefondan ulaş",
                });
              }}
            >
              QR bloğu ekle
            </Button>
            <label className="flex items-center gap-2 text-[11px] text-[#5b6578]">
              <input
                type="checkbox"
                className="accent-blue-600"
                checked={data.generateQr}
                onChange={(event) => patch({ generateQr: event.target.checked })}
              />
              PDF’te QR göster
            </label>
            <label className="flex items-center gap-2 text-[11px] text-[#5b6578]">
              <input
                type="checkbox"
                className="accent-blue-600"
                checked={data.previewAsPdf}
                onChange={(event) => patch({ previewAsPdf: event.target.checked })}
              />
              Kapak önizlemesi
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function VideoPlayer({
  localSrc,
  youtubeId,
  vimeoId,
  url,
  urlOk,
  fit,
  poster,
}: {
  localSrc: string | null;
  youtubeId: string | null;
  vimeoId: string | null;
  url: string;
  urlOk: boolean;
  fit: "contain" | "cover";
  poster: string | null;
}) {
  const fill = "h-full w-full min-h-0 min-w-0 max-w-full bg-black";
  if (localSrc) {
    return (
      <video
        src={localSrc}
        controls
        poster={poster ?? undefined}
        className={cn(fill, fit === "cover" ? "object-cover" : "object-contain")}
      />
    );
  }
  if (youtubeId) {
    return (
      <iframe
        title="YouTube videosu"
        src={youtubeEmbedUrl(youtubeId)}
        className="h-full w-full min-h-0 min-w-0 max-w-full border-0"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
      />
    );
  }
  if (vimeoId) {
    return (
      <iframe
        title="Vimeo videosu"
        src={vimeoEmbedUrl(vimeoId)}
        className="h-full w-full min-h-0 min-w-0 max-w-full border-0"
        allow="autoplay; fullscreen; picture-in-picture"
        allowFullScreen
      />
    );
  }
  if (urlOk) {
    return (
      <div className="flex h-full items-center justify-center border border-dashed border-[#d6d0c4] bg-[#f6f1e6] p-4 text-sm text-[#5b6578]">
        Bağlantı kaydedildi. YouTube/Vimeo değilse editörde oynatıcı yok.
      </div>
    );
  }
  if (url.trim()) {
    return (
      <div className="flex h-full items-center justify-center border border-dashed border-[#d6d0c4] bg-[#f6f1e6] text-sm text-[#5b6578]">
        Geçerli bir http/https adresi girin
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center border border-dashed border-[#d6d0c4] bg-[#f6f1e6] text-sm text-[#5b6578]">
      Yerel dosya veya bağlantı ekleyin
    </div>
  );
}
