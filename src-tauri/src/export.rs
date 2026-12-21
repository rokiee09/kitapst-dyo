use crate::database;
use crate::error::AppError;
use crate::filesystem;
use crate::models::{Book, Chapter, ContentBlock};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;
use zip::ZipWriter;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunExportPayload {
    pub format: String,
    pub include_toc: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunExportResult {
    pub format: String,
    pub output_path: String,
}

#[tauri::command]
pub fn export_book(
    state: tauri::State<AppState>,
    payload: RunExportPayload,
) -> Result<RunExportResult, AppError> {
    let format = payload.format.trim().to_lowercase();
    let include_toc = payload.include_toc.unwrap_or(true);
    let conn = state.db()?;
    let book = database::get_book(&conn)?;
    let chapters = database::list_chapters(&conn, &book.id)?;
    let ordered = ordered_chapters(&chapters);
    let mut rendered = Vec::new();
    for chapter in &ordered {
        let blocks = database::list_blocks(&conn, &chapter.id)?;
        rendered.push(RenderedChapter {
            chapter: (*chapter).clone(),
            blocks,
        });
    }
    drop(conn);

    let root = state.project_root()?;
    filesystem::ensure_project_layout(&root)?;
    let slug = ascii_slug(&book.title);
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");

    let output_path = match format.as_str() {
        "html" => export_html(&root, &book, &rendered, include_toc, &slug, &stamp)?,
        "epub" => export_epub(&root, &book, &rendered, include_toc, &slug, &stamp)?,
        "pdf" => export_pdf(&root, &book, &rendered, include_toc, &slug, &stamp, false)?,
        "printPdf" | "print-pdf" | "baski" => {
            export_pdf(&root, &book, &rendered, include_toc, &slug, &stamp, true)?
        }
        "mobile" => export_mobile(&root, &book, &rendered, include_toc, &slug, &stamp)?,
        other => {
            return Err(AppError::user(
                "Desteklenmeyen dışa aktarma biçimi.",
                format!("format={other}"),
            ))
        }
    };

    Ok(RunExportResult {
        format,
        output_path: output_path.to_string_lossy().to_string(),
    })
}

struct RenderedChapter {
    chapter: Chapter,
    blocks: Vec<ContentBlock>,
}

fn ordered_chapters(chapters: &[Chapter]) -> Vec<Chapter> {
    fn walk(items: &[Chapter], parent: Option<&str>, out: &mut Vec<Chapter>) {
        let mut kids: Vec<&Chapter> = items
            .iter()
            .filter(|chapter| chapter.parent_id.as_deref() == parent)
            .collect();
        kids.sort_by_key(|chapter| chapter.order);
        for kid in kids {
            out.push(kid.clone());
            walk(items, Some(&kid.id), out);
        }
    }
    let mut out = Vec::new();
    walk(chapters, None, &mut out);
    if out.is_empty() {
        let mut rest = chapters.to_vec();
        rest.sort_by_key(|chapter| chapter.order);
        return rest;
    }
    out
}

fn export_html(
    root: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
    include_toc: bool,
    slug: &str,
    stamp: &impl std::fmt::Display,
) -> Result<PathBuf, AppError> {
    let dir = root.join("exports").join("html").join(format!("{slug}-{stamp}"));
    fs::create_dir_all(dir.join("images"))?;
    let extras = crate::book_extras::parse_book_extras(book);
    let mut extra = extras.text_styles_css;
    extra.push_str(&crate::book_extras::cover_theme_css(&extras.cover_theme));
    let html = build_html(root, book, chapters, include_toc, &dir, &extra, false, false)?;
    let path = dir.join("index.html");
    fs::write(&path, html)?;
    Ok(path)
}

fn export_epub(
    root: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
    include_toc: bool,
    slug: &str,
    stamp: &impl std::fmt::Display,
) -> Result<PathBuf, AppError> {
    let path = root
        .join("exports")
        .join("epub")
        .join(format!("{slug}-{stamp}.epub"));
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = fs::File::create(&path)?;
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("mimetype", stored)?;
    zip.write_all(b"application/epub+zip")?;

    zip.start_file("META-INF/container.xml", deflated)?;
    zip.write_all(
        br#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#,
    )?;

    zip.start_file("EPUB/css/book.css", deflated)?;
    zip.write_all(epub_css(book).as_bytes())?;

    let mut manifest = String::from(
        r#"<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="css/book.css" media-type="text/css"/>"#,
    );
    let mut spine = String::new();
    let mut nav_items = String::new();
    let mut image_counter = 0usize;

    for (index, chapter) in chapters.iter().enumerate() {
        let inject_heading = chapter
            .blocks
            .iter()
            .find(|block| block.block_type != "pageBreak")
            .map(|block| block.block_type != "heading")
            .unwrap_or(true);
        let mut xhtml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head><title>{}</title><link rel="stylesheet" href="css/book.css"/></head>
<body id="chapter-{}">
{}
"#,
            escape_xml(&chapter_heading(&chapter.chapter)),
            chapter.chapter.id,
            if inject_heading {
                format!("<h1>{}</h1>", escape_xml(&chapter_heading(&chapter.chapter)))
            } else {
                String::new()
            },
        );
        let mut caption_counts = CaptionCounts::default();
        for block in &chapter.blocks {
            let (html, images) = render_block_html(root, block, None, &mut image_counter, &mut caption_counts)?;
            for (filename, bytes, media) in images {
                zip.start_file(format!("EPUB/images/{filename}"), deflated)?;
                zip.write_all(&bytes)?;
                manifest.push_str(&format!(
                    r#"<item id="img{}" href="images/{filename}" media-type="{media}"/>"#,
                    filename.replace('.', "-")
                ));
            }
            xhtml.push_str(&html);
        }
        xhtml.push_str("</body></html>");
        let href = format!("chapter-{index}.xhtml");
        zip.start_file(format!("EPUB/{href}"), deflated)?;
        zip.write_all(xhtml.as_bytes())?;
        manifest.push_str(&format!(
            r#"<item id="ch{index}" href="{href}" media-type="application/xhtml+xml"/>"#
        ));
        spine.push_str(&format!(r#"<itemref idref="ch{index}"/>"#));
        nav_items.push_str(&format!(
            r#"<li><a href="{href}">{}</a></li>"#,
            escape_xml(&chapter_heading(&chapter.chapter))
        ));
    }

    let nav = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="tr">
<head><title>İçerik</title></head>
<body>
<nav epub:type="toc"><ol>{}</ol></nav>
</body></html>"#,
        if include_toc { nav_items } else { String::new() }
    );
    zip.start_file("EPUB/nav.xhtml", deflated)?;
    zip.write_all(nav.as_bytes())?;

    let opf = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="tr">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:{}</dc:identifier>
    <dc:title>{}</dc:title>
    <dc:language>{}</dc:language>
    <dc:creator>{}</dc:creator>
    <meta property="dcterms:modified">{}</meta>
  </metadata>
  <manifest>{}</manifest>
  <spine>{}</spine>
</package>"#,
        book.id,
        escape_xml(&book.title),
        escape_xml(&book.language),
        escape_xml(book.author.as_deref().unwrap_or("")),
        chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ"),
        manifest,
        spine
    );
    zip.start_file("EPUB/package.opf", deflated)?;
    zip.write_all(opf.as_bytes())?;
    zip.finish()?;
    Ok(path)
}

