// Service worker: manages flashcard storage, alarms, and review notifications.

const ALARM_NAME = "flashcard-review";
const DEFAULT_INTERVAL_HOURS = 3;

// ── Storage helpers ──────────────────────────────────────────────────────────

async function getCards() {
  const { cards = [] } = await chrome.storage.local.get("cards");
  return cards;
}

async function saveCards(cards) {
  await chrome.storage.local.set({ cards });
}

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get("settings");
  return {
    intervalHours: DEFAULT_INTERVAL_HOURS,
    notificationsEnabled: true,
    ...settings,
  };
}

// ── Alarm management ─────────────────────────────────────────────────────────

async function scheduleAlarm() {
  const settings = await getSettings();
  if (!settings.notificationsEnabled) {
    chrome.alarms.clear(ALARM_NAME);
    return;
  }
  const periodInMinutes = settings.intervalHours * 60;
  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, { periodInMinutes, delayInMinutes: periodInMinutes });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;

  const cards = await getCards();
  const dueCards = cards.filter((c) => !c.mastered);
  if (dueCards.length === 0) return;

  chrome.notifications.create("review-reminder", {
    type: "basic",
    iconUrl: "icons/icon48.png",
    title: "Preply Flashcards — Time to Review!",
    message: `You have ${dueCards.length} card${dueCards.length !== 1 ? "s" : ""} to review. Click to start.`,
    priority: 2,
    requireInteraction: true,
  });
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId === "review-reminder") {
    chrome.notifications.clear(notificationId);
    chrome.tabs.create({ url: chrome.runtime.getURL("flashcards.html") });
  }
});

// ── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "NEW_VOCABULARY") {
    handleNewVocabulary(msg).then(() => sendResponse({ ok: true }));
    return true; // async
  }

  if (msg.type === "SCAN_COMPLETE") {
    handleScanComplete(msg.totalFound);
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "TRIGGER_SCAN") {
    // Set a persistent flag. Content script picks it up on its next ChatAndMessages
    // intercept — no matter when the user opens the chat.
    chrome.storage.local.set({ pendingScan: true, _scanDone: null });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "GET_CARDS") {
    getCards().then((cards) => sendResponse({ cards }));
    return true;
  }

  if (msg.type === "UPDATE_CARD") {
    updateCard(msg.card).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "DELETE_CARD") {
    deleteCard(msg.cardId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "ADD_CARD_MANUAL") {
    addCardManual(msg.word, msg.definition).then((card) => sendResponse({ card }));
    return true;
  }

  if (msg.type === "GET_SETTINGS") {
    getSettings().then((settings) => sendResponse({ settings }));
    return true;
  }

  if (msg.type === "SAVE_SETTINGS") {
    chrome.storage.local.set({ settings: msg.settings }).then(async () => {
      await scheduleAlarm();
      sendResponse({ ok: true });
    });
    return true;
  }
});

// ── Vocabulary processing ────────────────────────────────────────────────────

// Serial queue prevents race conditions when many messages arrive simultaneously
let _vocabQueue = Promise.resolve();
function handleNewVocabulary(msg) {
  _vocabQueue = _vocabQueue.then(() => _doHandleNewVocabulary(msg)).catch(() => {});
  return _vocabQueue;
}

async function _doHandleNewVocabulary({ words, messageId, language, silent }) {
  const cards = await getCards();
  const existingWords = new Set(cards.map((c) => c.word.toLowerCase()));

  const newCards = [];
  for (const item of words) {
    if (existingWords.has(item.word.toLowerCase())) continue;
    existingWords.add(item.word.toLowerCase());

    newCards.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      word: item.word,
      transliteration: item.transliteration || "",
      definition: item.definition || "",
      context: item.context || "",
      language: language || "unknown",
      sourceMessageId: messageId,
      createdAt: new Date().toISOString(),
      reviewCount: 0,
      correctCount: 0,
      mastered: false,
      nextReview: new Date().toISOString(),
    });
  }

  if (newCards.length === 0) return;

  await saveCards([...cards, ...newCards]);

  // Update badge
  const allCards = await getCards();
  const due = allCards.filter((c) => !c.mastered).length;
  chrome.action.setBadgeText({ text: due > 0 ? String(due) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#4F46E5" });

  // During history scan, suppress per-batch notifications
  if (!silent) {
    chrome.notifications.create(`new-words-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon48.png",
      title: "New vocabulary added!",
      message: `${newCards.length} new word${newCards.length !== 1 ? "s" : ""} from your lesson: ${newCards.map((c) => c.word).join(", ")}`,
      priority: 1,
    });
  }
} // end _doHandleNewVocabulary

async function handleScanComplete(totalFound) {
  const cards = await getCards();
  const due = cards.filter((c) => !c.mastered).length;
  chrome.action.setBadgeText({ text: due > 0 ? String(due) : "" });

  // Signal popup to stop the spinner
  await chrome.storage.local.set({ _scanDone: Date.now(), scanRunning: false, pendingScan: false });

  chrome.notifications.create(`scan-complete-${Date.now()}`, {
    type: "basic",
    iconUrl: "icons/icon48.png",
    title: "History scan complete!",
    message: totalFound > 0
      ? `Found ${totalFound} new word${totalFound !== 1 ? "s" : ""} from your chat history. You now have ${due} cards to review.`
      : "No new vocabulary found in chat history.",
    priority: 1,
  });
}

async function updateCard(updatedCard) {
  const cards = await getCards();
  const idx = cards.findIndex((c) => c.id === updatedCard.id);
  if (idx !== -1) {
    cards[idx] = { ...cards[idx], ...updatedCard };
    await saveCards(cards);
  }
  // Refresh badge
  const due = cards.filter((c) => !c.mastered).length;
  chrome.action.setBadgeText({ text: due > 0 ? String(due) : "" });
}

async function deleteCard(cardId) {
  const cards = await getCards();
  const filtered = cards.filter((c) => c.id !== cardId);
  await saveCards(filtered);
  const due = filtered.filter((c) => !c.mastered).length;
  chrome.action.setBadgeText({ text: due > 0 ? String(due) : "" });
}

async function addCardManual(word, definition) {
  const cards = await getCards();
  const card = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    word: word.trim(),
    definition: definition.trim(),
    context: "",
    language: "manual",
    sourceMessageId: null,
    createdAt: new Date().toISOString(),
    reviewCount: 0,
    correctCount: 0,
    mastered: false,
    nextReview: new Date().toISOString(),
  };
  await saveCards([...cards, card]);
  const due = (await getCards()).filter((c) => !c.mastered).length;
  chrome.action.setBadgeText({ text: due > 0 ? String(due) : "" });
  return card;
}

// ── Init ─────────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  await scheduleAlarm();
  chrome.action.setBadgeText({ text: "" });
});

// Re-schedule alarm on service worker startup (in case it was cleared)
scheduleAlarm();
