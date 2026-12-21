import JSZip from "jszip";
import { mergeBookExtras, textStylesToCss, toRoman } from "@/book/textStyles";
import { readImageData } from "@/features/blocks/blockData";
import { effectiveHeadingSize, freeBlocksOnPage, freePageIndex, isFree, isWrap } from "@/features/blocks/blockStyle";
import { clampWrapWidth, freeBounds, readFreeBox, type FreeBounds } from "@/features/blocks/freeBounds";
import {
  blockKindLabel,
  fitBlocksToPages,
  measureFlowHeights,
  textExcerpt,
} from "@/features/blocks/pageFit";
import { buildSheetCss, mmToPx, pagePixels, resolvePageSpec } from "@/page/pageSpec";
import type { Book, Chapter, ContentBlock } from "@/types/domain";
import { buildChapterTree, flattenChapterTree, isContentsTitle, isFrontMatterTitle } from "@/utils/chapterTree";

export interface ExportSource {
  book: Book;
  chapters: Chapter[];
  blocks: ContentBlock[];
  assets: Record<string, string>;
}

interface PageMark {
  n: number;
  roman: boolean;
}

const BOOK_PAGE_CSS = `
.sheet,.book-page{font-family:"Segoe UI","Inter",system-ui,sans-serif;color:#152033;line-height:1.15;word-break:break-word}
.sheet p,.book-page p{margin:0 0 0.7em;line-height:inherit;font-size:15px}
.sheet h1,.sheet h2,.sheet h3,.book-page h1,.book-page h2,.book-page h3{font-weight:700;line-height:1.25;margin:0 0 0.45em;font-size:inherit;color:#000}
.sheet ul,.sheet ol,.book-page ul,.book-page ol{margin:0 0 0.7em;padding-left:1.5em}
.sheet li,.book-page li{display:list-item}
.sheet li p,.book-page li p{margin:0 0 0.2em}
.sheet blockquote,.book-page blockquote{margin:0;padding-left:1rem;border-left:3px solid #3b82f6;color:#5b6578;font-style:italic}
.sheet [data-block-kind],.book-page [data-block-kind]{padding:4px 0}
.sheet [data-spaced],.book-page [data-spaced]{padding:0}
.sheet [data-heading-size="1"],.book-page [data-heading-size="1"]{font-size:28px;font-weight:700;line-height:1.25}
.sheet [data-heading-size="2"],.book-page [data-heading-size="2"]{font-size:22px;font-weight:700;line-height:1.25}
.sheet [data-heading-size="3"],.book-page [data-heading-size="3"]{font-size:18px;font-weight:700;line-height:1.25}
.sheet [data-list-marker] ul,.sheet [data-list-marker] ol,.book-page [data-list-marker] ul,.book-page [data-list-marker] ol{list-style-type:var(--ks-list-type)}
.sheet [data-block-kind="heading"] ul,.sheet [data-block-kind="heading"] ol,.sheet [data-block-kind="heading"] li{list-style:none;padding-left:0;margin-left:0}
.sheet img,.book-page img{max-width:100%;height:auto}
.sheet figure,.book-page figure{margin:0}
.media-cap{font-size:11px;color:#6b6478;margin-top:6px;text-align:center;line-height:1.35}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #dbe4ef;padding:8px;text-align:left}
.page-break{display:none}
`;

const EPUB_PAGE_CSS = `
body{margin:0;padding:1em 1.1em 1.4em;font-family:"Segoe UI",serif;line-height:1.35;color:#152033}
p{margin:0 0 0.7em;font-size:15px}
h1,h2,h3{font-weight:700;line-height:1.25;margin:0 0 0.45em;color:#000}
ul,ol{margin:0 0 0.7em;padding-left:1.5em}
blockquote{margin:0;padding-left:1rem;border-left:3px solid #3b82f6;font-style:italic}
img{max-width:100%;height:auto}
figure{margin:0.6em 0}
.media-cap{font-size:11px;color:#6b6478;margin-top:6px;text-align:center}
.page-break{break-before:page;page-break-before:always;height:0;margin:0;border:0}
.textbox{position:relative!important;left:auto!important;top:auto!important;margin:0.6em 0}
[data-heading-size="1"]{font-size:28px;font-weight:700}
[data-heading-size="2"]{font-size:22px;font-weight:700}
[data-heading-size="3"]{font-size:18px;font-weight:700}
[data-list-marker] ul,[data-list-marker] ol{list-style-type:var(--ks-list-type)}
[data-block-kind="heading"] ul,[data-block-kind="heading"] ol,[data-block-kind="heading"] li{list-style:none;padding-left:0}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #999;padding:6px}
`;

