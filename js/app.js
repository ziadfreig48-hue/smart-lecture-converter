/**
 * app.js
 * Main UI controller for "محول المحاضرات والكتب الذكي" PWA:
 * - Service Worker registration & in-page Install App button
 * - LocalStorage API keys management & model auto-discovery
 * - Single Lecture PDF conversion workflow
 * - Full Book PDF (100+ pages) scanner, editable lecture selector, and separate/merged conversion
 * - Interactive preview, HTML download, and direct print/PDF export
 */

import { AIEngine, loadSavedKeys, saveKeys, clearSavedKeys } from './ai-engine.js';
import { loadPdfDocument, extractPageData, scanBookStructure } from './pdf-engine.js';
import { buildStudyHtml } from './html-generator.js';

const state = {
  deferredPrompt: null,
  singlePdf: null,
  singleFileName: '',
  singleAbort: null,
  bookPdf: null,
  bookFileName: '',
  bookLectures: [], // [{ id, checked, title, startPage, endPage }]
  bookAbort: null,
  generatedFiles: [], // [{ filename, title, html, cardsCount }]
  currentPreviewFile: null
};

const $ = (id) => document.getElementById(id);

/* ==================== PWA Registration & Install Button ==================== */
function initPwaInstall() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const installBtn = $('btnInstallApp');
  const installLabel = $('installBtnLabel');

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if (isStandalone) {
    installBtn.classList.add('installed');
    installLabel.textContent = 'التطبيق مثبّت ✓';
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    installBtn.classList.remove('installed');
    installLabel.textContent = 'تثبيت التطبيق';
  });

  window.addEventListener('appinstalled', () => {
    state.deferredPrompt = null;
    installBtn.classList.add('installed');
    installLabel.textContent = 'التطبيق مثبّت ✓';
    showToast('🎉 تم تثبيت التطبيق بنجاح على جهازك!');
  });

  installBtn.addEventListener('click', async () => {
    if (state.deferredPrompt) {
      state.deferredPrompt.prompt();
      const { outcome } = await state.deferredPrompt.userChoice;
      state.deferredPrompt = null;
      if (outcome === 'accepted') {
        showToast('جاري تثبيت التطبيق...');
      }
      return;
    }
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) {
      showToast('التطبيق مثبّت بالفعل ويعمل كـ تطبيق مستقل ✓');
      return;
    }
    $('installModal').classList.add('open');
  });

  $('btnCloseInstallModal').addEventListener('click', () => $('installModal').classList.remove('open'));
  $('installModal').addEventListener('click', (e) => {
    if (e.target === $('installModal')) $('installModal').classList.remove('open');
  });
}

/* ==================== API Keys Management ==================== */
function initApiKeysPanel() {
  const keysPanel = $('keysPanel');
  const dot = $('keyStatusDot');
  const geminiInput = $('geminiKeysInput');
  const groqInput = $('groqKeysInput');

  const refreshKeysUI = (collapseIfHasKeys = false) => {
    const { geminiKeys, groqKeys } = loadSavedKeys();
    geminiInput.value = geminiKeys.join('\n');
    groqInput.value = groqKeys.join('\n');
    const hasKeys = geminiKeys.length > 0 || groqKeys.length > 0;
    dot.classList.toggle('ok', hasKeys);
    if (collapseIfHasKeys && hasKeys) {
      keysPanel.classList.add('collapsed');
    }
  };

  refreshKeysUI(true);

  $('btnToggleKeys').addEventListener('click', () => {
    keysPanel.classList.toggle('collapsed');
  });
  $('btnCloseKeys').addEventListener('click', () => {
    keysPanel.classList.add('collapsed');
  });

  $('btnSaveKeys').addEventListener('click', () => {
    const saved = saveKeys(geminiInput.value, groqInput.value);
    refreshKeysUI(false);
    const total = saved.geminiKeys.length + saved.groqKeys.length;
    if (total === 0) {
      showToast('⚠️ لم يتم إدخال أي مفتاح صالح.');
    } else {
      showToast(`✅ تم حفظ ${saved.geminiKeys.length} مفتاح Gemini و ${saved.groqKeys.length} مفتاح Groq محلياً على جهازك.`);
    }
  });

  $('btnClearKeys').addEventListener('click', () => {
    clearSavedKeys();
    refreshKeysUI(false);
    $('discoveredModelsBox').innerHTML = '';
    showToast('تم مسح جميع المفاتيح من المتصفح.');
  });

  $('btnDiscoverModels').addEventListener('click', async () => {
    saveKeys(geminiInput.value, groqInput.value);
    refreshKeysUI(false);
    const engine = new AIEngine();
    if (!engine.hasAnyKeys()) {
      showToast('⚠️ أضف مفتاح Gemini أو Groq أولاً.');
      return;
    }
    const btn = $('btnDiscoverModels');
    btn.disabled = true;
    btn.textContent = '⏳ جاري اكتشاف الموديلات...';
    try {
      const { geminiModels, groqModels } = await engine.discoverModels(true);
      const box = $('discoveredModelsBox');
      box.innerHTML = [
        ...geminiModels.slice(0, 6).map((m) => `<span class="model-badge">Gemini: ${escapeText(m)}</span>`),
        ...groqModels.slice(0, 6).map((m) => `<span class="model-badge groq">Groq: ${escapeText(m)}</span>`)
      ].join('');
      showToast(`✅ تم اكتشاف ${geminiModels.length} موديل Gemini و ${groqModels.length} موديل Groq!`);
    } catch (err) {
      showToast('❌ خطأ أثناء الاكتشاف: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ فحص واكتشاف الموديلات الشغالة';
    }
  });
}

/* ==================== Tabs ==================== */
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-pane').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `tab-${target}`);
      });
    });
  });
}

