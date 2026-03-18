async function send(msg) {
  return new Promise((res) => chrome.runtime.sendMessage(msg, res));
}

let deck = [];
let currentIndex = 0;
let sessionCorrect = 0;
let sessionMastered = 0;
let isFlipped = false;

async function init() {
  const { cards } = await send({ type: "GET_CARDS" });
  // Only review non-mastered cards, shuffle them
  deck = (cards || []).filter((c) => !c.mastered);
  shuffle(deck);
  currentIndex = 0;
  sessionCorrect = 0;
  sessionMastered = 0;
  showCard();
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function showCard() {
  if (currentIndex >= deck.length) {
    showDone();
    return;
  }

  const card = deck[currentIndex];
  isFlipped = false;

  document.getElementById("front-word").textContent = card.word;
  document.getElementById("front-translit").textContent = card.transliteration || "";
  document.getElementById("front-lang").textContent = card.language !== "manual" ? `lang: ${card.language}` : "";
  document.getElementById("back-def").textContent = card.definition || "(no definition recorded)";
  document.getElementById("back-context").textContent = card.context ? `"${card.context}"` : "";

  // Snap back to front instantly (no animation) so the new card doesn't
  // appear mid-flip showing the back side.
  const cardEl = document.getElementById("card");
  cardEl.style.transition = "none";
  cardEl.classList.remove("flipped");
  cardEl.offsetHeight; // force reflow before re-enabling transition
  cardEl.style.transition = "";

  document.getElementById("answer-buttons").style.display = "none";
  document.getElementById("tap-hint").style.display = "block";

  updateProgress();
}

function flipCard() {
  if (isFlipped) return;
  isFlipped = true;
  document.getElementById("card").classList.add("flipped");
  document.getElementById("answer-buttons").style.display = "flex";
  document.getElementById("tap-hint").style.display = "none";
}

function updateProgress() {
  const total = deck.length;
  const done = currentIndex;
  document.getElementById("progress-text").textContent = `${done} / ${total}`;
  document.getElementById("progress-fill").style.width = total > 0 ? `${(done / total) * 100}%` : "0%";
}

async function recordAnswer(correct, mastered) {
  const card = deck[currentIndex];
  const updated = {
    ...card,
    reviewCount: card.reviewCount + 1,
    correctCount: card.correctCount + (correct ? 1 : 0),
    mastered: mastered,
    nextReview: new Date().toISOString(),
  };
  await send({ type: "UPDATE_CARD", card: updated });
  deck[currentIndex] = updated; // update local copy

  if (correct) sessionCorrect++;
  if (mastered) sessionMastered++;

  currentIndex++;
  showCard();
}

function showDone() {
  document.getElementById("scene").style.display = "none";
  document.getElementById("answer-buttons").style.display = "none";
  document.getElementById("tap-hint").style.display = "none";
  document.getElementById("progress-fill").style.width = "100%";
  document.getElementById("progress-text").textContent = `${deck.length} / ${deck.length}`;

  const doneScreen = document.getElementById("done-screen");
  doneScreen.style.display = "flex";

  document.getElementById("stat-reviewed").textContent = deck.length;
  document.getElementById("stat-correct").textContent = sessionCorrect;
  document.getElementById("stat-mastered").textContent = sessionMastered;

  const accuracy = deck.length > 0 ? Math.round((sessionCorrect / deck.length) * 100) : 0;
  document.getElementById("done-summary").textContent =
    `You reviewed ${deck.length} card${deck.length !== 1 ? "s" : ""} with ${accuracy}% accuracy. ` +
    (sessionMastered > 0 ? `${sessionMastered} word${sessionMastered !== 1 ? "s" : ""} marked as mastered!` : "Keep it up!");
}

// ── Event listeners ──────────────────────────────────────────────────────────

document.getElementById("scene").addEventListener("click", flipCard);

document.getElementById("btn-wrong").addEventListener("click", (e) => {
  e.stopPropagation();
  recordAnswer(false, false);
});

document.getElementById("btn-correct").addEventListener("click", (e) => {
  e.stopPropagation();
  recordAnswer(true, false);
});

document.getElementById("btn-master").addEventListener("click", (e) => {
  e.stopPropagation();
  recordAnswer(true, true);
});

document.getElementById("btn-restart").addEventListener("click", () => {
  document.getElementById("done-screen").style.display = "none";
  document.getElementById("scene").style.display = "block";
  init();
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (e.key === " " || e.key === "Enter") {
    if (!isFlipped) { flipCard(); return; }
  }
  if (!isFlipped) return;
  if (e.key === "ArrowLeft" || e.key === "1") recordAnswer(false, false);
  if (e.key === "ArrowRight" || e.key === "2") recordAnswer(true, false);
  if (e.key === "3") recordAnswer(true, true);
});

init();
