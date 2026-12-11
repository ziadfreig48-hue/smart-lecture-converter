/**
 * postprocess.js
 * Ensures every numbered, lettered, or bulleted list renders cleanly line-by-line
 * in both English (LTR) and Arabic (RTL) card sections.
 */

export function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Splits inline jammed lists onto separate lines, then formats lists and paragraphs
 * into clean HTML that stays readable on screen and A4 print.
 */
export function postProcessLists(rawText) {
  if (!rawText) return '';
  let text = String(rawText).replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  // 1) Break inline bullet symbols onto new lines: "intro • item 1 • item 2"
  text = text.replace(/([^\n])\s*([•▪▸►●○◆◇❖✓✔➤➢])\s+/g, '$1\n$2 ');

  // 2) Break inline numbered lists when at least 2 sequential markers appear on one line
  //    e.g. "Causes: 1. First cause 2. Second cause 3. Third cause"
  //    or "(1) First (2) Second" or "١- أولاً ٢- ثانياً"
  const lines = text.split('\n');
  const expandedLines = [];

  for (let line of lines) {
    let trimmed = line.trim();
    if (!trimmed) {
      expandedLines.push('');
      continue;
    }

    // Detect inline numbered sequences: " 1. ... 2. ..." or " 1) ... 2) ..."
    const hasInlineNumbers = /(?:^|[\s:؛،.])1[.)\-]\s+\S+.*?\s+2[.)\-]\s+\S+/.test(trimmed);
    if (hasInlineNumbers) {
      trimmed = trimmed.replace(/([^\n])\s+((?:\d{1,2})[.)\-])\s+(?=\S)/g, '$1\n$2 ');
    }

    // Detect inline Arabic-Indic numbered sequences: "١. ... ٢. ..." or "١- ... ٢-"
    const hasInlineArabicNums = /(?:^|[\s:؛،.])١[.)\-]\s+\S+.*?\s+٢[.)\-]\s+\S+/.test(trimmed);
    if (hasInlineArabicNums) {
      trimmed = trimmed.replace(/([^\n])\s+(([٠-٩]{1,2})[.)\-])\s+(?=\S)/g, '$1\n$2 ');
    }

    // Detect inline parenthesized numbers: "(1) ... (2) ..."
    const hasInlineParenNums = /\(1\)\s+\S+.*?\(2\)\s+\S+/.test(trimmed);
    if (hasInlineParenNums) {
      trimmed = trimmed.replace(/([^\n])\s+(\(\d{1,2}\))\s+(?=\S)/g, '$1\n$2 ');
    }

    // Detect inline lettered lists: "a) ... b) ..." or "A. ... B. ..."
    const hasInlineLetters = /(?:^|[\s:؛])[aA][.)]\s+\S+.*?\s+[bB][.)]\s+\S+/.test(trimmed);
    if (hasInlineLetters) {
      trimmed = trimmed.replace(/([^\n])\s+([a-zA-Z][.)])\s+(?=\S)/g, '$1\n$2 ');
    }

    // Detect inline " - " bullet lists when 2+ dashes appear after colon or spaces
    const dashMatches = trimmed.match(/\s+[-–—]\s+/g);
    if (dashMatches && dashMatches.length >= 2 && /:\s*[-–—]\s+/.test(trimmed)) {
      trimmed = trimmed.replace(/:\s*([-–—])\s+/g, ':\n$1 ').replace(/\s+([-–—])\s+/g, '\n$1 ');
    }

    for (const sub of trimmed.split('\n')) {
      expandedLines.push(sub.trim());
    }
  }

  // 3) Render structured HTML blocks
  const bulletRegex = /^([•▪▸►●○◆◇❖✓✔➤➢\-–—*])\s+(.+)$/;
  const orderedRegex = /^((?:\d{1,2}|[٠-٩]{1,2})[.)\-]|\(\d{1,2}\)|\([٠-٩]{1,2}\)|[a-zA-Z][.)]|[أبجدهوزحطيكلمنسعفصقرشتثخذضظغ][.)\-]|(?:i{1,3}|iv|v|vi{1,3}|ix|x)[.)])\s+(.+)$/i;

  const formatInline = (s) => {
    let safe = escapeHtml(s);
    // Support **bold** and `code`
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
    return safe;
  };

  let html = '';
  let inList = false;

  const closeList = () => {
    if (inList) {
      html += '</div>';
      inList = false;
    }
  };

  for (const rawLine of expandedLines) {
    if (!rawLine) {
      closeList();
      continue;
    }

    const ordMatch = rawLine.match(orderedRegex);
    const bulMatch = !ordMatch ? rawLine.match(bulletRegex) : null;

    if (ordMatch || bulMatch) {
      if (!inList) {
        html += '<div class="fmt-list">';
        inList = true;
      }
      const marker = ordMatch ? ordMatch[1] : '•';
      const body = ordMatch ? ordMatch[2] : bulMatch[2];
      const markerClass = ordMatch ? 'fmt-marker fmt-marker-num' : 'fmt-marker fmt-marker-dot';
      html += `<div class="fmt-list-item"><span class="${markerClass}">${escapeHtml(marker)}</span><span class="fmt-list-body">${formatInline(body)}</span></div>`;
    } else {
      closeList();
      html += `<p class="fmt-p">${formatInline(rawLine)}</p>`;
    }
  }

  closeList();
  return html;
}
