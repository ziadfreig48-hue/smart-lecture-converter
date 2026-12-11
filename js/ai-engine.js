/**
 * ai-engine.js
 * Multi-provider AI router supporting:
 * - Google Gemini (including new AQ. keys via x-goog-api-key header + AIza keys)
 * - Groq (gsk_ keys via Bearer Authorization)
 * - Dynamic free-tier model discovery & smart ranking
 * - Automatic key/model failover on rate limits (429), auth errors, or unavailable models
 * - 100% verbatim conversion with automatic batch splitting when truncation or shortening is detected
 */

const STORAGE_KEY = 'slc_api_keys_v1';

const GEMINI_PRIORITY = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-1.5-flash'
];

const GROQ_PRIORITY = [
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b',
  'qwen-qwq-32b',
  'llama-3.3-70b-versatile',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant'
];

const GROQ_VISION_MODELS = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct'
];

export function loadSavedKeys() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { geminiKeys: [], groqKeys: [] };
    const parsed = JSON.parse(raw);
    return {
      geminiKeys: Array.isArray(parsed.geminiKeys) ? parsed.geminiKeys.filter(Boolean) : [],
      groqKeys: Array.isArray(parsed.groqKeys) ? parsed.groqKeys.filter(Boolean) : []
    };
  } catch {
    return { geminiKeys: [], groqKeys: [] };
  }
}

export function saveKeys(geminiRaw, groqRaw) {
  const parseList = (str) =>
    String(str || '')
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 6);

  const geminiKeys = [...new Set(parseList(geminiRaw))];
  const groqKeys = [...new Set(parseList(groqRaw))];

  // Auto-sort any misplaced gsk_ keys into groqKeys and AQ./AIza keys into geminiKeys
  const finalGemini = [];
  const finalGroq = [];
  for (const k of [...geminiKeys, ...groqKeys]) {
    if (k.startsWith('gsk_')) {
      if (!finalGroq.includes(k)) finalGroq.push(k);
    } else {
      if (!finalGemini.includes(k)) finalGemini.push(k);
    }
  }

  localStorage.setItem(STORAGE_KEY, JSON.stringify({ geminiKeys: finalGemini, groqKeys: finalGroq }));
  return { geminiKeys: finalGemini, groqKeys: finalGroq };
}

export function clearSavedKeys() {
  localStorage.removeItem(STORAGE_KEY);
}

export class AIEngine {
  constructor(onLog = () => {}) {
    this.onLog = onLog;
    this.geminiModels = [];
    this.groqModels = [];
    this.discovered = false;
    this.cooldowns = new Map(); // keyId -> timestamp until retry
    this.deadKeys = new Set();
  }

  getKeys() {
    return loadSavedKeys();
  }

  hasAnyKeys() {
    const { geminiKeys, groqKeys } = this.getKeys();
    return geminiKeys.length > 0 || groqKeys.length > 0;
  }

  resetSessionHealth() {
    this.cooldowns.clear();
    this.deadKeys.clear();
  }

