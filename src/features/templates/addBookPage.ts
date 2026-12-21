import { toast } from "sonner";
import { chapterService, templateService } from "@/services";
import { useEditorStore } from "@/stores/editorStore";
import { useUiStore } from "@/stores/uiStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { BOOK_PAGE_STRUCTURES, type BookPageStructureId } from "@/features/templates/bookPages";
import { frontMatterRank, isContentsTitle, isFrontMatterTitle } from "@/utils/chapterTree";

export async function addBookPage(templateId: BookPageStructureId) {
  const page = BOOK_PAGE_STRUCTURES.find((item) => item.id === templateId);
  if (!page) return;
  const store = useWorkspaceStore.getState();
  const existing = store.chapters.find((chapter) => {
    if (chapter.parentId) return false;
    if (isContentsTitle(page.title)) return isContentsTitle(chapter.title);
    return chapter.title === page.title;
  });
  if (existing) {
    const blocks = await chapterService.setActive(existing.id);
    useEditorStore.getState().setBlocks(blocks);
    useWorkspaceStore.setState({ selectedChapterId: existing.id });
    useUiStore.getState().setView("book");
    toast.success(`${page.title} kitabın başında zaten var.`);
    return;
  }
  const chapter = await store.createChapter(null, { title: page.title, templateId });
  if (!chapter) return;
  const roots = useWorkspaceStore.getState().chapters.filter((item) => !item.parentId);
  const front = roots
    .filter((item) => isFrontMatterTitle(item.title))
    .sort((a, b) => frontMatterRank(a.title) - frontMatterRank(b.title) || a.order - b.order);
  const body = roots
    .filter((item) => !isFrontMatterTitle(item.title))
    .sort((a, b) => a.order - b.order);
  await store.reorderChapters(null, [...front, ...body].map((item) => item.id));
  const blocks = await chapterService.setActive(chapter.id);
  useEditorStore.getState().setBlocks(blocks);
  useUiStore.getState().setView("book");
  toast.success(`${page.title} kitabın başına eklendi.`);
}

export async function applyBookPageToCurrent(templateId: string) {
  const chapterId = useWorkspaceStore.getState().selectedChapterId;
  if (!chapterId) {
    toast.error("Önce bir bölüm seçin.");
    return;
  }
  const bookPage = BOOK_PAGE_STRUCTURES.find((item) => item.id === templateId);
  if (bookPage) {
    await addBookPage(bookPage.id);
    return;
  }
  const next = await templateService.apply(chapterId, templateId);
  useEditorStore.getState().setBlocks(next);
  useUiStore.getState().setView("book");
  toast.success("Sayfa yapısı bu bölüme eklendi.");
}