export function orderedExportChapters(chapters: Chapter[]): Chapter[] {
  return flattenChapterTree(buildChapterTree(chapters));
}

export function blocksForChapter(blocks: ContentBlock[], chapterId: string): ContentBlock[] {
  return blocks.filter((block) => block.chapterId === chapterId).sort((a, b) => a.order - b.order);
}

export function collectPlainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(collectPlainText).filter(Boolean).join(" ");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const own = typeof record.text === "string" ? record.text : "";
    const nested = Object.entries(record)
      .filter(([key]) => key !== "text")
      .map(([, nestedValue]) => collectPlainText(nestedValue))
      .filter(Boolean)
      .join(" ");
    return [own, nested].filter(Boolean).join(" ");
  }
  return "";
}

export function estimateBlockHeight(block: ContentBlock, contentWidth: number, book: Book): number {
  const pad = block.style.marginTop != null || block.style.marginBottom != null ? 0 : 8;
  const extra =
    (block.style.marginTop ?? 0) +
    (block.style.marginBottom ?? 0) +
    pad;
  if (block.type === "pageBreak") return 0;
  if (block.type === "divider") return 24 + extra;
  if (block.type === "image") {
    const data = readImageData(block.data);
    const widthPct = isFree(block.style) ? (block.style.width ?? data.width) : data.width;
    const width = Math.max(24, contentWidth * (widthPct / 100));
    const fromMm = typeof block.style.heightMm === "number" ? mmToPx(block.style.heightMm) : 0;
    const imageHeight = fromMm > 0 ? fromMm : width * 0.62;
    const caption = data.captionVisible ? 22 : 0;
    return imageHeight + caption + extra;
  }
  if (block.type === "video") return 220 + extra;
  if (block.type === "qr") return 190 + extra;
  if (block.type === "table") {
    const rows = Array.isArray((block.data as { rows?: unknown[] })?.rows)
      ? ((block.data as { rows: unknown[] }).rows.length || 1)
      : 2;
    return rows * 34 + extra;
  }
  if (block.type === "code") {
    const lines = Math.max(1, collectPlainText(block.data).split("\n").length);
    return lines * 18 + 28 + extra;
  }

  const heading = block.type === "heading" ? effectiveHeadingSize(block.style, block.data) : undefined;
  const fontSize = block.style.fontSize ?? (heading === 1 ? 28 : heading === 2 ? 22 : heading === 3 ? 18 : 15);
  const lineHeight = block.style.lineHeight ?? (heading ? 1.25 : book.lineHeight || 1.15);
  const text = collectPlainText(block.data).trim();
  const charsPerLine = Math.max(8, Math.floor(contentWidth / Math.max(6, fontSize * 0.48)));
  const paragraphs = Math.max(1, text ? text.split(/\n+/).length : 1);
  const lines = Math.max(paragraphs, Math.ceil(Math.max(text.length, 1) / charsPerLine));
  const margin = heading ? 10 : 11;
  return lines * fontSize * lineHeight + margin + extra;
}

export function paginateChapterBlocks(
  blocks: ContentBlock[],
  book: Book,
  heights?: Map<string, number>,
): ContentBlock[][] {
  const px = pagePixels(resolvePageSpec(book));
  const flow = blocks.filter((block) => !isFree(block.style));
  const free = blocks.filter((block) => isFree(block.style));
  const items = flow.map((block) => ({
    id: block.id,
    height: heights?.get(block.id) ?? estimateBlockHeight(block, px.contentWidth, book),
    kind: block.type === "pageBreak" ? ("break" as const) : ("block" as const),
    label: textExcerpt(block.data, blockKindLabel(block.type)),
  }));
  const fit = fitBlocksToPages(items, px.contentHeight);
  const byId = new Map(flow.map((block) => [block.id, block]));
  const pages = fit.pages.map((ids) =>
    ids
      .map((id) => byId.get(id))
      .filter((block): block is ContentBlock => block != null && block.type !== "pageBreak"),
  );
  const maxFree = free.reduce((max, block) => Math.max(max, freePageIndex(block.style)), -1);
  while (pages.length <= maxFree) pages.push([]);
  if (pages.length === 0) pages.push([]);
  return pages.map((page, index) => [...page, ...freeBlocksOnPage(free, index)]);
}