  /**
   * Auto-discovers working free models from Gemini & Groq APIs.
   */
  async discoverModels(force = false) {
    if (this.discovered && !force) {
      return { geminiModels: this.geminiModels, groqModels: this.groqModels };
    }

    const { geminiKeys, groqKeys } = this.getKeys();
    const discoveredGemini = [];
    const discoveredGroq = [];

    // 1. Discover Gemini models via x-goog-api-key header
    if (geminiKeys.length > 0) {
      for (const key of geminiKeys) {
        try {
          const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
            method: 'GET',
            headers: { 'x-goog-api-key': key }
          });
          if (!resp.ok) continue;
          const data = await resp.json();
          const rawModels = (data.models || [])
            .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
            .map((m) => String(m.name || '').replace(/^models\//, ''))
            .filter((name) => name && !/embedding|imagen|veo|aqa|tts|audio|robotics|computer-use|deep-research/i.test(name));

          const ranked = rankModels(rawModels, GEMINI_PRIORITY, (m) => /flash/i.test(m));
          discoveredGemini.push(...ranked);
          this.onLog(`تم اكتشاف ${ranked.length} موديل Gemini متاح: ${ranked.slice(0, 4).join('، ')}`);
          break;
        } catch (err) {
          this.onLog(`تعذر فحص موديلات Gemini بمفتاح واحد: ${err.message}`);
        }
      }
      if (discoveredGemini.length === 0) {
        discoveredGemini.push(...GEMINI_PRIORITY);
      }
    }

    // 2. Discover Groq models via Bearer token
    if (groqKeys.length > 0) {
      for (const key of groqKeys) {
        try {
          const resp = await fetch('https://api.groq.com/openai/v1/models', {
            method: 'GET',
            headers: { Authorization: `Bearer ${key}` }
          });
          if (!resp.ok) continue;
          const data = await resp.json();
          const rawModels = (data.data || [])
            .map((m) => m.id)
            .filter((id) => id && !/whisper|tts|guard|prompt-guard|embed|orpheus|playai/i.test(id));

          const ranked = rankModels(rawModels, GROQ_PRIORITY, (m) => /gpt-oss|qwen|llama-3\.3|llama-4/i.test(m));
          discoveredGroq.push(...ranked);
          this.onLog(`تم اكتشاف ${ranked.length} موديل Groq متاح: ${ranked.slice(0, 4).join('، ')}`);
          break;
        } catch (err) {
          this.onLog(`تعذر فحص موديلات Groq بمفتاح واحد: ${err.message}`);
        }
      }
      if (discoveredGroq.length === 0) {
        discoveredGroq.push(...GROQ_PRIORITY);
      }
    }

    this.geminiModels = [...new Set(discoveredGemini)];
    this.groqModels = [...new Set(discoveredGroq)];
    this.discovered = true;
    return { geminiModels: this.geminiModels, groqModels: this.groqModels };
  }

  /**
   * Builds ordered failover candidates across all saved keys and discovered models.
   */
  buildCandidates({ requireVision = false } = {}) {
    const { geminiKeys, groqKeys } = this.getKeys();
    const gModels = this.geminiModels.length ? this.geminiModels : GEMINI_PRIORITY;
    const qModels = this.groqModels.length ? this.groqModels : GROQ_PRIORITY;
    const candidates = [];

    if (requireVision) {
      // Vision: Gemini first (best Arabic + handwriting/strikethrough recognition)
      for (const model of gModels.slice(0, 6)) {
        for (let i = 0; i < geminiKeys.length; i++) {
          candidates.push({ provider: 'gemini', key: geminiKeys[i], keyLabel: `Gemini #${i + 1}`, model });
        }
      }
      // Fallback to Groq Vision models if available
      const qVision = qModels.filter((m) => GROQ_VISION_MODELS.some((v) => m.includes(v) || /llama-4|vision/i.test(m)));
      for (const model of qVision) {
        for (let i = 0; i < groqKeys.length; i++) {
          candidates.push({ provider: 'groq', key: groqKeys[i], keyLabel: `Groq #${i + 1}`, model });
        }
      }
      return candidates;
    }

    // Text mode: interleave top Gemini & Groq models for maximum speed and rate-limit resilience
    const maxModels = Math.max(Math.min(gModels.length, 5), Math.min(qModels.length, 5));
    for (let mIdx = 0; mIdx < maxModels; mIdx++) {
      if (mIdx < gModels.length && geminiKeys.length > 0) {
        for (let i = 0; i < geminiKeys.length; i++) {
          candidates.push({ provider: 'gemini', key: geminiKeys[i], keyLabel: `Gemini #${i + 1}`, model: gModels[mIdx] });
        }
      }
      if (mIdx < qModels.length && groqKeys.length > 0) {
        for (let i = 0; i < groqKeys.length; i++) {
          candidates.push({ provider: 'groq', key: groqKeys[i], keyLabel: `Groq #${i + 1}`, model: qModels[mIdx] });
        }
      }
    }
    return candidates;
  }

