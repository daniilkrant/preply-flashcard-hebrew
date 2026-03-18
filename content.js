// Content script: injects the fetch interceptor and forwards captured vocabulary to the background.

(function () {
  const log = (...a) => console.log("[PreplyFlashcards content]", ...a);

  // ── Inject page-context interceptor ───────────────────────────────────────
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("injected.js");
  script.onload = () => { log("injected.js loaded"); script.remove(); };
  (document.head || document.documentElement).appendChild(script);

  // ── State ──────────────────────────────────────────────────────────────────
  const seenIds = new Set();
  let isScanRunning = false;
  let scanOldestId = null;
  let scanTotalFound = 0;

  // ── Listen for intercepted messages ───────────────────────────────────────
  window.addEventListener("__preply_messages__", (event) => {
    processMessages(event.detail.messages);
  });

  function processMessages(messages) {
    for (const msg of messages) {
      if (!msg.id || seenIds.has(msg.id)) continue;
      seenIds.add(msg.id);
      if (msg.systemMessageType || msg.authorId == null) continue;

      const words = extractVocabulary(msg.body, msg.language);
      if (words.length > 0) {
        scanTotalFound += words.length;
        log(`msg ${msg.id}: found ${words.length} word(s):`, words.map((w) => w.word));
        chrome.runtime.sendMessage({
          type: "NEW_VOCABULARY",
          words,
          messageId: msg.id,
          messageBody: msg.body,
          language: msg.language,
          isHomework: msg.isHomework,
          silent: isScanRunning,
        });
      }
    }
  }

  // ── History scan pagination ────────────────────────────────────────────────

  window.addEventListener("__preply_chat_meta__", (event) => {
    const { hasOlder, oldestId, error } = event.detail;
    log("chat_meta received:", event.detail, "isScanRunning:", isScanRunning);

    if (!isScanRunning) {
      // Check if a scan was requested while we weren't listening
      chrome.storage.local.get("pendingScan", ({ pendingScan }) => {
        log("pendingScan check:", pendingScan);
        if (pendingScan) {
          chrome.storage.local.set({ pendingScan: false });
          log("starting scan from chat_meta, oldestId:", oldestId);
          startScan(oldestId);
        }
      });
      return;
    }

    if (error) {
      log("scan error:", error);
      finishScan();
      return;
    }

    if (!hasOlder || oldestId == null) {
      log("no more older messages, scan done");
      finishScan();
      return;
    }

    if (scanOldestId !== null && oldestId >= scanOldestId) {
      log("oldestId didn't advance (was", scanOldestId, "now", oldestId, "), stopping");
      finishScan();
      return;
    }

    scanOldestId = oldestId;
    log(`fetching older, before=${oldestId}, total found so far: ${scanTotalFound}`);

    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("__preply_fetch_older__", {
        detail: { beforeId: oldestId },
      }));
    }, 400);
  });

  function startScan(oldestId) {
    if (isScanRunning) return;
    isScanRunning = true;
    scanOldestId = null;
    scanTotalFound = 0;
    chrome.storage.local.set({ scanRunning: true });
    log("scan started, fetching older before:", oldestId);
    window.dispatchEvent(new CustomEvent("__preply_fetch_older__", {
      detail: { beforeId: oldestId || null },
    }));
  }

  function finishScan() {
    isScanRunning = false;
    log("scan complete, total words found:", scanTotalFound);
    chrome.runtime.sendMessage({ type: "SCAN_COMPLETE", totalFound: scanTotalFound });
  }

  // ── Storage listener: start scan immediately if chat is already loaded ─────
  // This handles the case where the user clicks "Scan History" AFTER the chat
  // has already loaded (so __preply_chat_meta__ won't fire automatically).

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.pendingScan && changes.pendingScan.newValue === true) {
      log("pendingScan flag detected via storage listener, pinging injected.js");
      // Give injected.js a moment to be ready if page just loaded
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent("__preply_ping__"));
      }, 200);
    }
  });

  // ── Vocabulary extraction ──────────────────────────────────────────────────

  function extractVocabulary(body, lang) {
    if (!body || typeof body !== "string") return [];

    const results = [];
    const normalized = body.replace(/\\\\n/g, "\n").replace(/\\n/g, "\n");
    const lines = normalized.split(/\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || isSystemLine(line)) continue;

      // Pattern 0 (highest priority): Hebrew/script word + transliteration + " - " + translation
      // e.g. "שיעור шіур - урок"
      // Requires actual Hebrew Unicode characters in the word part.
      {
        const m = line.match(/^(.+?)\s+-\s+(.+)$/);
        if (m) {
          const wordPart = m[1].trim();
          const defPart = m[2].trim();
          const hasHebrew = /[\u0590-\u05FF\uFB1D-\uFB4F]/.test(wordPart);
          if (hasHebrew && defPart.length >= 1 && !defPart.startsWith("http")) {
            // Split off the Hebrew script part from the Cyrillic transliteration
            const hebrewMatch = wordPart.match(/^([\u0590-\u05FF\uFB1D-\uFB4F\s]+)\s+(.+)$/);
            if (hebrewMatch) {
              results.push({
                word: hebrewMatch[1].trim(),
                transliteration: hebrewMatch[2].trim(),
                definition: defPart,
                context: line,
              });
            } else {
              // No transliteration — just Hebrew and definition
              results.push({ word: wordPart, definition: defPart, context: line });
            }
            continue;
          }
        }
      }

      // Pattern 1: "word - definition" (dash separator)
      {
        const m = line.match(/^([^-–—]+?)\s*[-–—]\s*(.+)$/);
        if (m) {
          const word = stripMarkdown(m[1].trim());
          const def = m[2].trim();
          if (looksLikeVocab(word, def)) {
            results.push({ word, definition: def, context: line });
            continue;
          }
        }
      }

      // Pattern 2: "word: definition"
      {
        const m = line.match(/^([^:]{1,50}):\s+(.{2,})$/);
        if (m) {
          const word = stripMarkdown(m[1].trim());
          const def = m[2].trim();
          if (looksLikeVocab(word, def)) {
            results.push({ word, definition: def, context: line });
            continue;
          }
        }
      }

      // Pattern 3: numbered list
      {
        const m = line.match(/^\d+[.)]\s+(.+)$/);
        if (m) { results.push(...extractVocabulary(m[1], lang)); continue; }
      }

      // Pattern 4: bullet
      {
        const m = line.match(/^[•\-\*]\s+(.+)$/);
        if (m) { results.push(...extractVocabulary(m[1], lang)); continue; }
      }

      // Pattern 5: **word** - definition
      {
        const m = line.match(/\*\*([^*]+)\*\*\s*[-–—:]\s*(.+)/);
        if (m) { results.push({ word: m[1].trim(), definition: m[2].trim(), context: line }); continue; }
        const mSolo = line.match(/^\*\*([^*]{2,50})\*\*$/);
        if (mSolo) { results.push({ word: mSolo[1].trim(), definition: "", context: line }); continue; }
      }

      // Pattern 6: explicit markers
      {
        const m = line.match(/^(?:new word|vocab(?:ulary)?|word|слово|нове слово|מילה)[:\s]+(.+)$/i);
        if (m) {
          const sub = extractVocabulary(m[1], lang);
          results.push(...(sub.length > 0 ? sub : [{ word: m[1].trim(), definition: "", context: line }]));
          continue;
        }
      }
    }

    const seen = new Set();
    return results.filter((item) => {
      const key = item.word.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function stripMarkdown(str) {
    return str.replace(/^\*+|\*+$/g, "").replace(/^_+|_+$/g, "").trim();
  }

  function looksLikeVocab(word, definition) {
    if (!word || word.length < 1 || word.length > 80) return false;
    if (word === definition) return false;
    if (word.startsWith("http")) return false;
    // Reject if definition is a URL
    if (/^https?:\/\//.test(definition)) return false;
    // Reject if word contains a date pattern like 29/06/25
    if (/\d{2}\/\d{2}\/\d{2,4}/.test(word)) return false;
    if (word.split(/\s+/).length > 8) return false;
    return true;
  }

  function isSystemLine(line) {
    return (
      line.startsWith("**Previous time:**") ||
      line.startsWith("**New time:**") ||
      line.startsWith("**Reason:**") ||
      /^Tutor rescheduled/.test(line) ||
      /^Meet your tutor/.test(line) ||
      /^https?:\/\//.test(line) ||
      /quizlet\.com/i.test(line) ||
      /Studying .+ on Quizlet/i.test(line) ||
      /підручник/i.test(line) ||
      /Сьогоднішні картки/i.test(line) ||
      /набори/i.test(line)
    );
  }
})();