export function measureChapterHeights(root: ParentNode): Map<string, number> {
  return measureFlowHeights(root);
}

export function buildPagedHtml(source: ExportSource, mode: "html" | "pdf" = "pdf"): string {
  const chapters = orderedExportChapters(source.chapters);
  const spec = resolvePageSpec(source.book);
  const bounds = freeBounds(source.book);
  const extras = mergeBookExtras(parseExtras(source.book.bookExtrasJson));
  const pagesByChapter = new Map<string, ContentBlock[][]>();
  for (const chapter of chapters) {
    pagesByChapter.set(chapter.id, paginateChapterBlocks(blocksForChapter(source.blocks, chapter.id), source.book));
  }
  const starts = computePageStarts(source.book, chapters, pagesByChapter);
  const body: string[] = [];
  for (const chapter of chapters) {
    const pages = pagesByChapter.get(chapter.id) ?? [[]];
    const start = starts.get(chapter.id) ?? { n: source.book.pageNumberStart, roman: false };
    pages.forEach((page, sliceIndex) => {
      const mark = { n: start.n + sliceIndex, roman: start.roman };
      const sheetClass = chapter.title === "Kapak" ? "sheet book-page cover" : isContentsTitle(chapter.title) ? "sheet book-page toc" : "sheet book-page";
      const idAttr = sliceIndex === 0 ? ` id="chapter-${escapeHtml(chapter.id)}"` : "";
      const content =
        isContentsTitle(chapter.title) && sliceIndex === 0
          ? renderToc(chapters, starts)
          : page.map((block) => renderBlock(block, source.assets, mode === "pdf" ? "pdf" : "html", undefined, bounds)).join("");
      body.push(
        `<section class="${sheetClass}"${idAttr}>${content}${pageNumberHtml(source.book, mark)}</section>`,
      );
    });
  }
  const theme = `html,body{background:${escapeHtml(source.book.pageColor)};color:${escapeHtml(source.book.inkColor)};font-family:${escapeHtml(source.book.fontFamily)};line-height:${source.book.lineHeight}}`;
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(source.book.title)}</title>
<style>${buildSheetCss(spec, mode)}${BOOK_PAGE_CSS}${textStylesToCss(extras.textStyles)}${theme}</style>
</head>
<body>
${body.join("\n")}
</body>
</html>`;
}

export async function buildEpubBlob(source: ExportSource): Promise<Blob> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );
  const extras = mergeBookExtras(parseExtras(source.book.bookExtrasJson));
  zip.file(
    "EPUB/css/book.css",
    `${EPUB_PAGE_CSS}