  /**
   * Executes a chat/generation request with automatic failover across providers, keys, and models.
   */
  async generateJSON({ systemPrompt, userPrompt, images = [], maxOutputTokens = 8192, signal }) {
    if (!this.hasAnyKeys()) {
      throw new Error('لم يتم إدخال أي مفاتيح API. من فضلك أضف مفتاح Gemini أو Groq في إعدادات المفاتيح أولاً.');
    }
    await this.discoverModels(false);

    const requireVision = images.length > 0;
    const candidates = this.buildCandidates({ requireVision });
    if (candidates.length === 0) {
      throw new Error(
        requireVision
          ? 'وضع الفحص البصري يتطلب مفتاح Gemini (أو موديل رؤية في Groq). أضف مفتاح Gemini ثم أعد المحاولة.'
          : 'لا توجد مفاتيح API صالحة.'
      );
    }

    let lastError = null;
    const now = Date.now();

    for (const cand of candidates) {
      if (signal?.aborted) throw new Error('تم إيقاف العملية بواسطة المستخدم.');
      const keyHash = `${cand.provider}:${cand.key.slice(0, 10)}`;
      const candId = `${keyHash}:${cand.model}`;

      if (this.deadKeys.has(keyHash)) continue;
      const cd = this.cooldowns.get(candId);
      if (cd && cd > now) continue;

      try {
        this.onLog(`جاري الطلب عبر ${cand.keyLabel} (${cand.model})...`);
        const res =
          cand.provider === 'gemini'
            ? await callGemini({
                apiKey: cand.key,
                model: cand.model,
                systemPrompt,
                userPrompt,
                images,
                maxOutputTokens,
                signal
              })
            : await callGroq({
                apiKey: cand.key,
                model: cand.model,
                systemPrompt,
                userPrompt,
                images,
                maxOutputTokens,
                signal
              });

        return { ...res, provider: cand.provider, model: cand.model, keyLabel: cand.keyLabel };
      } catch (err) {
        if (signal?.aborted) throw new Error('تم إيقاف العملية بواسطة المستخدم.');
        lastError = err;
        const status = err.status || 0;
        if (status === 401 || status === 403) {
          this.onLog(`⚠️ ${cand.keyLabel} غير صالح أو مرفوض (${status}) — التبديل للمفتاح التالي...`);
          this.deadKeys.add(keyHash);
        } else if (status === 429) {
          this.onLog(`⏳ ${cand.keyLabel} (${cand.model}) وصل للحد الأقصى (429) — التبديل التلقائي...`);
          this.cooldowns.set(candId, Date.now() + 45_000);
        } else if (status === 404 || status === 400) {
          this.onLog(`↩️ ${cand.model} غير متاح (${status}) — تجربة الموديل التالي...`);
          this.cooldowns.set(candId, Date.now() + 300_000);
        } else {
          this.onLog(`⚠️ خطأ مؤقت مع ${cand.model}: ${err.message} — التبديل التلقائي...`);
        }
      }
    }

    throw new Error(`فشلت جميع المفاتيح والموديلات المتاحة. آخر خطأ: ${lastError?.message || 'غير معروف'}`);
  }

