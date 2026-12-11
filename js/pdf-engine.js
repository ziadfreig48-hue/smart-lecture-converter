/**
 * pdf-engine.js
 * High-performance PDF parser for single lectures and 100+ page books using pdf.js:
 * - Accurate line-preserving text extraction
 * - Digital annotation & strikeout detection (StrikeOut, Redact, crossing Line/Ink)
 * - Page image rendering for Gemini Vision visual cross-out detection
 * - Smart Book Scanner (native outline + TOC pages + per-page heading extraction)
 */

const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

export function ensurePdfJs() {
  if (!window.pdfjsLib) {
    throw new Error('مكتبة PDF.js لم يتم تحميلها بعد. تأكد من اتصالك بالإنترنت وأعد المحاولة.');
  }
  if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  }
  return window.pdfjsLib;
}

export async function loadPdfDocument(file) {
  const pdfjsLib = ensurePdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  const pdf = await loadingTask.promise;
  return pdf;
}

/**
 * Extracts structured text (and optionally a JPEG canvas image) for a single page.
 */
export async function extractPageData(pdf, pageNum, { cancelMode = 'none', renderImage = false } = {}) {
  const page = await pdf.getPage(pageNum);
  const textContent = await page.getTextContent();

  let strikeRects = [];
  let removedDigitalCount = 0;

  if (cancelMode === 'digital') {
    try {
      const annotations = await page.getAnnotations();
      strikeRects = collectStrikeoutRects(annotations);
    } catch {
      strikeRects = [];
    }
  }

  // Filter out text items overlapped by digital strikeout/redact/cross annotations
  const keptItems = [];
  for (const item of textContent.items) {
    if (!item.str) continue;
    if (strikeRects.length > 0 && isItemStruckOut(item, strikeRects)) {
      removedDigitalCount++;
      continue;
    }
    keptItems.push(item);
  }

  // Reconstruct readable lines by grouping items with close Y coordinates
  let text = reconstructLines(keptItems);

  // In digital mode, also filter explicit text strikeout / canceled markers
  if (cancelMode === 'digital') {
    const beforeLen = text.length;
    text = text
      .replace(/~~[^~\n]+~~/g, '')
      .split('\n')
      .filter((line) => !/^\s*(?:\[?ملغي\]?|\[?canceled\]?|\[?cancelled\]?|\[x\]|❌)\s*$/i.test(line))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (text.length < beforeLen) removedDigitalCount++;
  }

  let imageBase64 = null;
  if (renderImage || cancelMode === 'vision') {
    imageBase64 = await renderPageToJpeg(page);
  }

  page.cleanup();
  return {
    pageNum,
    text,
    imageBase64,
    removedDigitalCount
  };
}

/**
 * Scans a large PDF book (even 100+ pages) to detect lectures/chapters.
 */