/* ==================== Dropzone Helper ==================== */
function bindDropzone(zoneEl, inputEl, onFileSelected) {
  zoneEl.addEventListener('click', () => inputEl.click());
  inputEl.addEventListener('change', (e) => {
    if (e.target.files?.[0]) onFileSelected(e.target.files[0]);
  });
  zoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    zoneEl.classList.add('dragover');
  });
  zoneEl.addEventListener('dragleave', () => zoneEl.classList.remove('dragover'));
  zoneEl.addEventListener('drop', (e) => {
    e.preventDefault();
    zoneEl.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) onFileSelected(file);
  });
}

/* ==================== TAB 1: SINGLE LECTURE ==================== */
function initSingleMode() {
  bindDropzone($('singleDropzone'), $('singleFileInput'), async (file) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      showToast('⚠️ من فضلك اختر ملف PDF.');
      return;
    }
    try {
      showToast('جاري قراءة ملف المحاضرة...');
      const pdf = await loadPdfDocument(file);
      state.singlePdf = pdf;
      state.singleFileName = file.name.replace(/\.pdf$/i, '');
      $('singleFileChip').innerHTML = `<span class="file-chip">📄 ${escapeText(file.name)} — ${pdf.numPages} صفحة</span>`;
      $('singleTitle').value = state.singleFileName;
      $('singleStartPage').value = 1;
      $('singleStartPage').max = pdf.numPages;
      $('singleEndPage').value = pdf.numPages;
      $('singleEndPage').max = pdf.numPages;
      $('btnConvertSingle').disabled = false;
      showToast(`✅ تم تحميل المحاضرة (${pdf.numPages} صفحة)`);
    } catch (err) {
      showToast('❌ تعذر فتح ملف الـ PDF: ' + err.message);
    }
  });

  $('btnStopSingle').addEventListener('click', () => {
    state.singleAbort?.abort();
  });

  $('btnConvertSingle').addEventListener('click', async () => {
    if (!state.singlePdf) return;
    const engine = new AIEngine((msg) => appendLog($('singleLog'), msg));
    if (!engine.hasAnyKeys()) {
      $('keysPanel').classList.remove('collapsed');
      showToast('⚠️ أدخل مفتاح Gemini أو Groq أولاً ثم اضغط حفظ.');
      return;
    }

    const title = $('singleTitle').value.trim() || state.singleFileName || 'محاضرة';
    const startPage = Math.max(1, parseInt($('singleStartPage').value, 10) || 1);
    const endPage = Math.min(state.singlePdf.numPages, parseInt($('singleEndPage').value, 10) || state.singlePdf.numPages);
    if (startPage > endPage) {
      showToast('⚠️ رقم صفحة البداية يجب أن يكون أقل من أو يساوي صفحة النهاية.');
      return;
    }

    const cancelMode = document.querySelector('input[name="singleCancelMode"]:checked')?.value || 'none';
    const controller = new AbortController();
    state.singleAbort = controller;

    $('btnConvertSingle').disabled = true;
    $('btnStopSingle').style.display = 'inline-flex';
    $('singleProgressBox').classList.add('visible');
    $('singleLog').innerHTML = '';
    $('singleResultsBox').classList.remove('visible');
    $('singleResultsBox').innerHTML = '';

    try {
      const cards = await convertPageRange({
        pdf: state.singlePdf,
        startPage,
        endPage,
        lectureTitle: title,
        cancelMode,
        engine,
        signal: controller.signal,
        onProgress: (pct, text) => {
          $('singleProgressBar').style.width = `${pct}%`;
          $('singleProgressPct').textContent = `${pct}%`;
          $('singleProgressText').textContent = text;
        }
      });

      const html = buildStudyHtml({
        documentTitle: title,
        sections: [{ title, pageRange: `${startPage}-${endPage}`, cards }],
        cancelModeLabel: cancelModeToArabic(cancelMode)
      });

      const fileObj = {
        filename: `${sanitizeFilename(title)}.html`,
        title,
        html,
        cardsCount: cards.length,
        pageRange: `${startPage}-${endPage}`
      };

      renderResults($('singleResultsBox'), [fileObj]);
      showToast(`🎉 تم تحويل المحاضرة بنجاح (${cards.length} بطاقة)!`);
    } catch (err) {
      appendLog($('singleLog'), `❌ ${err.message}`);
      showToast('❌ ' + err.message);
    } finally {
      $('btnConvertSingle').disabled = false;
      $('btnStopSingle').style.display = 'none';
      state.singleAbort = null;
    }
  });
}