  /**
   * Detects lectures/chapters from a book's outline, TOC pages, and per-page headings.
   */
  async detectBookChapters({ totalPages, outlineText, tocText, headingsSummary, signal }) {
    const systemPrompt = `You are an expert academic book structure analyzer.
Your job is to extract the exact list of lectures, chapters, or major units from a PDF book.
Return ONLY valid JSON matching this schema:
{
  "lectures": [
    { "title": "Lecture 1: Introduction to ...", "startPage": 1, "endPage": 14 }
  ]
}
Rules:
1. Page numbers MUST be PDF page numbers (1 to ${totalPages}), NOT printed book page numbers if there is a front-matter offset! Use the [PDF Page X] markers from the headings to align the true PDF page numbers.
2. Every lecture must have 1 <= startPage <= endPage <= ${totalPages}.
3. Keep lecture titles accurate, clear, and in their original language (Arabic or English).
4. Do not invent lectures that do not exist. Cover the main lectures/chapters cleanly without overlapping ranges.`;

    const userPrompt = `Total PDF pages: ${totalPages}

=== Native PDF Bookmarks / Outline ===
${outlineText || '(None)'}

=== First Pages / Table of Contents Text ===
${tocText || '(None)'}

=== Top Headings Across Book Pages ===
${headingsSummary || '(None)'}

Extract the complete list of lectures/chapters with exact PDF startPage and endPage.`;

    const res = await this.generateJSON({ systemPrompt, userPrompt, maxOutputTokens: 4096, signal });
    const parsed = safeParseJSON(res.text);
    const list = Array.isArray(parsed?.lectures) ? parsed.lectures : [];
    return list
      .map((item, idx) => ({
        title: String(item.title || `محاضرة ${idx + 1}`).trim(),
        startPage: clampInt(item.startPage, 1, totalPages),
        endPage: clampInt(item.endPage, 1, totalPages)
      }))
      .filter((item) => item.startPage <= item.endPage);
  }

