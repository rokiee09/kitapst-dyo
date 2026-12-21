import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  FRONT_MATTER_PAGES,
  createBodyChapter,
  type FrontMatterTitle,
} from "@/features/chapters/bookOutline";
import { useUiStore } from "@/stores/uiStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { isFrontMatterTitle } from "@/utils/chapterTree";

/** İkinci ve sonraki bölümlerde önsöz, içerik ve girişten hangilerinin ekleneceğini sorar. */
export function NewChapterDialog() {
  const open = useUiStore((state) => state.newChapterOpen);
  return open ? <NewChapterForm /> : null;
}

function NewChapterForm() {
  const close = useUiStore((state) => state.closeNewChapter);
  const chapterNumber = useWorkspaceStore(
    (state) =>
      state.chapters.filter((chapter) => !chapter.parentId && !isFrontMatterTitle(chapter.title)).length + 1,
  );
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<FrontMatterTitle[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  function toggle(page: FrontMatterTitle) {
    setPicked((current) => (current.includes(page) ? current.filter((item) => item !== page) : [...current, page]));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const created = await createBodyChapter({ title: title.trim() || undefined, frontMatter: picked }).catch(
      (error: unknown) => {
        toast.error(error instanceof Error ? error.message : "Bölüm oluşturulamadı.");
        return null;
      },
    );
    if (created) close();
    else setBusy(false);
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-black/55 p-4 pt-24"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <form
        className="w-full max-w-sm rounded-xl border border-[#1c314c] bg-[#0d1524] shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-chapter-title"
        onSubmit={(event) => void submit(event)}
      >
        <div className="flex items-center justify-between border-b border-[#1c314c] px-4 py-3">
          <h2 id="new-chapter-title" className="text-sm font-semibold text-white">
            {chapterNumber}. bölümü oluştur
          </h2>
          <Button type="button" size="icon" variant="ghost" onClick={close} aria-label="Kapat">
            <X size={16} />
          </Button>
        </div>
        <div className="space-y-4 px-4 py-4">
          <label className="block text-xs text-[#8aa0b8]">
            Bölüm adı
            <Input
              className="mt-1"
              value={title}
              autoFocus
              placeholder="Yeni Bölüm"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <fieldset>
            <legend className="text-xs font-medium text-[#d7e3f4]">
              Bu bölümün altına bunları da eklemek ister misiniz?
            </legend>
            <div className="mt-2 space-y-1.5">
              {FRONT_MATTER_PAGES.map((page) => (
                <label
                  key={page.title}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-[#1c314c] px-3 py-2 text-sm text-white hover:border-blue-400"
                >
                  <input
                    type="checkbox"
                    className="accent-blue-600"
                    checked={picked.includes(page.title)}
                    onChange={() => toggle(page.title)}
                  />
                  {page.label}
                </label>
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-snug text-[#6f849e]">
              Seçtikleriniz bölümün altında ayrı sayfa olarak açılır. Seçim yapmadan da devam edebilirsiniz.
            </p>
          </fieldset>
        </div>
        <div className="flex justify-end gap-2 border-t border-[#1c314c] px-4 py-3">
          <Button type="button" size="sm" variant="secondary" onClick={close}>
            Vazgeç
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Oluşturuluyor…" : "Bölümü oluştur"}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