/* ==================== TAB 2: FULL BOOK ==================== */
function initBookMode() {
  bindDropzone($('bookDropzone'), $('bookFileInput'), async (file) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      showToast('⚠️ من فضلك اختر ملف PDF.');
      return;
    }
    try {
      showToast('جاري تحميل الكتاب...');
      const pdf = await loadPdfDocument(file);
      state.bookPdf = pdf;
      state.bookFileName = file.name.replace(/\.pdf$/i, '');
      state.bookLectures = [];
      $('bookFileChip').innerHTML = `<span class="file-chip">📚 ${escapeText(file.name)} — ${pdf.numPages} صفحة</span>`;
      $('btnScanBook').disabled = false;
      $('btnAddLectureManual').disabled = false;
      $('bookLecturesSection').style.display = 'none';
      $('bookResultsBox').classList.remove('visible');
      showToast(`✅ تم تحميل الكتاب (${pdf.numPages} صفحة). اضغط "فحص الكتاب" لاستخراج المحاضرات.`);
    } catch (err) {
      showToast('❌ تعذر فتح الكتاب: ' + err.message);
    }
  });

  $('btnScanBook').addEventListener('click', async () => {
    if (!state.bookPdf) return;
    const btn = $('btnScanBook');
    btn.disabled = true;
    $('bookScanProgressBox').classList.add('visible');
    const engine = new AIEngine();

    try {
      const detected = await scanBookStructure(state.bookPdf, engine, ({ pct, text }) => {
        $('bookScanProgressBar').style.width = `${pct}%`;
        $('bookScanProgressPct').textContent = `${pct}%`;
        $('bookScanProgressText').textContent = text;
      });

      state.bookLectures = detected.map((item, idx) => ({
        id: `lec-${Date.now()}-${idx}`,
        checked: true,
        title: item.title,
        startPage: item.startPage,
        endPage: item.endPage
      }));

      renderBookLectures();
      $('bookLecturesSection').style.display = 'block';
      showToast(`✅ تم استخراج ${state.bookLectures.length} محاضرة! يمكنك التعديل وتحديد ما تريد تحويله.`);
    } catch (err) {
      showToast('❌ خطأ أثناء فحص الكتاب: ' + err.message);
    } finally {
      btn.disabled = false;
    }
  });

  const addManualRow = () => {
    if (!state.bookPdf) return;
    const total = state.bookPdf.numPages;
    const lastEnd = state.bookLectures.length
      ? Math.min(total, state.bookLectures[state.bookLectures.length - 1].endPage + 1)
      : 1;
    state.bookLectures.push({
      id: `lec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      checked: true,
      title: `محاضرة ${state.bookLectures.length + 1}`,
      startPage: lastEnd,
      endPage: Math.min(total, lastEnd + 9)
    });
    renderBookLectures();
    $('bookLecturesSection').style.display = 'block';
  };

  $('btnAddLectureManual').addEventListener('click', addManualRow);
  $('btnAddLectureRow').addEventListener('click', addManualRow);

  $('btnSelectAllLectures').addEventListener('click', () => {
    state.bookLectures.forEach((l) => (l.checked = true));
    renderBookLectures();
  });
  $('btnUnselectAllLectures').addEventListener('click', () => {
    state.bookLectures.forEach((l) => (l.checked = false));
    renderBookLectures();
  });

  $('btnStopBook').addEventListener('click', () => {
    state.bookAbort?.abort();
  });

  $('btnConvertBook').addEventListener('click', async () => {
    if (!state.bookPdf) return;
    const selected = state.bookLectures.filter((l) => l.checked);
    if (selected.length === 0) {
      showToast('⚠️ علّم صح على محاضرة واحدة على الأقل للتحويل.');
      return;
    }

    const engine = new AIEngine((msg) => appendLog($('bookConvertLog'), msg));
    if (!engine.hasAnyKeys()) {
      $('keysPanel').classList.remove('collapsed');
      showToast('⚠️ أدخل مفتاح Gemini أو Groq أولاً ثم اضغط حفظ.');
      return;
    }

    const cancelMode = document.querySelector('input[name="bookCancelMode"]:checked')?.value || 'none';
    const outputMode = document.querySelector('input[name="bookOutputMode"]:checked')?.value || 'separate';
    const controller = new AbortController();
    state.bookAbort = controller;

    $('btnConvertBook').disabled = true;
    $('btnStopBook').style.display = 'inline-flex';
    $('bookConvertProgressBox').classList.add('visible');
    $('bookConvertLog').innerHTML = '';
    $('bookResultsBox').classList.remove('visible');
    $('bookResultsBox').innerHTML = '';

    const generated = [];
    const mergedSections = [];

    try {
      for (let i = 0; i < selected.length; i++) {
        const lec = selected[i];
        const sPage = Math.max(1, Math.min(state.bookPdf.numPages, parseInt(lec.startPage, 10) || 1));
        const ePage = Math.max(sPage, Math.min(state.bookPdf.numPages, parseInt(lec.endPage, 10) || sPage));

        appendLog($('bookConvertLog'), `📘 بدء المحاضرة (${i + 1}/${selected.length}): ${lec.title} (ص ${sPage}–${ePage})`);

        const cards = await convertPageRange({
          pdf: state.bookPdf,
          startPage: sPage,
          endPage: ePage,
          lectureTitle: lec.title,
          cancelMode,
          engine,
          signal: controller.signal,
          onProgress: (subPct, subText) => {
            const overall = Math.round(((i + subPct / 100) / selected.length) * 100);
            $('bookConvertProgressBar').style.width = `${overall}%`;
            $('bookConvertProgressPct').textContent = `${overall}%`;
            $('bookConvertProgressText').textContent = `محاضرة ${i + 1}/${selected.length}: ${subText}`;
          }
        });

        if (outputMode === 'separate') {
          const html = buildStudyHtml({
            documentTitle: lec.title,
            sections: [{ title: lec.title, pageRange: `${sPage}-${ePage}`, cards }],
            cancelModeLabel: cancelModeToArabic(cancelMode)
          });
          generated.push({
            filename: `${sanitizeFilename(lec.title)}.html`,
            title: lec.title,
            html,
            cardsCount: cards.length,
            pageRange: `${sPage}-${ePage}`
          });
          renderResults($('bookResultsBox'), generated);
        } else {
          mergedSections.push({ title: lec.title, pageRange: `${sPage}-${ePage}`, cards });
        }
      }

      if (outputMode === 'merged') {
        const mergedTitle = `${state.bookFileName || 'ملخص الكتاب'} (${mergedSections.length} محاضرات)`;
        const html = buildStudyHtml({
          documentTitle: mergedTitle,
          sections: mergedSections,
          cancelModeLabel: cancelModeToArabic(cancelMode)
        });
        const totalCards = mergedSections.reduce((a, s) => a + s.cards.length, 0);
        generated.push({
          filename: `${sanitizeFilename(mergedTitle)}.html`,
          title: mergedTitle,
          html,
          cardsCount: totalCards,
          pageRange: `${mergedSections.length} محاضرات مدمجة`
        });
        renderResults($('bookResultsBox'), generated);
      }

      $('bookConvertProgressBar').style.width = '100%';
      $('bookConvertProgressPct').textContent = '100%';
      $('bookConvertProgressText').textContent = 'اكتمل تحويل جميع المحاضرات المحددة!';
      showToast('🎉 اكتمل التحويل بنجاح!');
    } catch (err) {
      appendLog($('bookConvertLog'), `❌ ${err.message}`);
      showToast('❌ ' + err.message);
    } finally {
      $('btnConvertBook').disabled = false;
      $('btnStopBook').style.display = 'none';
      state.bookAbort = null;
    }
  });
}

function renderBookLectures() {
  const listEl = $('bookLecturesList');
  const maxP = state.bookPdf ? state.bookPdf.numPages : 999;

  listEl.innerHTML = state.bookLectures
    .map(
      (lec) => `
    <div class="lecture-row" data-id="${lec.id}">
      <input type="checkbox" class="lec-check" ${lec.checked ? 'checked' : ''} />
      <input type="text" class="input lec-title" value="${escapeAttr(lec.title)}" placeholder="اسم المحاضرة" />
      <input type="number" class="input page-input lec-start" min="1" max="${maxP}" value="${lec.startPage}" title="من صفحة" />
      <input type="number" class="input page-input lec-end" min="1" max="${maxP}" value="${lec.endPage}" title="إلى صفحة" />
      <button type="button" class="btn btn-danger btn-sm lec-del" title="حذف">🗑️</button>
    </div>`
    )
    .join('');

  listEl.querySelectorAll('.lecture-row').forEach((row) => {
    const id = row.getAttribute('data-id');
    const item = state.bookLectures.find((x) => x.id === id);
    if (!item) return;

    row.querySelector('.lec-check').addEventListener('change', (e) => {
      item.checked = e.target.checked;
      updateSelectedCount();
    });
    row.querySelector('.lec-title').addEventListener('input', (e) => {
      item.title = e.target.value;
    });
    row.querySelector('.lec-start').addEventListener('change', (e) => {
      item.startPage = Math.max(1, Math.min(maxP, parseInt(e.target.value, 10) || 1));
    });
    row.querySelector('.lec-end').addEventListener('change', (e) => {
      item.endPage = Math.max(1, Math.min(maxP, parseInt(e.target.value, 10) || item.startPage));
    });
    row.querySelector('.lec-del').addEventListener('click', () => {
      state.bookLectures = state.bookLectures.filter((x) => x.id !== id);
      renderBookLectures();
    });
  });

  updateSelectedCount();
}

function updateSelectedCount() {
  const count = state.bookLectures.filter((x) => x.checked).length;
  $('selectedLecturesCount').textContent = `(محدد ${count} من ${state.bookLectures.length})`;
}

/* ==================== Core Conversion Pipeline ==================== */
async function convertPageRange({ pdf, startPage, endPage, lectureTitle, cancelMode, engine, signal, onProgress }) {
  const totalPages = endPage - startPage + 1;
  // Batch size: 2 pages in Vision mode (keeps image payload fast & crisp), 2-3 pages in Text mode
  const batchSize = cancelMode === 'vision' ? 2 : 2;
  const allCards = [];
  let donePages = 0;

  for (let p = startPage; p <= endPage; p += batchSize) {
    if (signal?.aborted) throw new Error('تم إيقاف العملية بواسطة المستخدم.');
    const batchEnd = Math.min(endPage, p + batchSize - 1);
    const batchPages = [];

    for (let cur = p; cur <= batchEnd; cur++) {
      onProgress(
        Math.round((donePages / totalPages) * 100),
        `استخراج صفحة ${cur} من ${endPage}...`
      );
      const pData = await extractPageData(pdf, cur, {
        cancelMode,
        renderImage: cancelMode === 'vision'
      });
      batchPages.push(pData);
    }

    onProgress(
      Math.min(95, Math.round(((donePages + 0.4) / totalPages) * 100)),
      `تحويل الصفحات ${p}–${batchEnd} بالذكاء الاصطناعي (نقل حرفي 100%)...`
    );

    const batchCards = await engine.convertPagesBatch({
      pages: batchPages,
      lectureTitle,
      cancelMode,
      signal
    });

    allCards.push(...batchCards);
    donePages += batchPages.length;
    onProgress(Math.round((donePages / totalPages) * 100), `اكتمل ${donePages} من ${totalPages} صفحة (${allCards.length} بطاقة)`);
  }

  return allCards;
}

/* ==================== Results & Preview Modal ==================== */
function renderResults(container, files) {
  state.generatedFiles = files;
  container.classList.add('visible');

  const downloadAllBtn =
    files.length > 1
      ? `<div style="margin-bottom:10px; display:flex; justify-content:flex-end;">
           <button type="button" class="btn btn-teal btn-sm" id="btnDownloadAllFiles">⬇️ تحميل جميع الملفات (${files.length})</button>
         </div>`
      : '';

  container.innerHTML =
    downloadAllBtn +
    files
      .map(
        (f, idx) => `
      <div class="result-item">
        <div class="result-info">
          <strong>✅ ${escapeText(f.title)}</strong>
          <span>${f.cardsCount} بطاقة دراسية • صفحات: ${escapeText(f.pageRange)}</span>
        </div>
        <div class="result-actions">
          <button type="button" class="btn btn-primary btn-sm" data-act="preview" data-idx="${idx}">👁️ معاينة وتحكم</button>
          <button type="button" class="btn btn-teal btn-sm" data-act="download" data-idx="${idx}">⬇️ تحميل HTML</button>
          <button type="button" class="btn btn-outline btn-sm" data-act="newtab" data-idx="${idx}">🖨️ فتح للطباعة / PDF</button>
        </div>
      </div>`
      )
      .join('');

  container.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-idx'), 10);
      const act = btn.getAttribute('data-act');
      const file = files[idx];
      if (!file) return;

      if (act === 'preview') openPreviewModal(file);
      else if (act === 'download') triggerDownload(file.filename, file.html);
      else if (act === 'newtab') openInNewTab(file.html);
    });
  });

  const allBtn = container.querySelector('#btnDownloadAllFiles');
  if (allBtn) {
    allBtn.addEventListener('click', () => {
      files.forEach((f, i) => setTimeout(() => triggerDownload(f.filename, f.html), i * 320));
    });
  }
}

function initPreviewModal() {
  $('btnClosePreview').addEventListener('click', () => {
    $('previewModal').classList.remove('open');
    $('previewIframe').srcdoc = '';
  });
  $('btnPreviewDownloadHtml').addEventListener('click', () => {
    if (state.currentPreviewFile) {
      triggerDownload(state.currentPreviewFile.filename, state.currentPreviewFile.html);
    }
  });
}

function openPreviewModal(file) {
  state.currentPreviewFile = file;
  $('previewModalTitle').textContent = `معاينة: ${file.title}`;
  $('previewIframe').srcdoc = file.html;
  $('previewModal').classList.add('open');
}

function triggerDownload(filename, htmlContent) {
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function openInNewTab(htmlContent) {
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank');
}

/* ==================== Utilities ==================== */
function appendLog(el, msg) {
  const time = new Date().toLocaleTimeString('en-GB', { hour12: false });
  const div = document.createElement('div');
  div.className = 'log-line';
  div.innerHTML = `<span class="log-time">[${time}]</span>${escapeText(msg)}`;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function cancelModeToArabic(mode) {
  if (mode === 'vision') return 'حذف الملغي: فحص بصري (Vision)';
  if (mode === 'digital') return 'حذف الملغي: شطب رقمي (Annotations)';
  return 'نقل حرفي كامل 100%';
}

function sanitizeFilename(name) {
  return String(name || 'lecture')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
}

function escapeText(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return escapeText(str).replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}

/* ==================== Bootstrap ==================== */
document.addEventListener('DOMContentLoaded', () => {
  initPwaInstall();
  initApiKeysPanel();
  initTabs();
  initSingleMode();
  initBookMode();
  initPreviewModal();
});