  /**
   * Converts a batch of pages into structured bilingual study cards.
   * Automatically splits the batch in half if output is truncated or suspiciously short!
   */
  async convertPagesBatch({
    pages,
    lectureTitle,
    cancelMode = 'none',
    depth = 0,
    signal,
    onProgress
  }) {
    const maxDepth = 4;
    const useVision = cancelMode === 'vision';
    const images = useVision ? pages.map((p) => p.imageBase64).filter(Boolean) : [];
    const combinedText = pages
      .map((p) => `--- [Page ${p.pageNum}] ---\n${p.text || '(No selectable text on this page; rely on image if provided)'}`)
      .join('\n\n');

    const inputWords = countWords(pages.map((p) => p.text || '').join(' '));

    const cancelInstruction =
      cancelMode === 'vision'
        ? `CANCELED / CROSSED-OUT CONTENT REMOVAL (CRITICAL):
- You are given BOTH the page images and extracted text.
- Carefully inspect every page image for any handwritten or printed strikethrough lines, diagonal slashes, horizontal lines through sentences/bullets, big "X" marks over paragraphs/sections, or handwritten "ملغي" / "canceled" / "skip" notes.
- EXCLUDE ONLY the parts that are clearly crossed out / marked canceled in the image!
- For EVERY non-crossed-out word, sentence, bullet, equation, or table, you MUST still transfer it 100% VERBATIM with ZERO summarizing or omission.`
        : cancelMode === 'digital'
          ? `NOTE: Digital PDF strikeout annotations have already been pre-filtered. If any text still contains explicit strikethrough markers (~~text~~) or "[ملغي]"/"CANCELED", omit only those canceled items, and keep 100% of everything else verbatim.`
          : `KEEP ALL CONTENT: Do NOT omit, skip, or summarize anything.`;

    const systemPrompt = `You are a world-class university professor and medical/scientific translator preparing A4 bilingual study sheets for Egyptian students.

STRICT NON-NEGOTIABLE RULES:
1. 100% VERBATIM TRANSFER: Include EVERY SINGLE sentence, definition, bullet point, sub-point, equation, number, table row, and scientific term from the source. ZERO summarizing. ZERO skipping. ZERO paraphrasing or altering scientific/technical English terms.
2. MEDIUM-SIZED CARDS FOR CLEAN A4 PRINTING: Split the content into well-proportioned medium-sized cards (each card = 1 focused concept, 1 paragraph, or 2–5 closely related bullet points; ~40–130 words of English per card) so cards fit neatly on A4 paper without leaving huge blank spaces. Never cram an entire multi-topic page into one giant card.
3. THREE PARTS IN EVERY CARD:
   - "title": Short clear heading for the card (preserving English term + Arabic if helpful).
   - "english": The exact 100% verbatim English text from the source (preserve all numbers, symbols, and list items).
   - "fusha": Accurate, academic Modern Standard Arabic (العربية الفصحى) translation of the entire English text in this card, keeping all scientific terms accurately alongside their Arabic meaning.
   - "ammiya": Clear, friendly, engaging explanation in Egyptian Arabic (العامية المصرية) explaining the exact same concept/bullets simply so the student truly understands it, while preserving every scientific term in English.
4. CLEAN LIST FORMATTING: Whenever there is a numbered list (1., 2., 3.) or bulleted list (•, -), put EVERY SINGLE item on its own separate line in "english", "fusha", AND "ammiya"! Never merge list items onto one line.
5. ${cancelInstruction}

Return ONLY valid JSON matching this exact schema:
{
  "cards": [
    {
      "title": "Short Card Title",
      "english": "100% verbatim English text...",
      "fusha": "الترجمة الفصحى الدقيقة كاملة...",
      "ammiya": "الشرح المبسط بالعامية المصرية..."
    }
  ]
}`;

    const userPrompt = `Lecture: ${lectureTitle}
Pages in this batch: ${pages.map((p) => p.pageNum).join(', ')}

Source Text:
${combinedText}

Convert ALL non-canceled content into medium-sized bilingual study cards (JSON only, 100% verbatim, no truncation).`;

    let res;
    let parsed = null;
    let truncated = false;

    try {
      res = await this.generateJSON({
        systemPrompt,
        userPrompt,
        images,
        maxOutputTokens: 8192,
        signal
      });
      truncated = res.finishReason === 'MAX_TOKENS' || res.finishReason === 'length';
      parsed = safeParseJSON(res.text);
    } catch (err) {
      if (signal?.aborted) throw err;
      // If request failed due to payload size/timeout and we can split, try splitting
      if (depth < maxDepth && canSplitPages(pages)) {
        this.onLog(`⚠️ تعذر تحويل الدفعة كاملة (${err.message}) — جاري تقسيمها تلقائياً إلى نصفين...`);
        return this.splitAndConvert({ pages, lectureTitle, cancelMode, depth, signal, onProgress });
      }
      throw err;
    }

    const cards = Array.isArray(parsed?.cards) ? parsed.cards : [];
    const outputEnglishWords = countWords(cards.map((c) => c.english || '').join(' '));
    const coverage = inputWords > 25 ? outputEnglishWords / inputWords : 1;

    // Detect truncation, JSON failure, or suspicious summarization
    const minCoverage = cancelMode === 'none' ? 0.62 : 0.25;
    const isShortened = cards.length === 0 || truncated || (inputWords > 60 && coverage < minCoverage);

    if (isShortened && depth < maxDepth && canSplitPages(pages)) {
      const reason = truncated
        ? 'الرد اتقصّ بسبب حد التوكنز'
        : cards.length === 0
          ? 'تنسيق JSON غير مكتمل'
          : `نسبة النقل (${Math.round(coverage * 100)}%) أقل من المطلوب (احتمال اختصار)`;
      this.onLog(`✂️ ${reason} — تقسيم تلقائي للدفعة وإعادة التحويل لضمان النقل الحرفي 100%...`);
      return this.splitAndConvert({ pages, lectureTitle, cancelMode, depth, signal, onProgress });
    }

    // Normalize card fields
    const cleanCards = cards
      .filter((c) => c && (c.english || c.fusha || c.ammiya))
      .map((c) => ({
        title: String(c.title || '').trim(),
        english: String(c.english || '').trim(),
        fusha: String(c.fusha || '').trim(),
        ammiya: String(c.ammiya || '').trim(),
        pageRange: pages.length === 1 ? `${pages[0].pageNum}` : `${pages[0].pageNum}-${pages[pages.length - 1].pageNum}`
      }));

    if (onProgress) onProgress(cleanCards.length);
    return cleanCards;
  }

