/**
 * html-generator.js
 * Generates a self-contained, interactive, A4-printable Arabic RTL HTML study file
 * with English + Fusha + Egyptian Ammiya kept together inside every card (break-inside: avoid),
 * postProcessLists formatting, and a full interactive toolbar (font size, 1/2/3 columns,
 * toggle Fusha/Ammiya, live search, edit & save, A4 print, and direct PDF download).
 */

import { escapeHtml, postProcessLists } from './postprocess.js';

export function buildStudyHtml({
  documentTitle,
  sections, // Array of { title, pageRange, cards: [{ title, english, fusha, ammiya, pageRange }] }
  cancelModeLabel = ''
}) {
  const safeDocTitle = escapeHtml(documentTitle || 'ملخص محاضرة');
  const totalCards = sections.reduce((sum, s) => sum + (s.cards?.length || 0), 0);
  const generatedDate = new Date().toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const tocHtml =
    sections.length > 1
      ? `
    <nav class="doc-toc">
      <div class="doc-toc-title">فهرس المحاضرات (${sections.length})</div>
      <div class="doc-toc-grid">
        ${sections
          .map(
            (sec, idx) => `
          <a class="doc-toc-item" href="#sec-${idx + 1}">
            <span class="doc-toc-num">${idx + 1}</span>
            <span class="doc-toc-name">${escapeHtml(sec.title)}</span>
            ${sec.pageRange ? `<span class="doc-toc-pages">ص ${escapeHtml(sec.pageRange)}</span>` : ''}
          </a>`
          )
          .join('')}
      </div>
    </nav>`
      : '';

  const sectionsHtml = sections
    .map((sec, sIdx) => {
      const cardsHtml = (sec.cards || [])
        .map((card, cIdx) => {
          const cardTitle = card.title ? escapeHtml(card.title) : `نقطة ${cIdx + 1}`;
          const enHtml = postProcessLists(card.english || '');
          const fuHtml = postProcessLists(card.fusha || '');
          const amHtml = postProcessLists(card.ammiya || '');
          return `
        <article class="study-card" data-card-index="${sIdx}-${cIdx}">
          <header class="card-head">
            <span class="card-num">${cIdx + 1}</span>
            <h3 class="card-title editable-field">${cardTitle}</h3>
            ${card.pageRange ? `<span class="card-page">ص ${escapeHtml(card.pageRange)}</span>` : ''}
          </header>
          <div class="card-sec sec-en" dir="ltr">
            <div class="sec-badge badge-en">English</div>
            <div class="sec-content editable-field">${enHtml}</div>
          </div>
          <div class="card-sec sec-fusha" dir="rtl">
            <div class="sec-badge badge-fusha">الترجمة الفصحى</div>
            <div class="sec-content editable-field">${fuHtml}</div>
          </div>
          <div class="card-sec sec-ammiya" dir="rtl">
            <div class="sec-badge badge-ammiya">الشرح بالعامية المصرية</div>
            <div class="sec-content editable-field">${amHtml}</div>
          </div>
        </article>`;
        })
        .join('\n');

      return `
      <section class="lecture-section ${sIdx > 0 ? 'page-break-before' : ''}" id="sec-${sIdx + 1}">
        ${
          sections.length > 1
            ? `<div class="section-banner">
                <h2>${escapeHtml(sec.title)}</h2>
                ${sec.pageRange ? `<span class="section-pages">الصفحات: ${escapeHtml(sec.pageRange)}</span>` : ''}
              </div>`
            : ''
        }
        <div class="cards-flow">
          ${cardsHtml}
        </div>
      </section>`;
    })
    .join('\n');

  const safeFilenameBase = (documentTitle || 'lecture')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeDocTitle}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --base-font: 13.5px;
      --cols: 1;
      --bg: #f1f5f9;
      --paper: #ffffff;
      --ink: #0f172a;
      --muted: #475569;
      --border: #cbd5e1;
      --en-bg: #f8fafc;
      --en-accent: #4338ca;
      --fu-bg: #f0fdf4;
      --fu-accent: #0f766e;
      --am-bg: #fffbeb;
      --am-accent: #b45309;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif;
      font-size: var(--base-font);
      line-height: 1.62;
    }

    /* ===== Floating Control Toolbar ===== */
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 1000;
      background: rgba(15, 23, 42, 0.96);
      backdrop-filter: blur(8px);
      color: #fff;
      padding: 10px 14px;
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.18);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    .tb-group {
      display: flex;
      align-items: center;
      gap: 5px;
      background: rgba(255, 255, 255, 0.08);
      padding: 4px 6px;
      border-radius: 9px;
    }

    .tb-btn {
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.1);
      color: #f8fafc;
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 700;
      padding: 5px 10px;
      border-radius: 7px;
      cursor: pointer;
      transition: all 0.15s ease;
      white-space: nowrap;
    }

    .tb-btn:hover { background: rgba(255, 255, 255, 0.22); }
    .tb-btn.active { background: #4f46e5; border-color: #818cf8; color: #fff; }
    .tb-btn.btn-print { background: #0d9488; border-color: #14b8a6; }
    .tb-btn.btn-print:hover { background: #0f766e; }
    .tb-btn.btn-pdf { background: #e11d48; border-color: #fb7185; }
    .tb-btn.btn-pdf:hover { background: #be123c; }
    .tb-btn.btn-save { background: #d97706; border-color: #fbbf24; display: none; }
    .tb-btn.btn-save.visible { display: inline-flex; }

    .tb-search {
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.22);
      color: #fff;
      font-family: inherit;
      font-size: 12.5px;
      padding: 5px 10px;
      border-radius: 7px;
      min-width: 155px;
      outline: none;
    }
    .tb-search::placeholder { color: #cbd5e1; }
    .tb-search:focus { border-color: #818cf8; background: rgba(255, 255, 255, 0.18); }

    .search-count {
      font-size: 11.5px;
      color: #fde68a;
      padding: 0 4px;
    }

    /* ===== Main Printable Document Container ===== */
    .doc-shell {
      max-width: 1080px;
      margin: 18px auto 40px;
      background: var(--paper);
      border-radius: 14px;
      box-shadow: 0 6px 26px rgba(15, 23, 42, 0.08);
      padding: 22px 24px;
    }

    .doc-header {
      border-bottom: 2.5px solid #312e81;
      padding-bottom: 12px;
      margin-bottom: 16px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: 10px;
    }

    .doc-header h1 {
      margin: 0;
      font-size: 1.55em;
      font-weight: 800;
      color: #1e1b4b;
    }

    .doc-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 0.85em;
      color: var(--muted);
    }

    .meta-pill {
      background: #eef2ff;
      color: #3730a3;
      padding: 2px 10px;
      border-radius: 999px;
      font-weight: 700;
    }

    /* ===== TOC ===== */
    .doc-toc {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 18px;
      break-inside: avoid;
    }
    .doc-toc-title {
      font-weight: 800;
      color: #1e1b4b;
      margin-bottom: 8px;
      font-size: 1.05em;
    }
    .doc-toc-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
      gap: 6px;
    }
    .doc-toc-item {
      display: flex;
      align-items: center;
      gap: 7px;
      text-decoration: none;
      color: #1e293b;
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 7px;
      padding: 5px 9px;
      font-size: 0.9em;
    }
    .doc-toc-num {
      background: #4338ca;
      color: #fff;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .doc-toc-name { flex: 1; font-weight: 700; }
    .doc-toc-pages { font-size: 0.82em; color: #64748b; }

    /* ===== Section Banner ===== */
    .section-banner {
      background: linear-gradient(135deg, #1e1b4b, #3730a3);
      color: #fff;
      padding: 10px 14px;
      border-radius: 9px;
      margin: 14px 0 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      break-after: avoid;
      page-break-after: avoid;
    }
    .section-banner h2 { margin: 0; font-size: 1.18em; font-weight: 800; }
    .section-pages {
      font-size: 0.84em;
      background: rgba(255, 255, 255, 0.16);
      padding: 2px 9px;
      border-radius: 999px;
    }

    /* ===== Cards Flow (1 / 2 / 3 Columns without white gaps) ===== */
    .cards-flow {
      column-count: var(--cols);
      column-gap: 12px;
    }

    /* ===== Study Card (NEVER split across A4 pages!) ===== */
    .study-card {
      display: inline-block;
      width: 100%;
      margin: 0 0 11px 0;
      border: 1.25px solid #cbd5e1;
      border-radius: 10px;
      background: #fff;
      overflow: hidden;
      break-inside: avoid;
      page-break-inside: avoid;
      -webkit-column-break-inside: avoid;
      vertical-align: top;
    }

    .study-card.hidden-by-search { display: none !important; }
    .study-card.search-match { border-color: #4f46e5; box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.18); }

    .card-head {
      background: #eef2ff;
      border-bottom: 1px solid #c7d2fe;
      padding: 6px 11px;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .card-num {
      background: #4338ca;
      color: #fff;
      min-width: 22px;
      height: 22px;
      padding: 0 5px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 0.8em;
      font-weight: 800;
      flex-shrink: 0;
    }

    .card-title {
      margin: 0;
      font-size: 1em;
      font-weight: 800;
      color: #1e1b4b;
      flex: 1;
    }

    .card-page {
      font-size: 0.78em;
      color: #4338ca;
      background: #fff;
      border: 1px solid #c7d2fe;
      padding: 1px 7px;
      border-radius: 999px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .card-sec {
      padding: 7px 11px;
      border-bottom: 1px dashed #e2e8f0;
    }
    .card-sec:last-child { border-bottom: none; }

    .sec-en {
      background: var(--en-bg);
      border-left: 3.5px solid var(--en-accent);
      font-family: 'Inter', 'Segoe UI', Arial, sans-serif;
      text-align: left;
    }
    .sec-fusha {
      background: var(--fu-bg);
      border-right: 3.5px solid var(--fu-accent);
    }
    .sec-ammiya {
      background: var(--am-bg);
      border-right: 3.5px solid var(--am-accent);
    }

    body.hide-fusha .sec-fusha { display: none !important; }
    body.hide-ammiya .sec-ammiya { display: none !important; }

    .sec-badge {
      display: inline-block;
      font-size: 0.74em;
      font-weight: 800;
      padding: 1px 7px;
      border-radius: 5px;
      margin-bottom: 4px;
    }
    .badge-en { background: #e0e7ff; color: #312e81; }
    .badge-fusha { background: #ccfbf1; color: #115e59; }
    .badge-ammiya { background: #fef3c7; color: #92400e; }

    .sec-content {
      font-size: 0.96em;
      line-height: 1.58;
    }

    /* ===== Clean Line-by-Line Lists (postProcessLists) ===== */
    .fmt-p {
      margin: 0 0 4px 0;
    }
    .fmt-p:last-child { margin-bottom: 0; }

    .fmt-list {
      margin: 3px 0 4px 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .fmt-list-item {
      display: flex;
      align-items: flex-start;
      gap: 6px;
    }
    .fmt-marker {
      font-weight: 800;
      flex-shrink: 0;
      min-width: 18px;
    }
    .sec-en .fmt-marker { color: #3730a3; }
    .sec-fusha .fmt-marker { color: #0f766e; }
    .sec-ammiya .fmt-marker { color: #b45309; }
    .fmt-list-body { flex: 1; }

    /* ===== Edit Mode ===== */
    body.edit-mode .editable-field {
      outline: 1.5px dashed #f59e0b;
      border-radius: 4px;
      padding: 2px 4px;
      background: rgba(254, 243, 199, 0.35);
    }

    /* ===== A4 Print Styles ===== */
    @page {
      size: A4 portrait;
      margin: 9mm 8mm;
    }

    @media print {
      body {
        background: #fff !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      .no-print { display: none !important; }
      .doc-shell {
        max-width: none;
        margin: 0;
        padding: 0;
        box-shadow: none;
        border-radius: 0;
      }
      .study-card {
        break-inside: avoid !important;
        page-break-inside: avoid !important;
        -webkit-column-break-inside: avoid !important;
        margin-bottom: 8px;
      }
      .page-break-before {
        break-before: page;
        page-break-before: always;
      }
    }

    @media (max-width: 680px) {
      .doc-shell { margin: 8px; padding: 14px 12px; }
      .tb-search { min-width: 120px; flex: 1; }
    }
  </style>
</head>
<body>
  <div class="toolbar no-print" id="studyToolbar">
    <div class="tb-group" title="حجم الخط">
      <button class="tb-btn" onclick="changeFont(1)">A+</button>
      <button class="tb-btn" onclick="resetFont()">100%</button>
      <button class="tb-btn" onclick="changeFont(-1)">A-</button>
    </div>

    <div class="tb-group" title="عدد الأعمدة">
      <button class="tb-btn active" data-col="1" onclick="setCols(1)">1 عمود</button>
      <button class="tb-btn" data-col="2" onclick="setCols(2)">2 عمود</button>
      <button class="tb-btn" data-col="3" onclick="setCols(3)">3 أعمدة</button>
    </div>

    <div class="tb-group">
      <button class="tb-btn active" id="btnToggleFusha" onclick="toggleLayer('fusha')">الفصحى ✓</button>
      <button class="tb-btn active" id="btnToggleAmmiya" onclick="toggleLayer('ammiya')">العامية ✓</button>
    </div>

    <div class="tb-group">
      <input type="search" class="tb-search" id="searchInput" placeholder="بحث داخل البطاقات..." oninput="filterCards(this.value)" />
      <span class="search-count" id="searchCount"></span>
    </div>

    <div class="tb-group">
      <button class="tb-btn" id="btnEditMode" onclick="toggleEditMode()">✏️ تعديل</button>
      <button class="tb-btn btn-save" id="btnSaveHtml" onclick="saveEditedHtml()">💾 حفظ النسخة المعدّلة</button>
    </div>

    <div class="tb-group">
      <button class="tb-btn btn-print" onclick="window.print()">🖨️ طباعة A4</button>
      <button class="tb-btn btn-pdf" id="btnDownloadPdf" onclick="downloadDirectPdf()">📄 تحميل PDF مباشر</button>
    </div>
  </div>

  <main class="doc-shell" id="printableRoot">
    <header class="doc-header">
      <div>
        <h1 class="editable-field">${safeDocTitle}</h1>
      </div>
      <div class="doc-meta">
        <span class="meta-pill">${totalCards} بطاقة دراسية</span>
        ${cancelModeLabel ? `<span class="meta-pill">${escapeHtml(cancelModeLabel)}</span>` : ''}
        <span class="meta-pill">${escapeHtml(generatedDate)}</span>
      </div>
    </header>

    ${tocHtml}
    ${sectionsHtml}
  </main>

  <script>
    let currentFont = 13.5;
    let isEditing = false;

    function changeFont(delta) {
      currentFont = Math.max(9.5, Math.min(20, currentFont + delta));
      document.documentElement.style.setProperty('--base-font', currentFont + 'px');
    }

    function resetFont() {
      currentFont = 13.5;
      document.documentElement.style.setProperty('--base-font', currentFont + 'px');
    }

    function setCols(n) {
      document.documentElement.style.setProperty('--cols', String(n));
      document.querySelectorAll('[data-col]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-col') === String(n));
      });
      if (n === 2 && currentFont > 12.5) {
        currentFont = 12;
        document.documentElement.style.setProperty('--base-font', currentFont + 'px');
      } else if (n === 3 && currentFont > 11) {
        currentFont = 10.5;
        document.documentElement.style.setProperty('--base-font', currentFont + 'px');
      } else if (n === 1 && currentFont < 13) {
        currentFont = 13.5;
        document.documentElement.style.setProperty('--base-font', currentFont + 'px');
      }
    }

    function toggleLayer(layer) {
      const cls = layer === 'fusha' ? 'hide-fusha' : 'hide-ammiya';
      const hidden = document.body.classList.toggle(cls);
      const btn = document.getElementById(layer === 'fusha' ? 'btnToggleFusha' : 'btnToggleAmmiya');
      const label = layer === 'fusha' ? 'الفصحى' : 'العامية';
      btn.classList.toggle('active', !hidden);
      btn.textContent = hidden ? (label + ' ✕') : (label + ' ✓');
    }

    function filterCards(query) {
      const q = (query || '').trim().toLowerCase();
      const cards = document.querySelectorAll('.study-card');
      const countEl = document.getElementById('searchCount');
      let shown = 0;
      cards.forEach(card => {
        if (!q) {
          card.classList.remove('hidden-by-search', 'search-match');
          shown++;
          return;
        }
        const hit = card.textContent.toLowerCase().includes(q);
        card.classList.toggle('hidden-by-search', !hit);
        card.classList.toggle('search-match', hit);
        if (hit) shown++;
      });
      countEl.textContent = q ? (shown + ' / ' + cards.length) : '';
    }

    function toggleEditMode() {
      isEditing = !isEditing;
      document.body.classList.toggle('edit-mode', isEditing);
      document.querySelectorAll('.editable-field').forEach(el => {
        el.setAttribute('contenteditable', isEditing ? 'true' : 'false');
      });
      const btn = document.getElementById('btnEditMode');
      const saveBtn = document.getElementById('btnSaveHtml');
      btn.classList.toggle('active', isEditing);
      btn.textContent = isEditing ? '✅ إنهاء التعديل' : '✏️ تعديل';
      saveBtn.classList.toggle('visible', isEditing);
    }

    function saveEditedHtml() {
      // Temporarily turn off edit outlines before serializing
      const wasEditing = isEditing;
      if (wasEditing) toggleEditMode();
      const htmlContent = '<!DOCTYPE html>\\n' + document.documentElement.outerHTML;
      const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '${safeFilenameBase}_edited.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (wasEditing) toggleEditMode();
    }

    async function downloadDirectPdf() {
      const btn = document.getElementById('btnDownloadPdf');
      const origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '⏳ جاري تجهيز PDF...';
      try {
        if (!window.html2pdf) {
          await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('تعذر تحميل مكتبة PDF'));
            document.head.appendChild(s);
          });
        }
        const element = document.getElementById('printableRoot');
        const opt = {
          margin: [8, 7, 8, 7],
          filename: '${safeFilenameBase}.pdf',
          image: { type: 'jpeg', quality: 0.96 },
          html2canvas: { scale: 2, useCORS: true, letterRendering: true, scrollY: 0 },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
          pagebreak: { mode: ['avoid-all', 'css', 'legacy'], avoid: ['.study-card', '.doc-toc', '.section-banner'] }
        };
        await window.html2pdf().set(opt).from(element).save();
      } catch (err) {
        alert('تعذر التحميل المباشر (يمكنك استخدام زر "طباعة A4" ثم اختيار Save as PDF): ' + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  </script>
</body>
</html>`;
}