body{font-family:${cssFont(source.book.fontFamily)};line-height:${source.book.lineHeight};color:${source.book.inkColor};background:${source.book.pageColor}}
${textStylesToCss(extras.textStyles).replaceAll(".book-page", "body")}`,
  );

  const chapters = orderedExportChapters(source.chapters);
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="css" href="css/book.css" media-type="text/css"/>`,
  ];
  const spine: string[] = [];
  const navItems: string[] = [];
  const packedImages = new Map<string, string>();
  let imageIndex = 0;

  for (const [index, chapter] of chapters.entries()) {
    const blocks = blocksForChapter(source.blocks, chapter.id);
    const imageMap = new Map<string, string>();
    for (const block of blocks) {
      if (block.type !== "image") continue;
      const path = readImageData(block.data).relativePath;
      if (!path || packedImages.has(path) || imageMap.has(path)) continue;
      const packed = packAsset(source.assets[path], path, imageIndex);
      if (!packed) continue;
      imageIndex += 1;
      packedImages.set(path, packed.href);
      imageMap.set(path, packed.href);
      zip.file(`EPUB/${packed.href}`, packed.bytes);
      manifest.push(`<item id="img${imageIndex}" href="${packed.href}" media-type="${packed.mime}"/>`);
    }
    const href = `chapter-${index}.xhtml`;
    const heading = chapterHeading(chapter);
    const first = blocks.find((block) => block.type !== "pageBreak");
    const injectHeading = first?.type !== "heading";
    const body = [
      injectHeading ? `<h1>${escapeHtml(heading)}</h1>` : "",
      ...blocks.map((block) => renderBlock(block, source.assets, "epub", packedImages)),
    ].join("");
    zip.file(
      `EPUB/${href}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head><title>${escapeXml(heading)}</title><link rel="stylesheet" href="css/book.css"/></head>
<body id="chapter-${escapeXml(chapter.id)}">${body}</body>
</html>`,
    );
    manifest.push(`<item id="ch${index}" href="${href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="ch${index}"/>`);
    navItems.push(`<li><a href="${href}">${escapeXml(heading)}</a></li>`);
  }

  zip.file(
    "EPUB/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="tr">
<head><title>İçerik</title></head>
<body><nav epub:type="toc"><ol>${navItems.join("")}</ol></nav></body>
</html>`,
  );
  zip.file(
    "EPUB/package.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="tr">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${escapeXml(source.book.id)}</dc:identifier>
    <dc:title>${escapeXml(source.book.title)}</dc:title>
    <dc:language>${escapeXml(source.book.language || "tr")}</dc:language>
    <dc:creator>${escapeXml(source.book.author ?? "")}</dc:creator>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</meta>
  </metadata>
  <manifest>${manifest.join("")}</manifest>
  <spine>${spine.join("")}</spine>
</package>`,
  );
  return zip.generateAsync({ type: "blob", mimeType: "application/epub+zip", compression: "DEFLATE" });
}

function computePageStarts(
  book: Book,
  chapters: Chapter[],
  pagesByChapter: Map<string, ContentBlock[][]>,
): Map<string, PageMark> {
  const map = new Map<string, PageMark>();
  let roman = 1;
  let arabic = Math.max(0, book.pageNumberStart);
  for (const chapter of chapters) {
    const pages = Math.max(1, pagesByChapter.get(chapter.id)?.length ?? 1);
    if (isFrontMatterTitle(chapter.title)) {
      map.set(chapter.id, { n: roman, roman: true });
      roman += pages;
    } else {
      map.set(chapter.id, { n: arabic, roman: false });
      arabic += pages;
    }
  }
  return map;
}

function renderToc(chapters: Chapter[], starts: Map<string, PageMark>): string {
  const items = chapters
    .filter((chapter) => !isFrontMatterTitle(chapter.title) && !chapter.parentId)
    .map((chapter) => {
      const mark = starts.get(chapter.id) ?? { n: 1, roman: false };
      const page = mark.roman ? toRoman(mark.n) : String(mark.n);
      return `<li class="toc-item"><a href="#chapter-${escapeHtml(chapter.id)}"><span class="toc-title">${escapeHtml(chapterHeading(chapter))}</span><span class="toc-dots"></span><span class="toc-page">${escapeHtml(page)}</span></a></li>`;
    })
    .join("");
  return `<h1 style="text-align:center">İçerik</h1><ol class="toc-list">${items}</ol>`;
}