  async splitAndConvert({ pages, lectureTitle, cancelMode, depth, signal, onProgress }) {
    let leftPages, rightPages;

    if (pages.length > 1) {
      const mid = Math.ceil(pages.length / 2);
      leftPages = pages.slice(0, mid);
      rightPages = pages.slice(mid);
    } else {
      // Split single dense page text into two halves by lines/paragraphs
      const p = pages[0];
      const text = p.text || '';
      const lines = text.split('\n');
      const midLine = Math.ceil(lines.length / 2);
      const part1 = lines.slice(0, midLine).join('\n').trim();
      const part2 = lines.slice(midLine).join('\n').trim();
      leftPages = [{ ...p, text: part1 }];
      rightPages = [{ ...p, text: part2 }];
    }

    const leftCards = await this.convertPagesBatch({
      pages: leftPages,
      lectureTitle,
      cancelMode,
      depth: depth + 1,
      signal,
      onProgress
    });
    const rightCards = await this.convertPagesBatch({
      pages: rightPages,
      lectureTitle,
      cancelMode,
      depth: depth + 1,
      signal,
      onProgress
    });

    return [...leftCards, ...rightCards];
  }
}

/* ==================== Provider HTTP Implementations ==================== */

async function callGemini({ apiKey, model, systemPrompt, userPrompt, images, maxOutputTokens, signal }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const parts = [];
  for (const imgB64 of images) {
    const cleanB64 = imgB64.replace(/^data:image\/\w+;base64,/, '');
    parts.push({
      inline_data: {
        mime_type: 'image/jpeg',
        data: cleanB64
      }
    });
  }
  parts.push({ text: userPrompt });

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens,
      responseMimeType: 'application/json'
    }
  };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(body),
    signal
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const err = new Error(`Gemini HTTP ${resp.status}: ${errText.slice(0, 180)}`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p) => p.text || '').join('');
  const finishReason = candidate?.finishReason || 'STOP';
  return { text, finishReason };
}

async function callGroq({ apiKey, model, systemPrompt, userPrompt, images, maxOutputTokens, signal }) {
  const url = 'https://api.groq.com/openai/v1/chat/completions';

  let userContent;
  if (images.length > 0) {
    userContent = [
      { type: 'text', text: userPrompt },
      ...images.map((imgB64) => ({
        type: 'image_url',
        image_url: {
          url: imgB64.startsWith('data:') ? imgB64 : `data:image/jpeg;base64,${imgB64}`
        }
      }))
    ];
  } else {
    userContent = userPrompt;
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ],
    temperature: 0.15,
    max_tokens: Math.min(maxOutputTokens, 8000),
    response_format: { type: 'json_object' }
  };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body),
    signal
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const err = new Error(`Groq HTTP ${resp.status}: ${errText.slice(0, 180)}`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  const choice = data.choices?.[0];
  return {
    text: choice?.message?.content || '',
    finishReason: choice?.finish_reason || 'stop'
  };
}

/* ==================== Helpers ==================== */

function rankModels(available, priorityList, preferredPredicate) {
  const availSet = new Set(available);
  const ranked = [];
  for (const p of priorityList) {
    if (availSet.has(p)) ranked.push(p);
  }
  const rest = available
    .filter((m) => !ranked.includes(m))
    .sort((a, b) => {
      const pa = preferredPredicate(a) ? 0 : 1;
      const pb = preferredPredicate(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return b.localeCompare(a);
    });
  return [...ranked, ...rest];
}

function safeParseJSON(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  // Strip markdown code fences if present
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    // Try extracting the outermost JSON object
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(s.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function countWords(str) {
  const m = String(str || '').match(/[A-Za-z0-9\u0600-\u06FF]+/g);
  return m ? m.length : 0;
}

function clampInt(val, min, max) {
  const n = parseInt(val, 10);
  if (Number.isNaN(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function canSplitPages(pages) {
  if (pages.length > 1) return true;
  if (pages.length === 1 && (pages[0].text || '').split('\n').length >= 6) return true;
  return false;
}