fn export_pdf(
    root: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
    include_toc: bool,
    slug: &str,
    stamp: &impl std::fmt::Display,
    print_ready: bool,
) -> Result<PathBuf, AppError> {
    let work = root
        .join("exports")
        .join("pdf")
        .join(format!(
            "{slug}-{}-{stamp}-src",
            if print_ready { "baski" } else { "pdf" }
        ));
    fs::create_dir_all(work.join("images"))?;
    let extras = crate::book_extras::parse_book_extras(book);
    let page = crate::page_spec::resolve_page_spec(book);
    let mut extra_css = extras.text_styles_css.clone();
    extra_css.push_str(&crate::book_extras::cover_theme_css(&extras.cover_theme));
    if print_ready {
        extra_css.push_str(&crate::book_extras::print_bleed_css(
            extras.bleed_mm,
            page.width_mm,
            page.height_mm,
        ));
    }
    let html = build_html(
        root,
        book,
        chapters,
        include_toc,
        &work,
        &extra_css,
        true,
        print_ready,
    )?;
    let html_path = work.join("index.html");
    fs::write(&html_path, html)?;
    let pdf_path = root.join("exports").join("pdf").join(format!(
        "{slug}-{}-{stamp}.pdf",
        if print_ready { "baski" } else { "pdf" }
    ));
    fs::create_dir_all(pdf_path.parent().unwrap_or(root))?;
    let temp_dir = std::env::temp_dir().join("kitap-studiosu-pdf");
    let _ = fs::remove_dir_all(&temp_dir);
    let _ = copy_dir_all(&work, &temp_dir);
    let temp_html = temp_dir.join("index.html");
    let temp_pdf = std::env::temp_dir().join("kitap-studiosu-export.pdf");
    let _ = fs::remove_file(&temp_pdf);
    if print_html_to_pdf(&temp_html, &temp_pdf) || print_html_to_pdf(&html_path, &pdf_path) {
        if temp_pdf.is_file() {
            let _ = fs::copy(&temp_pdf, &pdf_path);
        }
        if pdf_path.is_file() && fs::metadata(&pdf_path).map(|m| m.len() > 500).unwrap_or(false) {
            return Ok(pdf_path);
        }
    }
    write_plain_pdf(&pdf_path, book, chapters)?;
    Ok(pdf_path)
}

fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_all(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

fn print_html_to_pdf(html_path: &Path, pdf_path: &Path) -> bool {
    let browsers = [
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    let html_url = file_url(html_path);
    let pdf_arg = format!("--print-to-pdf={}", pdf_path.display());
    let profile = std::env::temp_dir().join("kitap-studiosu-pdf-profile");
    let _ = fs::create_dir_all(&profile);
    let profile_arg = format!("--user-data-dir={}", profile.display());
    let headless_modes = ["--headless", "--headless=old", "--headless=new"];
    for browser in browsers {
        if !Path::new(browser).is_file() {
            continue;
        }
        for headless in headless_modes {
            let _ = fs::remove_file(pdf_path);
            let mut cmd = Command::new(browser);
            cmd.args([
                headless,
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                "--allow-file-access-from-files",
                "--hide-scrollbars",
                "--no-pdf-header-footer",
                "--print-to-pdf-no-header",
                "--run-all-compositor-stages-before-draw",
                "--virtual-time-budget=20000",
                &profile_arg,
                &pdf_arg,
                &html_url,
            ]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let _ = cmd.status();
            if wait_for_pdf(pdf_path) {
                return true;
            }
        }
    }
    false
}

fn wait_for_pdf(path: &Path) -> bool {
    for _ in 0..80 {
        if path.is_file() && fs::metadata(path).map(|m| m.len() > 500).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(120));
            return true;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    false
}

fn file_url(path: &Path) -> String {
    let mut raw = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_string();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        raw = stripped.to_string();
    }
    raw = raw.replace('\\', "/");
    let encoded = raw
        .split('/')
        .map(|part| {
            if part.is_empty() || part.ends_with(':') {
                part.to_string()
            } else {
                let mut out = String::new();
                for byte in part.bytes() {
                    match byte {
                        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                            out.push(byte as char);
                        }
                        _ => out.push_str(&format!("%{byte:02X}")),
                    }
                }
                out
            }
        })
        .collect::<Vec<_>>()
        .join("/");
    format!("file:///{encoded}")
}

fn export_mobile(
    root: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
    include_toc: bool,
    slug: &str,
    stamp: &impl std::fmt::Display,
) -> Result<PathBuf, AppError> {
    let dir = root
        .join("exports")
        .join("mobile")
        .join(format!("{slug}-{stamp}"));
    fs::create_dir_all(dir.join("images"))?;
    let html = build_html(root, book, chapters, include_toc, &dir, MOBILE_CSS, false, false)?;
    fs::write(dir.join("index.html"), html)?;
    let zip_path = root
        .join("exports")
        .join("mobile")
        .join(format!("{slug}-{stamp}.zip"));
    zip_folder(&dir, &zip_path)?;
    Ok(zip_path)
}

fn zip_folder(dir: &Path, zip_path: &Path) -> Result<(), AppError> {
    if let Some(parent) = zip_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = fs::File::create(zip_path)?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    add_folder_to_zip(&mut zip, dir, dir, options)?;
    zip.finish()?;
    Ok(())
}

fn add_folder_to_zip(
    zip: &mut ZipWriter<fs::File>,
    root: &Path,
    current: &Path,
    options: SimpleFileOptions,
) -> Result<(), AppError> {
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let path = entry.path();
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if path.is_dir() {
            add_folder_to_zip(zip, root, &path, options)?;
        } else if path.is_file() {
            zip.start_file(relative, options)?;
            zip.write_all(&fs::read(&path)?)?;
        }
    }
    Ok(())
}

fn write_plain_pdf(
    path: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
) -> Result<(), AppError> {
    let mut pages: Vec<Vec<String>> = Vec::new();
    for chapter in chapters {
        for slice in split_export_pages(&chapter.blocks, true, book) {
            let mut text = String::new();
            for block in slice {
                let extracted = extract_plain(&block.data);
                if !extracted.trim().is_empty() {
                    text.push_str(&extracted);
                    text.push('\n');
                }
            }
            let latin = latinize(&text);
            let mut lines = wrap_pdf_lines(&latin, 72);
            if lines.is_empty() {
                lines.push(" ".to_string());
            }
            lines.truncate(38);
            pages.push(lines);
        }
    }
    if pages.is_empty() {
        pages.push(vec![latinize(&book.title)]);
    }

    let page_count = pages.len();
    let font_id = 3;
    let mut kids = String::new();
    for index in 0..page_count {
        let page_id = 4 + index * 2;
        if index > 0 {
            kids.push(' ');
        }
        kids.push_str(&format!("{page_id} 0 R"));
    }

    let page_spec = crate::page_spec::resolve_page_spec(book);
    let media_w = ((page_spec.width_mm * 72.0 / 25.4) * 100.0).round() / 100.0;
    let media_h = ((page_spec.height_mm * 72.0 / 25.4) * 100.0).round() / 100.0;
    let mut body_objects: Vec<Vec<u8>> = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {page_count} >>").into_bytes(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
    ];
    for page in &pages {
        let mut stream = String::from("BT\n/F1 11 Tf\n48 640 Td\n");
        for (line_index, line) in page.iter().enumerate() {
            if line_index > 0 {
                stream.push_str("0 -15 Td\n");
            }
            stream.push_str(&format!("({}) Tj\n", pdf_escape(line)));
        }
        stream.push_str("ET\n");
        let content = format!(
            "<< /Length {} >>\nstream\n{}endstream",
            stream.as_bytes().len(),
            stream
        );
        let content_id = body_objects.len() + 2;
        let page_obj = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {media_w} {media_h}] /Contents {content_id} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>"
        );
        body_objects.push(page_obj.into_bytes());
        body_objects.push(content.into_bytes());
    }

    let mut pdf: Vec<u8> = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, object) in body_objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", body_objects.len() + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            body_objects.len() + 1,
            xref
        )
        .as_bytes(),
    );
    fs::write(path, pdf)?;
    Ok(())
}