function renderBlock(
  block: ContentBlock,
  assets: Record<string, string>,
  mode: "html" | "pdf" | "epub",
  packedImages?: Map<string, string>,
  bounds?: FreeBounds,
): string {
  const wrap = (inner: string) => wrapBlock(block, inner, bounds);
  if (mode === "pdf" && block.data && typeof block.data === "object" && (block.data as { showInPdf?: boolean }).showInPdf === false) {
    return "";
  }
  if (mode === "epub" && block.data && typeof block.data === "object" && (block.data as { showInEpub?: boolean }).showInEpub === false) {
    return "";
  }
  if (block.type === "pageBreak") return `<div class="page-break"></div>`;
  if (block.type === "divider") return wrap("<hr/>");
  if (block.type === "image") {
    const data = readImageData(block.data);
    const src = data.relativePath
      ? packedImages?.get(data.relativePath) ?? assets[data.relativePath] ?? ""
      : "";
    if (!src) return "";
    const boxed = isFree(block.style) || isWrap(block.style);
    const width = boxed ? 100 : data.width;
    const caption = data.captionVisible
      ? `<figcaption class="media-cap">${escapeHtml(data.captionCustom ? data.caption : data.caption || "Resim")}</figcaption>`
      : "";
    return wrap(
      `<figure style="width:${width}%;margin-left:${data.align === "left" ? "0" : "auto"};margin-right:${data.align === "right" ? "0" : "auto"}"><img src="${escapeHtml(src)}" alt="${escapeHtml(data.alt)}" style="width:100%;height:auto"/>${caption}</figure>`,
    );
  }
  if (block.type === "table") {
    const rows = Array.isArray((block.data as { rows?: unknown }).rows) ? ((block.data as { rows: unknown[] }).rows) : [];
    const html = rows
      .map((row, index) => {
        const cells = Array.isArray(row) ? row : [];
        return `<tr>${cells
          .map((cell) => (index === 0 ? `<th>${escapeHtml(String(cell ?? ""))}</th>` : `<td>${escapeHtml(String(cell ?? ""))}</td>`))
          .join("")}</tr>`;
      })
      .join("");
    return wrap(`<table>${html}</table>`);
  }
  if (block.type === "code") {
    const code = typeof (block.data as { code?: unknown })?.code === "string" ? (block.data as { code: string }).code : collectPlainText(block.data);
    return wrap(`<pre><code>${escapeHtml(code)}</code></pre>`);
  }
  const inner = renderTipTap((block.data as { content?: unknown })?.content ?? block.data);
  if (block.type === "quote") return wrap(`<blockquote>${inner}</blockquote>`);
  if (block.type === "infoBox") {
    const title = typeof (block.data as { title?: unknown })?.title === "string" ? (block.data as { title: string }).title : "ÖNEMLİ";
    return wrap(`<aside class="info"><strong>${escapeHtml(title)}</strong>${inner}</aside>`);
  }
  if (block.type === "warningBox") {
    const title = typeof (block.data as { title?: unknown })?.title === "string" ? (block.data as { title: string }).title : "UYARI";
    return wrap(`<aside class="warn"><strong>${escapeHtml(title)}</strong>${inner}</aside>`);
  }
  return wrap(inner);
}