export async function scanBookStructure(pdf, aiEngine, onProgress = () => {}, signal) {
  const totalPages = pdf.numPages;

  // 1. Native PDF outline / bookmarks
  onProgress({ pct: 10, text: 'فحص فهرس الـ PDF الداخلي (Bookmarks)...' });
  const nativeOutline = await extractNativeOutline(pdf);

  // 2. First ~14 pages (Table of Contents candidates)
  const tocLimit = Math.min(totalPages, 14);
  const tocParts = [];
  for (let p = 1; p <= tocLimit; p++) {
    if (signal?.aborted) throw new Error('تم إيقاف الفحص.');
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const txt = reconstructLines(tc.items);
    page.cleanup();
    if (/contents|table of contents|index|الفهرس|المحتويات|قائمة المحاضرات|lecture|chapter|unit/i.test(txt) || p <= 6) {
      tocParts.push(`[PDF Page ${p}]\n${txt.slice(0, 1400)}`);
    }
    onProgress({ pct: 10 + Math.round((p / tocLimit) * 25), text: `قراءة صفحات الفهرس (${p}/${tocLimit})...` });
  }

  // 3. Scan top lines (headings) of every page across the book
  const headingsLines = [];
  for (let p = 1; p <= totalPages; p++) {
    if (signal?.aborted) throw new Error('تم إيقاف الفحص.');
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const lines = reconstructLines(tc.items).split('\n').map((l) => l.trim()).filter(Boolean);
    page.cleanup();
    const topSnippet = lines.slice(0, 4).join(' | ').slice(0, 180);
    if (topSnippet) {
      headingsLines.push(`[PDF Page ${p}] ${topSnippet}`);
    }
    if (p % 5 === 0 || p === totalPages) {
      onProgress({
        pct: 35 + Math.round((p / totalPages) * 45),
        text: `فحص عناوين الصفحات (${p} / ${totalPages})...`
      });
    }
  }

  const outlineText = nativeOutline
    .map((item) => `${'  '.repeat(item.level)}- ${item.title} (PDF Page ${item.page})`)
    .join('\n');

  // 4. Use AI if keys exist to synthesize accurate lecture list
  if (aiEngine && aiEngine.hasAnyKeys()) {
    onProgress({ pct: 85, text: 'تحليل هيكل الكتاب بالذكاء الاصطناعي لتحديد المحاضرات والصفحات...' });
    try {
      const lectures = await aiEngine.detectBookChapters({
        totalPages,
        outlineText: outlineText.slice(0, 6000),
        tocText: tocParts.join('\n\n').slice(0, 9000),
        headingsSummary: headingsLines.join('\n').slice(0, 14000),
        signal
      });
      if (lectures.length > 0) {
        onProgress({ pct: 100, text: `تم اكتشاف ${lectures.length} محاضرة/فصل بنجاح!` });
        return lectures;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through to local heuristic
    }
  }

  // 5. Smart local heuristic fallback (uses native outline or heading regex)
  onProgress({ pct: 95, text: 'استخراج قائمة المحاضرات محلياً...' });
  const heuristicLectures = buildHeuristicLectures(nativeOutline, headingsLines, totalPages);
  onProgress({ pct: 100, text: `تم اكتشاف ${heuristicLectures.length} محاضرة/قسم.` });
  return heuristicLectures;
}

/* ==================== Internal Helpers ==================== */

async function extractNativeOutline(pdf) {
  try {
    const outline = await pdf.getOutline();
    if (!outline || !outline.length) return [];
    const results = [];

    const walk = async (items, level) => {
      for (const item of items) {
        let pageNum = null;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') {
            dest = await pdf.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const idx = await pdf.getPageIndex(dest[0]);
            pageNum = idx + 1;
          }
        } catch {
          pageNum = null;
        }
        if (pageNum && item.title) {
          results.push({ title: item.title.trim(), page: pageNum, level });
        }
        if (item.items && item.items.length && level < 1) {
          await walk(item.items, level + 1);
        }
      }
    };

    await walk(outline, 0);
    return results;
  } catch {
    return [];
  }
}

function buildHeuristicLectures(nativeOutline, headingsLines, totalPages) {
  // Prefer top-level native bookmarks if available
  const topBookmarks = nativeOutline.filter((x) => x.level === 0);
  if (topBookmarks.length >= 2) {
    const sorted = [...topBookmarks].sort((a, b) => a.page - b.page);
    return sorted.map((item, idx) => ({
      title: item.title,
      startPage: item.page,
      endPage: idx < sorted.length - 1 ? Math.max(item.page, sorted[idx + 1].page - 1) : totalPages
    }));
  }

  // Regex scan over page top headings
  const markers = [];
  const headingRx = /\[PDF Page (\d+)\]\s*(.+)/;
  const chapterRx = /\b(lecture|chapter|unit|module|section|topic|lesson|part)\s*(\d+|[IVXLCDM]+)\b|(?:المحاضرة|الفصل|الوحدة|الباب|الدرس)\s*(?:الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|[\d٠-٩]+)/i;

  for (const line of headingsLines) {
    const m = line.match(headingRx);
    if (!m) continue;
    const pageNum = parseInt(m[1], 10);
    const snippet = m[2];
    if (chapterRx.test(snippet)) {
      const cleanTitle = snippet.split('|')[0].trim().slice(0, 90);
      // Avoid duplicates on adjacent pages with same header
      if (markers.length === 0 || markers[markers.length - 1].title.toLowerCase() !== cleanTitle.toLowerCase()) {
        markers.push({ title: cleanTitle, page: pageNum });
      }
    }
  }

  if (markers.length >= 2) {
    return markers.map((item, idx) => ({
      title: item.title,
      startPage: item.page,
      endPage: idx < markers.length - 1 ? Math.max(item.page, markers[idx + 1].page - 1) : totalPages
    }));
  }

  // Fallback: chunk into clean 15-page sections so user can easily rename/adjust
  const chunkSize = totalPages > 60 ? 20 : 15;
  const chunks = [];
  for (let start = 1; start <= totalPages; start += chunkSize) {
    const end = Math.min(totalPages, start + chunkSize - 1);
    chunks.push({
      title: `الجزء ${chunks.length + 1} (صفحات ${start} - ${end})`,
      startPage: start,
      endPage: end
    });
  }
  return chunks;
}

