import { describe, expect, it } from "vitest";
import { BOOK_1621_PAGE, bookPageFields } from "@/page/pageSpec";
import type { Book, ContentBlock } from "@/types/domain";
import { buildPagedHtml, estimateBlockHeight, paginateChapterBlocks } from "@/features/export/exportLayout";

function book(): Book {
  return {
    id: "book-1",
    projectId: "project-1",
    title: "Deneme",
    subtitle: null,
    author: "Yazar",
    description: null,
    language: "tr",
    isbn: null,
    publisher: null,
    coverAssetId: null,
    pageColor: "#ffffff",
    inkColor: "#152033",
    fontFamily: "Segoe UI",
    pageNumbers: true,
    pageNumberAlign: "center",
    pageNumberStart: 1,
    lineHeight: 1.15,
    bookExtrasJson: "{}",
    createdAt: "",
    updatedAt: "",
    ...bookPageFields(BOOK_1621_PAGE),
  };
}

function paragraph(id: string, text: string, order: number): ContentBlock {
  return {
    id,
    chapterId: "ch-1",
    type: "paragraph",
    order,
    data: { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
    style: {},
    createdAt: "",
    updatedAt: "",
  };
}

describe("exportLayout", () => {
  it("uzun paragrafı sonraki sayfaya taşır", () => {
    const current = book();
    const long = paragraph("p1", "Kelime ".repeat(900), 0);
    const next = paragraph("p2", "Sonraki sayfa metni", 1);
    const pages = paginateChapterBlocks([long, next], current);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].some((block) => block.id === "p1")).toBe(true);
    expect(pages.at(-1)?.some((block) => block.id === "p2")).toBe(true);
  });

  it("sayfa sonu bloğunda yeni sayfa açar", () => {
    const current = book();
    const pages = paginateChapterBlocks(
      [
        paragraph("p1", "Birinci", 0),
        {
          id: "br",
          chapterId: "ch-1",
          type: "pageBreak",
          order: 1,
          data: {},
          style: {},
          createdAt: "",
          updatedAt: "",
        },
        paragraph("p2", "İkinci", 2),
      ],
      current,
    );
    expect(pages).toHaveLength(2);
    expect(pages[0].map((block) => block.id)).toEqual(["p1"]);
    expect(pages[1].map((block) => block.id)).toEqual(["p2"]);
  });

  it("serbest görseli kendi sayfasına yerleştirir", () => {
    const current = book();
    const image: ContentBlock = {
      id: "img",
      chapterId: "ch-1",
      type: "image",
      order: 2,
      data: { relativePath: "assets/a.png", width: 40, captionVisible: false },
      style: { placement: "freeFront", pageIndex: 1, x: 10, y: 12, width: 40 },
      createdAt: "",
      updatedAt: "",
    };
    const pages = paginateChapterBlocks(
      [
        paragraph("p1", "Birinci", 0),
        {
          id: "br",
          chapterId: "ch-1",
          type: "pageBreak",
          order: 1,
          data: {},
          style: {},
          createdAt: "",
          updatedAt: "",
        },
        paragraph("p2", "İkinci", 2),
        image,
      ],
      current,
    );
    expect(pages[0].some((block) => block.id === "img")).toBe(false);
    expect(pages[1].some((block) => block.id === "img")).toBe(true);
  });

  it("PDF HTML sayfa boyunu 16x21 tutar ve gövdeyi tek sayfaya kilitlemez", () => {
    const html = buildPagedHtml({
      book: book(),
      chapters: [
        {
          id: "ch-1",
          bookId: "book-1",
          parentId: null,
          title: "Bölüm",
          number: "1",
          order: 0,
          createdAt: "",
          updatedAt: "",
        },
      ],
      blocks: [paragraph("p1", "Merhaba", 0)],
      assets: {},
    });
    expect(html).toContain("@page{size:160mm 210mm;margin:0}");
    expect(html).toContain("height:auto");
    expect(html).toContain("Merhaba");
    expect(html).toContain('class="sheet book-page"');
  });

  it("serbest bloğu dışa aktarımda yazı alanının içinde tutar", () => {
    const html = buildPagedHtml({
      book: book(),
      chapters: [
        {
          id: "ch-1",
          bookId: "book-1",
          parentId: null,
          title: "Bölüm",
          number: "1",
          order: 0,
          createdAt: "",
          updatedAt: "",
        },
      ],
      blocks: [
        paragraph("p1", "Merhaba", 0),
        {
          ...paragraph("kutu", "Serbest kutu", 1),
          style: { placement: "freeFront", pageIndex: 0, x: 0, y: 0, width: 40 },
        },
      ],
      assets: {},
    });
    // 160 mm sayfada 15 mm sol boşluk %9,38; 210 mm sayfada 15 mm üst boşluk %7,14 eder.
    expect(html).toContain("left:9.38%");
    expect(html).toContain("top:7.14%");
    expect(html).toContain("width:40%");
  });

  it("görsel yüksekliğini sayfa genişliğine göre tahmin eder", () => {
    const height = estimateBlockHeight(
      {
        id: "img",
        chapterId: "ch-1",
        type: "image",
        order: 0,
        data: { width: 100, captionVisible: false },
        style: {},
        createdAt: "",
        updatedAt: "",
      },
      480,
      book(),
    );
    expect(height).toBeGreaterThan(200);
  });
});