function wrapBlock(block: ContentBlock, inner: string, bounds?: FreeBounds): string {
  if (!inner) return "";
  const style = block.style ?? {};
  const css: string[] = [];
  if (style.color) css.push(`color:${style.color}`);
  if (style.background) css.push(`background:${style.background}`);
  if (style.fontFamily) css.push(`font-family:${style.fontFamily}`);
  if (style.fontSize) css.push(`font-size:${style.fontSize}px`);
  if (style.align) css.push(`text-align:${style.align}`);
  if (style.lineHeight) css.push(`line-height:${style.lineHeight}`);
  if (style.marginTop != null) css.push(`margin-top:${style.marginTop}px`);
  if (style.marginBottom != null) css.push(`margin-bottom:${style.marginBottom}px`);
  if (style.marginLeft != null) css.push(`margin-left:${style.marginLeft}px`);
  if (style.marginRight != null) css.push(`margin-right:${style.marginRight}px`);
  if (style.textIndent != null) css.push(`text-indent:${style.textIndent}px`);
  if (style.listMarker && block.type !== "heading") {
    css.push(`--ks-list-type:${style.listMarker}`);
  }
  const heading = style.fontSize ? undefined : effectiveHeadingSize(style, block.data);
  const attrs = [
    `data-block-kind="${escapeHtml(block.type)}"`,
    style.textStyle ? `data-text-style="${escapeHtml(style.textStyle)}"` : "",
    heading ? `data-heading-size="${heading}"` : "",
    style.fontSize ? `data-block-font=""` : "",
    style.marginTop != null || style.marginBottom != null ? `data-spaced=""` : "",
    style.listMarker && block.type !== "heading" ? `data-list-marker="${escapeHtml(style.listMarker)}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (isFree(style) && block.type !== "qr") {
    const box = bounds
      ? readFreeBox(style, bounds)
      : { x: style.x ?? 6, y: style.y ?? 8, width: style.width ?? 88 };
    css.push(
      `position:absolute`,
      `left:${box.x}%`,
      `top:${box.y}%`,
      `width:${box.width}%`,
      `box-sizing:border-box`,
      `z-index:${style.placement === "freeBehind" ? 1 : 4}`,
    );
    return `<div class="textbox" ${attrs} style="${css.join(";")}">${inner}</div>`;
  }
  const wrapWidth = `${clampWrapWidth(style.width)}%`;
  if (style.placement === "wrapLeft") css.push("float:left", "clear:left", `width:${wrapWidth}`, `max-width:${wrapWidth}`, "margin:0 16px 12px 0");
  if (style.placement === "wrapRight") css.push("float:right", "clear:right", `width:${wrapWidth}`, `max-width:${wrapWidth}`, "margin:0 0 12px 16px");
  return `<div ${attrs} style="${css.join(";")}">${inner}</div>`;
}

function renderTipTap(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const obj = node as Record<string, unknown>;
  const kind = typeof obj.type === "string" ? obj.type : "";
  if (kind === "text") {
    let text = escapeHtml(typeof obj.text === "string" ? obj.text : "");
    const marks = Array.isArray(obj.marks) ? obj.marks : [];
    for (const mark of marks) {
      if (!mark || typeof mark !== "object") continue;
      const type = (mark as { type?: string }).type;
      const attrs = ((mark as { attrs?: Record<string, unknown> }).attrs ?? {}) as Record<string, unknown>;
      if (type === "bold") text = `<strong>${text}</strong>`;
      if (type === "italic") text = `<em>${text}</em>`;
      if (type === "underline") text = `<u>${text}</u>`;
      if (type === "link") text = `<a href="${escapeHtml(String(attrs.href ?? "#"))}">${text}</a>`;
      if (type === "textStyle") {
        const styles = [
          typeof attrs.color === "string" ? `color:${attrs.color}` : "",
          typeof attrs.fontSize === "string" ? `font-size:${attrs.fontSize}` : "",
          typeof attrs.fontFamily === "string" ? `font-family:${attrs.fontFamily}` : "",
        ]
          .filter(Boolean)
          .join(";");
        if (styles) text = `<span style="${styles}">${text}</span>`;
      }
    }
    return text;
  }
  const children = Array.isArray(obj.content) ? obj.content.map(renderTipTap).join("") : "";
  if (kind === "doc") return children;
  if (kind === "paragraph") return `<p>${children}</p>`;
  if (kind === "heading") {
    const level = Math.min(3, Math.max(1, Number((obj.attrs as { level?: number } | undefined)?.level ?? 2)));
    return `<h${level}>${children}</h${level}>`;
  }
  if (kind === "blockquote") return `<blockquote>${children}</blockquote>`;
  if (kind === "bulletList") return `<ul>${children}</ul>`;
  if (kind === "orderedList") return `<ol>${children}</ol>`;
  if (kind === "listItem") return `<li>${children}</li>`;
  if (kind === "hardBreak") return "<br/>";
  if (kind === "horizontalRule") return "<hr/>";
  return children;
}

function pageNumberHtml(book: Book, mark: PageMark): string {
  if (!book.pageNumbers) return "";
  const align = book.pageNumberAlign === "left" || book.pageNumberAlign === "right" ? book.pageNumberAlign : "center";
  const label = mark.roman ? toRoman(mark.n) : String(mark.n);
  return `<div class="page-num" style="text-align:${align}">${label}</div>`;
}

function chapterHeading(chapter: Chapter): string {
  return chapter.number ? `${chapter.number} ${chapter.title}` : chapter.title;
}

function parseExtras(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function packAsset(
  dataUrl: string | undefined,
  relativePath: string,
  index: number,
): { href: string; bytes: Uint8Array; mime: string } | null {
  if (!dataUrl?.startsWith("data:")) return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1] || "image/jpeg";
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : mime.includes("svg") ? "svg" : "jpg";
  const base = relativePath.split("/").pop()?.replace(/[^\w.-]+/g, "_") || `img-${index}.${ext}`;
  return { href: `images/${index}-${base}`, bytes, mime };
}

function cssFont(name: string): string {
  const cleaned = name.replace(/['";]/g, "").trim() || "sans-serif";
  return /\s/.test(cleaned) ? `"${cleaned}",sans-serif` : `${cleaned},sans-serif`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

function escapeXml(value: string): string {
  return escapeHtml(value).replace(/'/g, "&apos;");
}