fn extract_plain(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .map(extract_plain)
            .filter(|item| !item.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
        serde_json::Value::Object(map) => {
            if let Some(text) = map.get("text").and_then(|item| item.as_str()) {
                return text.to_string();
            }
            map.values()
                .map(extract_plain)
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        }
        _ => String::new(),
    }
}

fn latinize(input: &str) -> String {
    input
        .chars()
        .map(|ch| match ch {
            'ş' | 'Ş' => 's',
            'ğ' | 'Ğ' => 'g',
            'ü' | 'Ü' => 'u',
            'ö' | 'Ö' => 'o',
            'ç' | 'Ç' => 'c',
            'ı' | 'İ' => 'i',
            'â' => 'a',
            'î' => 'i',
            'û' => 'u',
            c if c.is_ascii() => c,
            _ => '?',
        })
        .collect()
}

fn wrap_pdf_lines(text: &str, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text.split('\n') {
        if paragraph.is_empty() {
            lines.push(String::new());
            continue;
        }
        let mut current = String::new();
        for word in paragraph.split_whitespace() {
            if current.is_empty() {
                current.push_str(word);
            } else if current.len() + 1 + word.len() <= width {
                current.push(' ');
                current.push_str(word);
            } else {
                lines.push(current);
                current = word.to_string();
            }
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    lines
}

fn pdf_escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('(', "\\(")
        .replace(')', "\\)")
}

fn build_html(
    root: &Path,
    book: &Book,
    chapters: &[RenderedChapter],
    include_toc: bool,
    out_dir: &Path,
    extra_css: &str,
    paged: bool,
    print_ready: bool,
) -> Result<String, AppError> {
    let mut body = String::new();
    let mut image_counter = 0usize;
    let _ = include_toc;
    let page_starts = compute_page_starts(book, chapters, paged);
    let crop = if print_ready {
        r#"<div class="crop-marks" aria-hidden="true"><span class="crop-tl-h"></span><span class="crop-tl-v"></span><span class="crop-tr-h"></span><span class="crop-tr-v"></span><span class="crop-bl-h"></span><span class="crop-bl-v"></span><span class="crop-br-h"></span><span class="crop-br-v"></span></div>"#
    } else {
        ""
    };
    for chapter in chapters.iter() {
        let slices = split_export_pages(&chapter.blocks, paged, book);
        let start = page_starts
            .get(&chapter.chapter.id)
            .copied()
            .unwrap_or(PageMark {
                n: book.page_number_start,
                roman: false,
            });
        let is_cover = chapter.chapter.title == "Kapak";
        let is_toc = chapter.chapter.title == "İçindekiler" || chapter.chapter.title == "İçerik";
        for (slice_index, slice) in slices.iter().enumerate() {
            let mark = PageMark {
                n: start.n + slice_index as i64,
                roman: start.roman,
            };
            let sheet_class = if is_cover {
                "sheet book-page cover"
            } else if is_toc {
                "sheet book-page toc"
            } else {
                "sheet book-page"
            };
            let id_attr = if slice_index == 0 {
                format!(" id=\"chapter-{}\"", chapter.chapter.id)
            } else {
                String::new()
            };
            body.push_str(&format!("<section class=\"{sheet_class}\"{id_attr}>"));
            body.push_str(crop);
            let mut caption_counts = CaptionCounts::default();
            if is_toc && slice_index == 0 {
                body.push_str(&render_toc_nav(chapters, &page_starts));
            } else {
                for block in slice {
                    if paged && hidden_in_pdf(block) {
                        continue;
                    }
                    let (html, _) = render_block_html(
                        root,
                        block,
                        Some(out_dir),
                        &mut image_counter,
                        &mut caption_counts,
                    )?;
                    body.push_str(&html);
                }
            }
            body.push_str(&page_number_html(book, mark));
            body.push_str("</section>");
        }
    }
    let extras = crate::book_extras::parse_book_extras(book);
    let theme_css = if paged {
        format!(
            "html,body{{background:{};color:{};font-family:{};line-height:{}}}",
            escape_html(&book.page_color),
            escape_html(&book.ink_color),
            escape_html(&book.font_family),
            book.line_height
        )
    } else {
        format!(
            "body{{background:{};color:{};font-family:{};line-height:{}}}",
            escape_html(&book.page_color),
            escape_html(&book.ink_color),
            escape_html(&book.font_family),
            book.line_height
        )
    };
    let page = crate::page_spec::resolve_page_spec(book);
    let sheet_css = if print_ready {
        String::new()
    } else {
        crate::page_spec::build_sheet_css(&page, paged)
    };
    let styles_css = extras.text_styles_css;
    let cover_css = crate::book_extras::cover_theme_css(&extras.cover_theme);
    let base_css = if paged {
        format!("{sheet_css}{PDF_BLOCK_CSS}{styles_css}{cover_css}")
    } else {
        format!("{HTML_SHELL_CSS}{sheet_css}{HTML_BLOCK_CSS}{styles_css}{cover_css}")
    };
    Ok(format!(
        r#"<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{}</title>
<style>{}{}{}</style>
</head>
<body>
{}
</body>
</html>"#,
        escape_html(&book.title),
        base_css,
        theme_css,
        extra_css,
        body
    ))
}

#[derive(Clone, Copy)]
struct PageMark {
    n: i64,
    roman: bool,
}

fn compute_page_starts(
    book: &Book,
    chapters: &[RenderedChapter],
    paged: bool,
) -> std::collections::HashMap<String, PageMark> {
    let mut map = std::collections::HashMap::new();
    let mut roman_n = 1i64;
    let mut arabic_n = book.page_number_start.max(0);
    for chapter in chapters {
        let pages = split_export_pages(&chapter.blocks, paged, book).len().max(1) as i64;
        let front = database::is_front_matter_title(&chapter.chapter.title);
        if front {
            map.insert(
                chapter.chapter.id.clone(),
                PageMark {
                    n: roman_n,
                    roman: true,
                },
            );
            roman_n += pages;
        } else {
            map.insert(
                chapter.chapter.id.clone(),
                PageMark {
                    n: arabic_n,
                    roman: false,
                },
            );
            arabic_n += pages;
        }
    }
    map
}

fn render_toc_nav(
    chapters: &[RenderedChapter],
    page_starts: &std::collections::HashMap<String, PageMark>,
) -> String {
    let mut html = String::from("<h1 style=\"text-align:center\">İçerik</h1><ol class=\"toc-list\">");
    for chapter in chapters {
        if database::is_front_matter_title(&chapter.chapter.title) {
            continue;
        }
        let mark = page_starts
            .get(&chapter.chapter.id)
            .copied()
            .unwrap_or(PageMark {
                n: 1,
                roman: false,
            });
        let label = chapter_heading(&chapter.chapter);
        let page_label = if mark.roman {
            crate::book_extras::to_roman(mark.n)
        } else {
            mark.n.to_string()
        };
        html.push_str(&format!(
            "<li class=\"toc-item\"><a href=\"#chapter-{id}\"><span class=\"toc-title\">{title}</span><span class=\"toc-dots\"></span><span class=\"toc-page\">{page}</span></a></li>",
            id = chapter.chapter.id,
            title = escape_html(&label),
            page = escape_html(&page_label)
        ));
    }
    html.push_str("</ol>");
    html
}

#[allow(dead_code)]
fn is_front_page(title: &str, names: &[&str]) -> bool {
    let folded = title
        .trim()
        .replace(['İ', 'I'], "i")
        .to_lowercase();
    names.iter().any(|name| folded == *name)
}

fn hidden_in_pdf(block: &ContentBlock) -> bool {
    matches!(block.data.get("showInPdf"), Some(value) if value.as_bool() == Some(false))
}

fn split_export_pages(blocks: &[ContentBlock], paged: bool, book: &Book) -> Vec<Vec<ContentBlock>> {
    if !paged {
        return vec![blocks.to_vec()];
    }
    let page = crate::page_spec::resolve_page_spec(book);
    let px = crate::page_spec::page_pixels(&page);
    let content_width = (px.width - px.padding_left - px.padding_right).max(80.0);
    let content_height = (px.height - px.padding_top - px.padding_bottom).max(120.0);
    let flow: Vec<&ContentBlock> = blocks.iter().filter(|block| !is_free_block(block)).collect();
    let free: Vec<&ContentBlock> = blocks.iter().filter(|block| is_free_block(block)).collect();

    let mut pages: Vec<Vec<ContentBlock>> = vec![Vec::new()];
    let mut used = 0.0;
    let start_page = |pages: &mut Vec<Vec<ContentBlock>>, used: &mut f64| {
        pages.push(Vec::new());
        *used = 0.0;
    };

    for block in flow {
        if block.block_type == "pageBreak" {
            start_page(&mut pages, &mut used);
            continue;
        }
        let height = estimate_block_height(block, content_width, book).max(1.0);
        if height > content_height {
            if !pages.last().map(|page| page.is_empty()).unwrap_or(true) {
                start_page(&mut pages, &mut used);
            }
            if let Some(last) = pages.last_mut() {
                last.push(block.clone());
            }
            start_page(&mut pages, &mut used);
            continue;
        }
        if used + height > content_height + 6.0 && (used > 0.0 || !pages.last().map(|page| page.is_empty()).unwrap_or(true)) {
            start_page(&mut pages, &mut used);
        }
        if let Some(last) = pages.last_mut() {
            last.push(block.clone());
        }
        used += height;
    }

    while pages.len() > 1 && pages.last().map(|page| page.is_empty()).unwrap_or(false) {
        pages.pop();
    }
    let max_free = free
        .iter()
        .map(|block| free_page_index(block))
        .max()
        .unwrap_or(0);
    while pages.len() <= max_free {
        pages.push(Vec::new());
    }
    if pages.is_empty() {
        pages.push(Vec::new());
    }
    for (index, page) in pages.iter_mut().enumerate() {
        for block in &free {
            if free_page_index(block) == index {
                page.push((*block).clone());
            }
        }
    }
    pages
}

fn is_free_block(block: &ContentBlock) -> bool {
    matches!(
        block.style.get("placement").and_then(|value| value.as_str()),
        Some("free" | "freeFront" | "freeBehind")
    )
}

fn free_page_index(block: &ContentBlock) -> usize {
    block
        .style
        .get("pageIndex")
        .and_then(|value| value.as_f64())
        .map(|value| value.max(0.0).round() as usize)
        .unwrap_or(0)
}

fn estimate_block_height(block: &ContentBlock, content_width: f64, book: &Book) -> f64 {
    let pad = if block.style.get("marginTop").is_some() || block.style.get("marginBottom").is_some() {
        0.0
    } else {
        8.0
    };
    let extra = pad
        + block.style.get("marginTop").and_then(|value| value.as_f64()).unwrap_or(0.0)
        + block.style.get("marginBottom").and_then(|value| value.as_f64()).unwrap_or(0.0);
    match block.block_type.as_str() {
        "pageBreak" => 0.0,
        "divider" => 24.0 + extra,
        "image" => {
            let width_pct = block
                .style
                .get("width")
                .and_then(|value| value.as_f64())
                .or_else(|| block.data.get("width").and_then(|value| value.as_f64()))
                .unwrap_or(100.0)
                .clamp(8.0, 100.0);
            let width = (content_width * width_pct / 100.0).max(24.0);
            let from_mm = block
                .style
                .get("heightMm")
                .and_then(|value| value.as_f64())
                .unwrap_or(0.0)
                * crate::page_spec::MM_TO_PX;
            let image_height = if from_mm > 0.0 { from_mm } else { width * 0.62 };
            let caption = if block.data.get("captionVisible").and_then(|value| value.as_bool()) == Some(false) {
                0.0
            } else {
                22.0
            };
            image_height + caption + extra
        }
        "video" => 220.0 + extra,
        "qr" => 190.0 + extra,
        "table" => {
            let rows = block
                .data
                .get("rows")
                .and_then(|value| value.as_array())
                .map(|rows| rows.len().max(1) as f64)
                .unwrap_or(2.0);
            rows * 34.0 + extra
        }
        "code" => {
            let lines = collect_plain_text(&block.data).lines().count().max(1) as f64;
            lines * 18.0 + 28.0 + extra
        }
        _ => {
            let heading = heading_level(block);
            let font_size = block
                .style
                .get("fontSize")
                .and_then(|value| value.as_f64())
                .unwrap_or(match heading {
                    Some(1) => 28.0,
                    Some(3) => 18.0,
                    Some(_) => 22.0,
                    None => 15.0,
                });
            let line_height = block
                .style
                .get("lineHeight")
                .and_then(|value| value.as_f64())
                .unwrap_or(if heading.is_some() { 1.25 } else { book.line_height.max(1.0) });
            let text = collect_plain_text(&block.data);
            let chars_per_line = (content_width / (font_size * 0.48).max(6.0)).floor().max(8.0);
            let paragraphs = text.split('\n').filter(|part| !part.trim().is_empty()).count().max(1) as f64;
            let lines = paragraphs.max((text.chars().count().max(1) as f64 / chars_per_line).ceil());
            let margin = if heading.is_some() { 10.0 } else { 11.0 };
            lines * font_size * line_height + margin + extra
        }
    }
}

fn heading_level(block: &ContentBlock) -> Option<u64> {
    if block.block_type != "heading" {
        return None;
    }
    block
        .style
        .get("headingSize")
        .and_then(|value| value.as_u64())
        .or_else(|| block.data.get("level").and_then(|value| value.as_u64()))
        .filter(|level| (1..=3).contains(level))
}

fn collect_plain_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .map(collect_plain_text)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
        serde_json::Value::Object(map) => {
            let own = map
                .get("text")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string();
            let nested = map
                .iter()
                .filter(|(key, _)| key.as_str() != "text")
                .map(|(_, nested)| collect_plain_text(nested))
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            [own, nested]
                .into_iter()
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        }
        _ => String::new(),
    }
}