function collectStrikeoutRects(annotations) {
  const rects = [];
  for (const ann of annotations || []) {
    const sub = String(ann.subtype || '');
    const isStrike =
      sub === 'StrikeOut' ||
      sub === 'Redact' ||
      sub === 'Line' ||
      sub === 'Ink' ||
      (sub === 'Square' && ann.color && ann.color[0] > 180 && ann.color[1] < 90);

    if (!isStrike) continue;

    if (Array.isArray(ann.quadPoints) && ann.quadPoints.length >= 8) {
      for (let i = 0; i < ann.quadPoints.length; i += 8) {
        const xs = [ann.quadPoints[i], ann.quadPoints[i + 2], ann.quadPoints[i + 4], ann.quadPoints[i + 6]];
        const ys = [ann.quadPoints[i + 1], ann.quadPoints[i + 3], ann.quadPoints[i + 5], ann.quadPoints[i + 7]];
        rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
    } else if (Array.isArray(ann.rect) && ann.rect.length === 4) {
      const [x1, y1, x2, y2] = ann.rect;
      rects.push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
    }
  }
  return rects;
}

function isItemStruckOut(item, strikeRects) {
  if (!item.transform) return false;
  const x = item.transform[4];
  const y = item.transform[5];
  const w = Math.max(item.width || 4, 2);
  const h = Math.max(Math.abs(item.height || item.transform[3] || 10), 6);
  const cx = x + w / 2;
  const cy = y + h / 2;

  for (const [rx1, ry1, rx2, ry2] of strikeRects) {
    // Expand slightly by 2pt tolerance
    if (cx >= rx1 - 2 && cx <= rx2 + 2 && cy >= ry1 - 2 && cy <= ry2 + 2) {
      return true;
    }
  }
  return false;
}

function reconstructLines(items) {
  if (!items || !items.length) return '';
  const lines = [];
  let currentLine = [];
  let lastY = null;

  for (const item of items) {
    const str = item.str;
    if (str === undefined) continue;
    const y = item.transform ? item.transform[5] : 0;
    const h = Math.abs(item.height || (item.transform ? item.transform[3] : 10)) || 10;

    if (lastY !== null && Math.abs(y - lastY) > Math.max(4, h * 0.55)) {
      lines.push(currentLine.join(' ').replace(/\s{2,}/g, ' ').trim());
      currentLine = [];
    }
    if (str.trim() !== '') {
      currentLine.push(str);
    }
    lastY = y;
    if (item.hasEOL) {
      lines.push(currentLine.join(' ').replace(/\s{2,}/g, ' ').trim());
      currentLine = [];
      lastY = null;
    }
  }

  if (currentLine.length) {
    lines.push(currentLine.join(' ').replace(/\s{2,}/g, ' ').trim());
  }

  return lines.filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');
}

async function renderPageToJpeg(page) {
  const baseViewport = page.getViewport({ scale: 1.0 });
  const maxDim = 1350;
  const targetScale = Math.min(1.5, maxDim / Math.max(baseViewport.width, baseViewport.height));
  const viewport = page.getViewport({ scale: Math.max(1.0, targetScale) });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

  // Release canvas memory promptly (important for 100+ page books)
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}
