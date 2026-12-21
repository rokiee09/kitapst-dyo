import { toast } from "sonner";
import { mergeBookExtras, type BookExtras } from "@/book/textStyles";
import { blockService, chapterService, projectService } from "@/services";
import { useEditorStore } from "@/stores/editorStore";
import { useUiStore } from "@/stores/uiStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import {
  firstBodyChapter,
  frontMatterRank,
  isContentsTitle,
  isFrontMatterTitle,
} from "@/utils/chapterTree";
import type { Book, Chapter } from "@/types/domain";

export const FRONT_MATTER_PAGES = [
  { title: "Önsöz", label: "Önsöz", templateId: "builtin-onsoz" },
  { title: "İçindekiler", label: "İçerik", templateId: "builtin-icindekiler" },
  { title: "Giriş", label: "Giriş", templateId: "builtin-giris" },
] as const;

export type FrontMatterTitle = (typeof FRONT_MATTER_PAGES)[number]["title"];

function matchesFrontPage(title: string, pageTitle: string) {
  if (pageTitle === "İçindekiler") return isContentsTitle(title);
  return title === pageTitle;
}

function bookExtras(book: Book | null): BookExtras {
  return mergeBookExtras(JSON.parse(book?.bookExtrasJson || "{}"));
}

export async function saveBookExtras(patch: Partial<BookExtras>) {
  const book = useWorkspaceStore.getState().book;
  if (!book) return;
  const extras = { ...bookExtras(book), ...patch };
  await useWorkspaceStore.getState().updateBook(
    {
      title: book.title,
      subtitle: book.subtitle,
      author: book.author,
      description: book.description,
      language: book.language,
      isbn: book.isbn,
      publisher: book.publisher,
      pageColor: book.pageColor,
      inkColor: book.inkColor,
      fontFamily: book.fontFamily,
      pageNumbers: book.pageNumbers,
      pageNumberAlign: book.pageNumberAlign,
      pageNumberStart: book.pageNumberStart,
      lineHeight: book.lineHeight,
      pageSizePreset: book.pageSizePreset,
      pageWidthMm: book.pageWidthMm,
      pageHeightMm: book.pageHeightMm,
      marginTopMm: book.marginTopMm,
      marginRightMm: book.marginRightMm,
      marginBottomMm: book.marginBottomMm,
      marginLeftMm: book.marginLeftMm,
      bookExtrasJson: JSON.stringify(extras),
    },
    { silent: true },
  );
  const snapshot = await projectService.getWorkspace();
  useWorkspaceStore.setState({ book: snapshot.book, chapters: snapshot.chapters });
}

export function missingRootFrontMatter(chapters: Chapter[]) {
  return FRONT_MATTER_PAGES.filter(
    (page) => !chapters.some((chapter) => !chapter.parentId && matchesFrontPage(chapter.title, page.title)),
  );
}

export function chapterHasFrontMatter(chapters: Chapter[], chapterId: string) {
  return FRONT_MATTER_PAGES.every((page) =>
    chapters.some((chapter) => chapter.parentId === chapterId && matchesFrontPage(chapter.title, page.title)),
  );
}

export function frontMatterSources(chapters: Chapter[]): Chapter[] {
  const first = firstBodyChapter(chapters);
  if (first) {
    const nested = FRONT_MATTER_PAGES.flatMap((page) => {
      const child = chapters.find(
        (chapter) => chapter.parentId === first.id && matchesFrontPage(chapter.title, page.title),
      );
      return child ? [child] : [];
    });
    if (nested.length === FRONT_MATTER_PAGES.length) return nested;
  }
  return FRONT_MATTER_PAGES.flatMap((page) => {
    const root = chapters.find((chapter) => !chapter.parentId && matchesFrontPage(chapter.title, page.title));
    return root ? [root] : [];
  });
}

async function copyBlocks(fromId: string, toId: string) {
  const source = await blockService.list(fromId);
  const current = await blockService.list(toId);
  for (const block of current) {
    await blockService.remove(block.id);
  }
  for (const block of source) {
    await blockService.create({
      chapterId: toId,
      type: block.type,
      data: block.data,
      style: block.style,
    });
  }
}

async function refreshChapters() {
  const snapshot = await projectService.getWorkspace();
  useWorkspaceStore.setState({ chapters: snapshot.chapters, book: snapshot.book });
  return snapshot.chapters;
}

export async function addRootFrontMatter(pageTitle: (typeof FRONT_MATTER_PAGES)[number]["title"]) {
  const page = FRONT_MATTER_PAGES.find((item) => item.title === pageTitle);
  const book = useWorkspaceStore.getState().book;
  if (!page || !book) return null;
  const existing = useWorkspaceStore
    .getState()
    .chapters.find((chapter) => !chapter.parentId && matchesFrontPage(chapter.title, page.title));
  if (existing) return existing;
  const created = await chapterService.create({
    bookId: book.id,
    parentId: null,
    title: page.title,
    templateId: page.templateId,
  });
  await ensureBookOutline();
  return created;
}

/**
 * Seçilen kitap başı sayfalarını bölümün altına ekler.
 * copyFromSources açıksa içerik mevcut önsöz/içerik/giriş sayfalarından kopyalanır;
 * kapalıysa sayfa kendi hazır şablonuyla açılır.
 */