fn chapter_heading(chapter: &Chapter) -> String {
    match &chapter.number {
        Some(number) if !number.is_empty() => format!("{number} {}", chapter.title),
        _ => chapter.title.clone(),
    }
}

fn page_number_html(book: &Book, mark: PageMark) -> String {
    if !book.page_numbers {
        return String::new();
    }
    let align = match book.page_number_align.as_str() {
        "left" => "left",
        "right" => "right",
        _ => "center",
    };
    let label = if mark.roman {
        crate::book_extras::to_roman(mark.n)
    } else {
        mark.n.to_string()
    };
    format!(r#"<div class="page-num" style="text-align:{align}">{label}</div>"#)
}

fn render_block_html(
    root: &Path,
    block: &ContentBlock,
    out_dir: Option<&Path>,
    image_counter: &mut usize,
    captions: &mut CaptionCounts,
) -> Result<(String, Vec<(String, Vec<u8>, String)>), AppError> {
    let mut images = Vec::new();
    let html = match block.block_type.as_str() {
        "heading" | "paragraph" | "quote" | "orderedList" | "unorderedList" | "infoBox"
        | "warningBox" | "code" => {
            let inner = render_tiptap(block.data.get("content").unwrap_or(&block.data));
            match block.block_type.as_str() {
                "infoBox" => format!(
                    "<aside class=\"info\"><strong>{}</strong>{}</aside>",
                    escape_html(block.data.get("title").and_then(|v| v.as_str()).unwrap_or("ÖNEMLİ")),
                    inner
                ),
                "warningBox" => format!(
                    "<aside class=\"warn\"><strong>{}</strong>{}</aside>",
                    escape_html(block.data.get("title").and_then(|v| v.as_str()).unwrap_or("UYARI")),
                    inner
                ),
                "quote" => format!("<blockquote>{inner}</blockquote>"),
                "code" => format!(
                    "<pre><code>{}</code></pre>",
                    escape_html(block.data.get("code").and_then(|v| v.as_str()).unwrap_or(""))
                ),
                _ => inner,
            }
        }
        "image" => {
            captions.image += 1;
            let n = captions.image;
            if let Some(rel) = block.data.get("relativePath").and_then(|v| v.as_str()) {
                if let Some((bytes, ext, original_name)) = read_image(root, rel)? {
                    *image_counter += 1;
                    let filename = format!("img-{image_counter}.{ext}", image_counter = *image_counter);
                    let media = match ext.as_str() {
                        "png" => "image/png",
                        "webp" => "image/webp",
                        "svg" => "image/svg+xml",
                        _ => "image/jpeg",
                    };
                    if let Some(dir) = out_dir {
                        fs::create_dir_all(dir.join("images"))?;
                        let dest_name = if original_name.is_empty() {
                            filename.clone()
                        } else {
                            original_name
                        };
                        fs::write(dir.join("images").join(&dest_name), &bytes)?;
                        let alt = block.data.get("alt").and_then(|v| v.as_str()).unwrap_or("");
                        let figure = image_figure_open(block);
                        format!(
                            r#"{figure}<img src="images/{}" alt="{}" style="width:100%;height:auto"/>{}</figure>"#,
                            dest_name,
                            escape_html(alt),
                            caption_html(&block.data, "image", n)
                        )
                    } else {
                        images.push((filename.clone(), bytes, media.to_string()));
                        let alt = block.data.get("alt").and_then(|v| v.as_str()).unwrap_or("");
                        let figure = image_figure_open(block);
                        format!(
                            r#"{figure}<img src="images/{filename}" alt="{}" style="width:100%;height:auto"/>{}</figure>"#,
                            escape_html(alt),
                            caption_html(&block.data, "image", n)
                        )
                    }
                } else {
                    String::new()
                }
            } else {
                String::new()
            }
        }
        "video" => {
            captions.video += 1;
            render_video_html(root, block, out_dir, image_counter, &mut images, captions.video)?
        }
        "qr" => {
            captions.qr += 1;
            render_qr_html(block, out_dir, image_counter, &mut images, captions.qr)?
        }
        "table" => render_table(&block.data),
        "file" => {
            let name = block
                .data
                .get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("Dosya");
            format!("<p>Ek dosya: {}</p>", escape_html(name))
        }
        "divider" => "<hr/>".to_string(),
        "pageBreak" => r#"<div class="page-break"></div>"#.to_string(),
        _ => render_tiptap(block.data.get("content").unwrap_or(&serde_json::Value::Null)),
    };
    Ok((wrap_block_style(block, html), images))
}

fn wrap_block_style(block: &ContentBlock, inner: String) -> String {
    if inner.is_empty() {
        return inner;
    }
    let style = &block.style;
    let placement = style
        .get("placement")
        .and_then(|value| value.as_str())
        .unwrap_or("flow");
    let mut css = String::new();
    if let Some(color) = style.get("color").and_then(|value| value.as_str()) {
        css.push_str(&format!("color:{};", escape_html(color)));
    }
    if let Some(background) = style.get("background").and_then(|value| value.as_str()) {
        css.push_str(&format!("background:{};", escape_html(background)));
    }
    if let Some(family) = style.get("fontFamily").and_then(|value| value.as_str()) {
        css.push_str(&format!("font-family:{};", escape_html(family)));
    }
    if let Some(size) = style.get("fontSize").and_then(|value| value.as_f64()) {
        css.push_str(&format!("font-size:{size}px;"));
    } else {
        let heading_size = style
            .get("headingSize")
            .and_then(|value| value.as_u64())
            .or_else(|| {
                block
                    .data
                    .get("level")
                    .and_then(|value| value.as_u64())
            });
        if let Some(level) = heading_size {
            let px = match level {
                1 => 28,
                3 => 18,
                _ => 22,
            };
            css.push_str(&format!("font-size:{px}px;font-weight:700;"));
        }
    }
    if let Some(align) = style.get("align").and_then(|value| value.as_str()) {
        css.push_str(&format!("text-align:{};", escape_html(align)));
    }
    if let Some(line_height) = style.get("lineHeight").and_then(|value| value.as_f64()) {
        css.push_str(&format!("line-height:{line_height};"));
    }
    if let Some(margin_top) = style.get("marginTop").and_then(|value| value.as_f64()) {
        css.push_str(&format!("margin-top:{margin_top}px;"));
    }
    if let Some(margin_bottom) = style.get("marginBottom").and_then(|value| value.as_f64()) {
        css.push_str(&format!("margin-bottom:{margin_bottom}px;"));
    }
    if let Some(margin_left) = style.get("marginLeft").and_then(|value| value.as_f64()) {
        css.push_str(&format!("margin-left:{margin_left}px;"));
    }
    if let Some(margin_right) = style.get("marginRight").and_then(|value| value.as_f64()) {
        css.push_str(&format!("margin-right:{margin_right}px;"));
    }
    if let Some(indent) = style.get("textIndent").and_then(|value| value.as_f64()) {
        css.push_str(&format!("text-indent:{indent}px;"));
    }
    let list_marker = if block.block_type == "heading" {
        None
    } else {
        style
            .get("listMarker")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    let marker_attr = if let Some(marker) = list_marker {
        if matches!(
            marker,
            "disc"
                | "circle"
                | "square"
                | "decimal"
                | "decimal-leading-zero"
                | "lower-alpha"
                | "upper-alpha"
                | "lower-roman"
                | "upper-roman"
                | "none"
        ) {
            css.push_str(&format!("--ks-list-type:{};", escape_html(marker)));
        } else {
            let escaped = marker.replace('\\', "\\\\").replace('"', "\\\"");
            css.push_str(&format!("--ks-list-type:\"{escaped} \";"));
        }
        format!(r#" data-list-marker="{}""#, escape_html(marker))
    } else {
        String::new()
    };
    let extra_attrs = block_export_attrs(block);
    let is_free = matches!(
        placement,
        "free" | "freeFront" | "freeBehind"
    );
    if is_free && block.block_type != "qr" {
        let x = style.get("x").and_then(|value| value.as_f64()).unwrap_or(6.0);
        let y = style.get("y").and_then(|value| value.as_f64()).unwrap_or(8.0);
        let width = style
            .get("width")
            .and_then(|value| value.as_f64())
            .unwrap_or(88.0)
            .clamp(1.0, 100.0);
        let x = x.clamp(0.0, 100.0 - width);
        let y = y.clamp(0.0, 100.0);
        let z = if placement == "freeBehind" { 1 } else { 4 };
        css.push_str(&format!(
            "position:absolute;left:{x}%;top:{y}%;width:{width}%;box-sizing:border-box;z-index:{z};"
        ));
        return format!(
            r#"<div class="textbox" data-block-kind="{}" style="{css}"{marker_attr}{extra_attrs}>{inner}</div>"#,
            escape_html(&block.block_type)
        );
    }
    let wrap_width = style
        .get("width")
        .and_then(|value| value.as_f64())
        .unwrap_or(46.0)
        .clamp(15.0, 70.0);
    if placement == "wrapLeft" {
        css.push_str(&format!(
            "float:left;clear:left;width:{wrap_width}%;max-width:{wrap_width}%;margin:0 16px 12px 0;"
        ));
    } else if placement == "wrapRight" {
        css.push_str(&format!(
            "float:right;clear:right;width:{wrap_width}%;max-width:{wrap_width}%;margin:0 0 12px 16px;"
        ));
    }
    if block.block_type == "qr" {
        css.push_str("float:right;clear:right;width:180px;max-width:42%;margin:0 0 16px 16px;");
    }
    format!(
        r#"<div data-block-kind="{}" style="{css}"{marker_attr}{extra_attrs}>{inner}</div>"#,
        escape_html(&block.block_type)
    )
}

fn block_export_attrs(block: &ContentBlock) -> String {
    let mut attrs = String::new();
    if let Some(text_style) = block.style.get("textStyle").and_then(|value| value.as_str()) {
        attrs.push_str(&format!(r#" data-text-style="{}""#, escape_html(text_style)));
    }
    let has_font_size = block.style.get("fontSize").and_then(|value| value.as_f64()).is_some();
    if has_font_size {
        attrs.push_str(r#" data-block-font="""#);
    } else if let Some(level) = heading_level(block) {
        attrs.push_str(&format!(r#" data-heading-size="{level}""#));
    }
    if block.style.get("marginTop").is_some() || block.style.get("marginBottom").is_some() {
        attrs.push_str(r#" data-spaced="""#);
    }
    attrs
}

#[derive(Default)]
struct CaptionCounts {
    image: usize,
    video: usize,
    qr: usize,
}

fn render_video_html(
    root: &Path,
    block: &ContentBlock,
    out_dir: Option<&Path>,
    image_counter: &mut usize,
    images: &mut Vec<(String, Vec<u8>, String)>,
    index: usize,
) -> Result<String, AppError> {
    let title = block
        .data
        .get("title")
        .and_then(|value| value.as_str())
        .unwrap_or("Video");
    let url = block
        .data
        .get("url")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    let generate_qr = block
        .data
        .get("generateQr")
        .and_then(|value| value.as_bool())
        .unwrap_or(true);
    let width = block
        .data
        .get("width")
        .and_then(|value| value.as_f64())
        .unwrap_or(100.0)
        .clamp(8.0, 100.0);
    let align = block
        .data
        .get("align")
        .and_then(|value| value.as_str())
        .unwrap_or("center");
    let margin = match align {
        "left" => "0 auto 12px 0",
        "right" => "0 0 12px auto",
        _ => "0 auto 12px",
    };

    let mut poster_html = String::new();
    if let Some(rel) = block
        .data
        .get("thumbnailPath")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
    {
        if let Some((bytes, ext, original_name)) = read_image(root, rel)? {
            *image_counter += 1;
            let filename = format!("img-{image_counter}.{ext}", image_counter = *image_counter);
            let media = match ext.as_str() {
                "png" => "image/png",
                "webp" => "image/webp",
                "svg" => "image/svg+xml",
                _ => "image/jpeg",
            };
            let src_name = if let Some(dir) = out_dir {
                fs::create_dir_all(dir.join("images"))?;
                let dest_name = if original_name.is_empty() {
                    filename.clone()
                } else {
                    original_name
                };
                fs::write(dir.join("images").join(&dest_name), &bytes)?;
                dest_name
            } else {
                images.push((filename.clone(), bytes, media.to_string()));
                filename
            };
            poster_html = format!(
                r#"<img class="video-poster" src="images/{}" alt="{}" />"#,
                escape_html(&src_name),
                escape_html(title)
            );
        }
    }
    if poster_html.is_empty() {
        poster_html = format!(
            r#"<div class="video-poster-fallback">{}</div>"#,
            escape_html(title)
        );
    }

    let mut qr_html = String::new();
    if generate_qr && !url.is_empty() {
        let figure = qr_figure(url, None, out_dir, image_counter, images)?;
        if !figure.is_empty() {
            qr_html = format!(r#"<div class="video-qr">{figure}</div>"#);
        }
    }

    let mut html = format!(
        r#"<div class="video-block video-print" style="width:{width}%;max-width:100%;margin:{margin};">"#
    );
    html.push_str(r#"<div class="video-print-row">"#);
    html.push_str(&format!(r#"<div class="video-poster-wrap">{poster_html}</div>"#));
    if !qr_html.is_empty() {
        html.push_str(&qr_html);
    }
    html.push_str("</div>");
    html.push_str(&format!(
        r#"<p class="video-title"><strong>{}</strong></p>"#,
        escape_html(title)
    ));
    if !url.is_empty() {
        html.push_str(&format!(
            r#"<p class="video-link"><a href="{}">Videoyu aç</a></p>"#,
            escape_html(url)
        ));
    }
    html.push_str(&caption_html(&block.data, "video", index));
    html.push_str("</div>");
    Ok(html)
}

fn render_qr_html(
    block: &ContentBlock,
    out_dir: Option<&Path>,
    image_counter: &mut usize,
    images: &mut Vec<(String, Vec<u8>, String)>,
    index: usize,
) -> Result<String, AppError> {
    let target = block
        .data
        .get("target")
        .and_then(|item| item.as_str())
        .unwrap_or("");
    let payload = if target == "chapter" {
        block
            .data
            .get("chapterId")
            .and_then(|item| item.as_str())
            .filter(|id| !id.is_empty())
            .map(|id| format!("#chapter-{id}"))
            .unwrap_or_default()
    } else {
        block
            .data
            .get("value")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let caption = media_caption_text(&block.data, "qr", index);
    if payload.is_empty() {
        return Ok(String::new());
    }
    if (target == "video" || target == "url") && !is_http_url(&payload) && !payload.starts_with('#') {
        return Ok(format!("<p>{}</p>", escape_html(&payload)));
    }
    qr_figure(&payload, caption.as_deref(), out_dir, image_counter, images)
}

fn qr_figure(
    payload: &str,
    caption: Option<&str>,
    out_dir: Option<&Path>,
    image_counter: &mut usize,
    images: &mut Vec<(String, Vec<u8>, String)>,
) -> Result<String, AppError> {
    let Some(svg) = make_qr_svg(payload) else {
        return Ok(format!("<p>QR: {}</p>", escape_html(payload)));
    };
    let bytes = svg;
    *image_counter += 1;
    let filename = format!("qr-{}.svg", *image_counter);
    if let Some(dir) = out_dir {
        fs::create_dir_all(dir.join("images"))?;
        fs::write(dir.join("images").join(&filename), &bytes)?;
    } else {
        images.push((filename, bytes.clone(), "image/svg+xml".into()));
    }
    let cap = caption
        .map(|value| format!(r#"<figcaption class="media-cap">{}</figcaption>"#, escape_html(value)))
        .unwrap_or_default();
    let svg = String::from_utf8_lossy(&bytes);
    Ok(format!(
        r#"<figure class="qr" data-qr="{}"><div class="qr-svg">{svg}</div>{cap}</figure>"#,
        escape_html(payload),
    ))
}

fn make_qr_svg(value: &str) -> Option<Vec<u8>> {
    let code = qrcode::QrCode::new(value.as_bytes()).ok()?;
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(180, 180)
        .build();
    Some(svg.into_bytes())
}

fn is_http_url(value: &str) -> bool {
    let lower = value.trim().to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && !lower.starts_with("javascript:")
        && !lower.starts_with("data:")
        && !lower.starts_with("file:")
}

fn image_figure_open(block: &ContentBlock) -> String {
    let data = &block.data;
    // Serbest ve metni saran görselde genişliği dış kutu belirler; figür kutuyu doldurur.
    let boxed = matches!(
        block.style.get("placement").and_then(|value| value.as_str()),
        Some("free" | "freeFront" | "freeBehind" | "wrapLeft" | "wrapRight")
    );
    let width = if boxed {
        100.0
    } else {
        data.get("width")
            .and_then(|value| value.as_f64())
            .unwrap_or(100.0)
            .clamp(8.0, 100.0)
    };
    let align = data.get("align").and_then(|value| value.as_str()).unwrap_or("center");
    let margin = match align {
        "left" => "margin-left:0;margin-right:auto;",
        "right" => "margin-left:auto;margin-right:0;",
        _ => "margin-left:auto;margin-right:auto;",
    };
    format!(r#"<figure style="width:{width}%;{margin}">"#)
}

fn caption_html(data: &serde_json::Value, kind: &str, index: usize) -> String {
    media_caption_text(data, kind, index)
        .map(|value| format!(r#"<figcaption class="media-cap">{}</figcaption>"#, escape_html(&value)))
        .unwrap_or_default()
}

fn media_caption_text(data: &serde_json::Value, kind: &str, index: usize) -> Option<String> {
    let visible = data
        .get("captionVisible")
        .and_then(|value| value.as_bool())
        .unwrap_or(true);
    if !visible {
        return None;
    }
    let custom = data
        .get("captionCustom")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let note = data
        .get("caption")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    if custom {
        return if note.is_empty() { None } else { Some(note.to_string()) };
    }
    let label = match kind {
        "image" => "Resim",
        "video" => "Video",
        _ => "QR",
    };
    let extra = if !note.is_empty() {
        note.to_string()
    } else if kind == "qr" {
        match data.get("target").and_then(|value| value.as_str()).unwrap_or("") {
            "video" => "Videoyu izlemek için tarayın".to_string(),
            "chapter" => "Bu bölüme gitmek için tarayın".to_string(),
            "text" => "QR kod".to_string(),
            _ => "Bağlantı için tarayın".to_string(),
        }
    } else {
        String::new()
    };
    if extra.is_empty() {
        Some(format!("{label} {index}."))
    } else {
        Some(format!("{label} {index}: {extra}"))
    }
}

fn read_image(root: &Path, relative: &str) -> Result<Option<(Vec<u8>, String, String)>, AppError> {
    let source = filesystem::safe_child_path(root, relative)?;
    if !source.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(&source)?;
    let ext = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("jpg")
        .to_ascii_lowercase();
    let name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("image.jpg")
        .to_string();
    Ok(Some((bytes, ext, name)))
}

fn render_table(data: &serde_json::Value) -> String {
    let rows = data
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut html = String::from("<table>");
    if let Some(caption) = data.get("caption").and_then(|v| v.as_str()).filter(|v| !v.is_empty()) {
        html.push_str(&format!("<caption>{}</caption>", escape_html(caption)));
    }
    for (index, row) in rows.iter().enumerate() {
        html.push_str("<tr>");
        let cells = row.as_array().cloned().unwrap_or_default();
        for cell in cells {
            let text = cell.as_str().unwrap_or("");
            if index == 0 {
                html.push_str(&format!("<th>{}</th>", escape_html(text)));
            } else {
                html.push_str(&format!("<td>{}</td>", escape_html(text)));
            }
        }
        html.push_str("</tr>");
    }
    html.push_str("</table>");
    html
}

fn render_tiptap(node: &serde_json::Value) -> String {
    let Some(obj) = node.as_object() else {
        return String::new();
    };
    let kind = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "text" {
        let mut text = escape_html(obj.get("text").and_then(|v| v.as_str()).unwrap_or(""));
        if let Some(marks) = obj.get("marks").and_then(|v| v.as_array()) {
            for mark in marks {
                match mark.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                    "bold" => text = format!("<strong>{text}</strong>"),
                    "italic" => text = format!("<em>{text}</em>"),
                    "underline" => text = format!("<u>{text}</u>"),
                    "textStyle" => {
                        let mut styled = text.clone();
                        if let Some(attrs) = mark.get("attrs") {
                            if let Some(color) = attrs.get("color").and_then(|v| v.as_str()) {
                                styled = format!(r#"<span style="color:{}">{styled}</span>"#, escape_html(color));
                            }
                            if let Some(size) = attrs.get("fontSize").and_then(|v| v.as_str()) {
                                styled = format!(r#"<span style="font-size:{}">{styled}</span>"#, escape_html(size));
                            }
                            if let Some(family) = attrs.get("fontFamily").and_then(|v| v.as_str()) {
                                styled = format!(r#"<span style="font-family:{}">{styled}</span>"#, escape_html(family));
                            }
                        }
                        text = styled;
                    }
                    "link" => {
                        let href = mark
                            .get("attrs")
                            .and_then(|v| v.get("href"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("#");
                        text = format!(r#"<a href="{}">{text}</a>"#, escape_html(href));
                    }
                    _ => {}
                }
            }
        }
        return text;
    }
    let children = obj
        .get("content")
        .and_then(|v| v.as_array())
        .map(|items| items.iter().map(render_tiptap).collect::<String>())
        .unwrap_or_default();
    match kind {
        "doc" => children,
        "paragraph" => format!("<p>{children}</p>"),
        "heading" => {
            let level = obj
                .get("attrs")
                .and_then(|v| v.get("level"))
                .and_then(|v| v.as_u64())
                .unwrap_or(2)
                .clamp(1, 3);
            format!("<h{level}>{children}</h{level}>")
        }
        "blockquote" => format!("<blockquote>{children}</blockquote>"),
        "bulletList" => format!("<ul>{children}</ul>"),
        "orderedList" => format!("<ol>{children}</ol>"),
        "listItem" => format!("<li>{children}</li>"),
        "codeBlock" => format!("<pre><code>{children}</code></pre>"),
        "hardBreak" => "<br/>".to_string(),
        "horizontalRule" => "<hr/>".to_string(),
        _ => children,
    }
}

fn ascii_slug(name: &str) -> String {
    let cleaned = filesystem::sanitize_filename(name);
    let mapped: String = cleaned
        .chars()
        .map(|ch| match ch {
            'ı' | 'I' | 'İ' | 'i' => 'i',
            'ş' | 'Ş' => 's',
            'ğ' | 'Ğ' => 'g',
            'ü' | 'Ü' => 'u',
            'ö' | 'Ö' => 'o',
            'ç' | 'Ç' => 'c',
            c if c.is_ascii_alphanumeric() => c.to_ascii_lowercase(),
            _ => '-',
        })
        .collect();
    let collapsed = mapped
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if collapsed.is_empty() {
        "kitap".to_string()
    } else {
        collapsed
    }
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn escape_xml(value: &str) -> String {
    escape_html(value).replace('\'', "&apos;")
}

const HTML_SHELL_CSS: &str = r#"
html,body{margin:0;padding:0;background:#dbe4ef;color:#152033}
body{font-family:Segoe UI,system-ui,sans-serif;padding:24px 12px 48px;line-height:1.5}
"#;

const HTML_BLOCK_CSS: &str = r#"
.sheet::after{content:"";display:block;clear:both}
.title{font-size:36px;margin:0}
.subtitle,.author,.kicker{color:#5b6578}
.toc{background:#f8fafc;padding:16px 24px;border-radius:12px}
img{max-width:100%;height:auto}
[data-block-kind="qr"]{float:right;clear:right;width:180px;max-width:42%;margin:0 0 16px 16px}
figure.qr{display:flex;flex-direction:column;align-items:center;margin:0;text-align:center;break-inside:avoid}
.qr-svg{width:160px;height:160px;background:#fff}
.qr-svg svg{width:160px;height:160px;display:block}
figure.qr figcaption,.media-cap{font-size:11px;color:#6b6478;margin-top:6px;text-align:center;line-height:1.35}
.video-block{margin:16px 0;clear:both}
.video-tile{overflow:hidden}
.video-print-row{display:flex;gap:16px;align-items:flex-start}
.video-poster-wrap{flex:1;min-width:0}
.video-poster{width:100%;height:auto;max-height:280px;object-fit:cover;border-radius:8px}
.video-poster-fallback{display:flex;align-items:center;justify-content:center;min-height:140px;background:#0f172a;color:#e2e8f0;border-radius:8px;padding:12px;text-align:center}
.video-qr{flex:0 0 140px}
.video-qr .qr-svg,.video-qr .qr-svg svg{width:120px;height:120px}
.video-title{margin:8px 0 0;font-size:14px}
.video-link{margin:4px 0 0;font-size:12px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #dbe4ef;padding:8px;text-align:left}
ul{list-style:disc;padding-left:1.4em}
ol{list-style:decimal;padding-left:1.4em}
[data-list-marker] ul,[data-list-marker] ol{list-style-type:var(--ks-list-type)}
h1,h2,h3,[data-block-kind="heading"] ul,[data-block-kind="heading"] ol,[data-block-kind="heading"] li{list-style:none;padding-left:0}
.info{background:#fffbeb;border:1px solid #fde68a;padding:12px 16px;border-radius:12px}
.warn{background:#fff7ed;border:1px solid #fdba74;padding:12px 16px;border-radius:12px}
.page-break{display:none}
pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto}
.textbox{z-index:2}
@media print{
  body{background:#fff;padding:0}
  .sheet{box-shadow:none;margin:0;page-break-after:always}
  .sheet:last-child{page-break-after:auto}
}
"#;

const PDF_BLOCK_CSS: &str = r#"
.sheet::after{content:"";display:block;clear:both}
[data-block-kind="qr"]{float:right;clear:right;width:160px;margin:0 0 12px 12px}
.sheet img,.sheet p,.sheet h1,.sheet h2,.sheet h3,.sheet ul,.sheet ol,.sheet table{max-width:100%}
.sheet,.book-page{font-family:"Segoe UI","Inter",system-ui,sans-serif;color:#152033;line-height:1.15;word-break:break-word}
.sheet p{margin:0 0 0.7em;line-height:inherit;font-size:15px}
.sheet h1,.sheet h2,.sheet h3{font-weight:700;line-height:1.25;margin:0 0 0.45em;font-size:inherit;color:#000}
.sheet [data-block-kind]{padding:4px 0}
.sheet [data-spaced]{padding:0}
.sheet [data-heading-size="1"]{font-size:28px;font-weight:700;line-height:1.25}
.sheet [data-heading-size="2"]{font-size:22px;font-weight:700;line-height:1.25}
.sheet [data-heading-size="3"]{font-size:18px;font-weight:700;line-height:1.25}
.title{font-size:36px;margin:0}
.subtitle,.author,.kicker{color:#5b6578}
.toc-list{list-style:none;padding:0;margin:12px 0}
.toc-item{margin:0 0 8px}
.toc-item a{display:flex;align-items:baseline;gap:8px;color:inherit;text-decoration:none}
.toc-title{flex:0 1 auto}
.toc-dots{flex:1 1 auto;border-bottom:1px dotted #94a3b8;min-width:24px;transform:translateY(-4px)}
.toc-page{flex:0 0 auto;font-variant-numeric:tabular-nums}
img{max-width:100%;height:auto;object-fit:contain}
figure.qr{display:flex;flex-direction:column;align-items:center;margin:16px 0;text-align:center;break-inside:avoid}
.qr-svg,figure.qr svg{width:160px;height:160px;background:#fff}
figure.qr figcaption,.media-cap{font-size:11px;color:#6b6478;margin-top:6px;text-align:center}
.video-print-row{display:flex;gap:12px;align-items:flex-start;break-inside:avoid}
.video-poster-wrap{flex:1;min-width:0}
.video-poster{width:100%;height:auto;max-height:240px;object-fit:cover}
.video-poster-fallback{display:flex;align-items:center;justify-content:center;min-height:120px;background:#111;color:#fff;padding:10px;text-align:center}
.video-qr{flex:0 0 120px}
.video-qr .qr-svg,.video-qr .qr-svg svg{width:110px;height:110px}
.video-title{margin:6px 0 0;font-size:13px}
.video-link{margin:2px 0 0;font-size:11px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #dbe4ef;padding:8px;text-align:left}
ul{list-style:disc;padding-left:1.4em}
ol{list-style:decimal;padding-left:1.4em}
[data-list-marker] ul,[data-list-marker] ol{list-style-type:var(--ks-list-type)}
h1,h2,h3,[data-block-kind="heading"] ul,[data-block-kind="heading"] ol,[data-block-kind="heading"] li{list-style:none;padding-left:0}
.info{background:#fffbeb;border:1px solid #fde68a;padding:12px 16px;border-radius:12px}
.warn{background:#fff7ed;border:1px solid #fdba74;padding:12px 16px;border-radius:12px}
pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;max-height:280px}
"#;

const MOBILE_CSS: &str = r#"
html{font-size:18px}
body{max-width:720px;margin:0 auto;padding:20px 16px 80px;line-height:1.7}
.title{font-size:28px}
h1{font-size:1.45rem}
a,button{min-height:44px}
img{width:100%;height:auto}
figure.qr img{width:180px;height:180px;max-width:180px}
table{font-size:0.95rem;display:block;overflow-x:auto}
.toc{position:sticky;top:0}
"#;

fn epub_css(book: &Book) -> String {
    let extras = crate::book_extras::parse_book_extras(book);
    let styles = extras.text_styles_css.replace(".sheet", "body");
    format!(
        "body{{margin:0;padding:1em 1.1em 1.4em;font-family:{};line-height:{};color:{};background:{}}}p{{margin:0 0 0.7em;font-size:15px}}h1,h2,h3{{font-weight:700;line-height:1.25;margin:0 0 0.45em;color:#000}}img{{max-width:100%;height:auto}}figure.qr{{text-align:center;margin:16px 0}}figure.qr img{{width:160px;height:160px}}.media-cap{{font-size:11px;color:#555;text-align:center;margin-top:6px}}.page-break{{break-before:page;page-break-before:always;height:0;margin:0;border:0}}.textbox{{position:relative!important;left:auto!important;top:auto!important;margin:0.6em 0}}ul{{list-style:disc;padding-left:1.4em}}ol{{list-style:decimal;padding-left:1.4em}}[data-list-marker] ul,[data-list-marker] ol{{list-style-type:var(--ks-list-type)}}[data-heading-size=\"1\"]{{font-size:28px;font-weight:700}}[data-heading-size=\"2\"]{{font-size:22px;font-weight:700}}[data-heading-size=\"3\"]{{font-size:18px;font-weight:700}}h1,h2,h3{{list-style:none}}[data-block-kind=\"heading\"] ul,[data-block-kind=\"heading\"] ol,[data-block-kind=\"heading\"] li{{list-style:none;padding-left:0}}table{{border-collapse:collapse;width:100%}}th,td{{border:1px solid #999;padding:6px}}{styles}",
        escape_html(&book.font_family),
        book.line_height,
        escape_html(&book.ink_color),
        escape_html(&book.page_color),
    )
}
