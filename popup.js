let allCards = [];

async function send(msg) {
  return new Promise((res) => chrome.runtime.sendMessage(msg, res));
}

async function loadCards() {
  const { cards } = await send({ type: "GET_CARDS" });
  allCards = cards || [];
  render();
}

function render() {
  const query = document.getElementById("search").value.toLowerCase();
  const filter = document.getElementById("filter-status").value;

  const filtered = allCards.filter((c) => {
    if (filter === "active" && c.mastered) return false;
    if (filter === "mastered" && !c.mastered) return false;
    if (query &&
      !c.word.toLowerCase().includes(query) &&
      !(c.transliteration || "").toLowerCase().includes(query) &&
      !c.definition.toLowerCase().includes(query)) return false;
    return true;
  });

  const activeCount = allCards.filter((c) => !c.mastered).length;
  document.getElementById("header-count").textContent =
    `${allCards.length} card${allCards.length !== 1 ? "s" : ""}`;

  const list = document.getElementById("card-list");
  const statusBar = document.getElementById("status-bar");

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty"><div class="icon">📚</div>${
      allCards.length === 0
        ? "No flashcards yet.<br>Words from your Preply lessons will appear here automatically,<br>or click <b>Scan History</b> to import past lessons."
        : "No cards match your search."
    }</div>`;
  } else {
    list.innerHTML = filtered
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((c) => cardHTML(c))
      .join("");

    list.querySelectorAll("[data-delete]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await send({ type: "DELETE_CARD", cardId: btn.dataset.delete });
        await loadCards();
      });
    });

    list.querySelectorAll("[data-toggle-master]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = allCards.find((c) => c.id === btn.dataset.toggleMaster);
        if (!card) return;
        await send({ type: "UPDATE_CARD", card: { ...card, mastered: !card.mastered } });
        await loadCards();
      });
    });
  }

  statusBar.textContent = `${activeCount} active · ${allCards.length - activeCount} mastered`;
}

function cardHTML(c) {
  const masteredIcon = c.mastered ? "⭐" : "☆";
  const accuracy = c.reviewCount > 0
    ? Math.round((c.correctCount / c.reviewCount) * 100) + "% accuracy"
    : "not reviewed";
  const translitLine = c.transliteration
    ? `<div class="card-translit">${escHtml(c.transliteration)}</div>`
    : "";
  return `
    <div class="card-item ${c.mastered ? "mastered" : ""}">
      <div class="card-body">
        <div class="card-word">${escHtml(c.word)}</div>
        ${translitLine}
        <div class="card-def">${escHtml(c.definition || "")}</div>
        <div class="card-meta">${escHtml(c.language)} · ${accuracy} · ${new Date(c.createdAt).toLocaleDateString()}</div>
      </div>
      <div class="card-actions">
        <button data-toggle-master="${c.id}" title="${c.mastered ? "Unmark mastered" : "Mark as mastered"}">${masteredIcon}</button>
        <button data-delete="${c.id}" title="Delete">🗑</button>
      </div>
    </div>`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Scan history ──────────────────────────────────────────────────────────────

function applyScanState({ pendingScan, scanRunning }) {
  const btn = document.getElementById("btn-scan");
  const cancel = document.getElementById("btn-cancel-scan");
  const bar = document.getElementById("status-bar");
  const active = pendingScan || scanRunning;
  if (scanRunning) {
    btn.textContent = "Scanning…";
    btn.classList.add("scanning");
    btn.disabled = true;
    bar.textContent = "Scanning chat history…";
  } else if (pendingScan) {
    btn.textContent = "Scan queued…";
    btn.classList.add("scanning");
    btn.disabled = true;
    bar.textContent = "Open your Preply chat to start";
  } else {
    btn.textContent = "Scan History";
    btn.classList.remove("scanning");
    btn.disabled = false;
  }
  cancel.style.display = active ? "block" : "none";
}

document.getElementById("btn-cancel-scan").addEventListener("click", async () => {
  await chrome.storage.local.set({ pendingScan: false, scanRunning: false });
  applyScanState({ pendingScan: false, scanRunning: false });
  document.getElementById("status-bar").textContent = "Scan cancelled";
});

// On every popup open, read stored state and reflect it immediately.
chrome.storage.local.get(["pendingScan", "scanRunning"], applyScanState);

document.getElementById("btn-scan").addEventListener("click", async () => {
  await send({ type: "TRIGGER_SCAN" });
  applyScanState({ pendingScan: true, scanRunning: false });
});

// React to storage changes while popup is open.
chrome.storage.onChanged.addListener((changes) => {
  if (changes.cards) loadCards();
  const needsRefresh = changes.pendingScan || changes.scanRunning || changes._scanDone;
  if (needsRefresh) {
    chrome.storage.local.get(["pendingScan", "scanRunning"], applyScanState);
    if (changes._scanDone) loadCards();
  }
});

// ── Other buttons ─────────────────────────────────────────────────────────────

document.getElementById("btn-review").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("flashcards.html") });
});

document.getElementById("btn-options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById("btn-add").addEventListener("click", async () => {
  const word = document.getElementById("input-word").value.trim();
  const def = document.getElementById("input-def").value.trim();
  if (!word) return;
  await send({ type: "ADD_CARD_MANUAL", word, definition: def });
  document.getElementById("input-word").value = "";
  document.getElementById("input-def").value = "";
  await loadCards();
});

document.getElementById("input-word").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("input-def").focus();
});
document.getElementById("input-def").addEventListener("keydown", async (e) => {
  if (e.key === "Enter") document.getElementById("btn-add").click();
});

document.getElementById("search").addEventListener("input", render);
document.getElementById("filter-status").addEventListener("change", render);

loadCards();