export async function attachFrontMatterToChapter(
  chapterId: string,
  titles: readonly FrontMatterTitle[] = FRONT_MATTER_PAGES.map((page) => page.title),
  options: { copyFromSources?: boolean } = {},
) {
  const book = useWorkspaceStore.getState().book;
  if (!book) return;
  const copyFromSources = options.copyFromSources ?? true;
  const sources = copyFromSources ? frontMatterSources(useWorkspaceStore.getState().chapters) : [];
  let known = (await projectService.getWorkspace()).chapters;
  for (const page of FRONT_MATTER_PAGES) {
    if (!titles.includes(page.title)) continue;
    const exists = known.some(
      (chapter) => chapter.parentId === chapterId && matchesFrontPage(chapter.title, page.title),
    );
    if (exists) continue;
    const created = await chapterService.create({
      bookId: book.id,
      parentId: chapterId,
      title: page.title,
      templateId: page.templateId,
    });
    known = [...known, created];
    const source = sources.find((chapter) => matchesFrontPage(chapter.title, page.title));
    if (source && source.id !== created.id) {
      await copyBlocks(source.id, created.id);
    }
  }
  await refreshChapters();
}

/** Gövde bölümü oluşturur, seçilen kitap başı sayfalarını altına ekler ve bölümü açar. */
export async function createBodyChapter(options: { title?: string; frontMatter?: readonly FrontMatterTitle[] } = {}) {
  const store = useWorkspaceStore.getState();
  const chapter = await store.createChapter(null, { title: options.title });
  if (!chapter) return null;
  if (options.frontMatter && options.frontMatter.length > 0) {
    await attachFrontMatterToChapter(chapter.id, options.frontMatter, { copyFromSources: false });
    void useWorkspaceStore.getState().refreshStats();
  }
  const blocks = await useWorkspaceStore.getState().selectChapter(chapter.id);
  useEditorStore.getState().setBlocks(blocks);
  useUiStore.getState().setView("book");
  return chapter;
}

/**
 * "Bölüm ekle" akışı. Kitabın ilk bölümünde önsöz, içerik ve giriş kendiliğinden oluşur
 * (kitap başında zaten olanlar tekrarlanmaz). Sonraki bölümlerde hangilerinin ekleneceği sorulur.
 */
export async function requestNewChapter() {
  const chapters = useWorkspaceStore.getState().chapters;
  if (firstBodyChapter(chapters)) {
    useUiStore.getState().openNewChapter();
    return;
  }
  const missing = missingRootFrontMatter(chapters);
  const chapter = await createBodyChapter({ frontMatter: missing.map((page) => page.title) });
  if (chapter && missing.length > 0) {
    const labels = missing.map((page) => page.label).join(", ");
    toast.success(`İlk bölüm oluşturuldu; altına ${labels} eklendi.`);
  }
}

export async function shareFrontMatterWithChapter(chapterId: string) {
  const store = useWorkspaceStore.getState();
  const extras = bookExtras(store.book);
  let sources = frontMatterSources(store.chapters);
  if (sources.length < FRONT_MATTER_PAGES.length) {
    for (const page of FRONT_MATTER_PAGES) {
      await addRootFrontMatter(page.title);
    }
    sources = frontMatterSources(useWorkspaceStore.getState().chapters);
  }
  if (sources.some((chapter) => chapter.parentId === chapterId || chapter.id === chapterId)) {
    return sources;
  }
  const nextIds = extras.sharedFrontMatterChapterIds.includes(chapterId)
    ? extras.sharedFrontMatterChapterIds
    : [...extras.sharedFrontMatterChapterIds, chapterId];
  await saveBookExtras({ sharedFrontMatterChapterIds: nextIds });
  return sources;
}

export async function unshareFrontMatterWithChapter(chapterId: string) {
  const extras = bookExtras(useWorkspaceStore.getState().book);
  await saveBookExtras({
    sharedFrontMatterChapterIds: extras.sharedFrontMatterChapterIds.filter((id) => id !== chapterId),
  });
}

/** Kitap başı sayfalarını öne alır. Sayfa eklemez; yalnızca sırayı düzeltir. */
export async function ensureBookOutline() {
  const store = useWorkspaceStore.getState();
  const book = store.book;
  if (!book) return;
  const keepId = store.selectedChapterId;

  const snapshot = await projectService.getWorkspace();
  const roots = snapshot.chapters.filter((chapter) => !chapter.parentId);
  const front = roots
    .filter((chapter) => isFrontMatterTitle(chapter.title))
    .sort((a, b) => frontMatterRank(a.title) - frontMatterRank(b.title) || a.order - b.order);
  const body = roots
    .filter((chapter) => !isFrontMatterTitle(chapter.title))
    .sort((a, b) => a.order - b.order);
  const ordered = [...front, ...body].map((chapter) => chapter.id);
  const current = roots.sort((a, b) => a.order - b.order).map((chapter) => chapter.id);
  if (ordered.join() !== current.join()) {
    await useWorkspaceStore.getState().reorderChapters(null, ordered);
  } else {
    useWorkspaceStore.setState({ chapters: snapshot.chapters });
  }

  if (keepId && useWorkspaceStore.getState().chapters.some((chapter) => chapter.id === keepId)) {
    const blocks = await useWorkspaceStore.getState().selectChapter(keepId);
    return blocks;
  }
  return null;
}

export async function addPageUnderChapter(parentId: string) {
  const created = await useWorkspaceStore.getState().createChapter(parentId);
  if (!created) return null;
  if (created.number) {
    await useWorkspaceStore.getState().renameChapter(created.id, `Sayfa ${created.number}`);
  }
  const blocks = await chapterService.setActive(created.id);
  return { chapter: created, blocks };
}
