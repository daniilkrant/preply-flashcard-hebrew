async function send(msg) {
  return new Promise((res) => chrome.runtime.sendMessage(msg, res));
}

async function load() {
  const { settings } = await send({ type: "GET_SETTINGS" });
  document.getElementById("notifications-enabled").checked = settings.notificationsEnabled !== false;
  document.getElementById("interval-hours").value = settings.intervalHours || 3;
  document.getElementById("auto-detect").checked = settings.autoDetect !== false;
}

document.getElementById("save-btn").addEventListener("click", async () => {
  const settings = {
    notificationsEnabled: document.getElementById("notifications-enabled").checked,
    intervalHours: Math.max(1, Math.min(24, Number(document.getElementById("interval-hours").value) || 3)),
    autoDetect: document.getElementById("auto-detect").checked,
  };

  await send({ type: "SAVE_SETTINGS", settings });

  const status = document.getElementById("status");
  status.textContent = "Settings saved!";
  setTimeout(() => { status.textContent = ""; }, 2500);
});

document.getElementById("clear-btn").addEventListener("click", async () => {
  if (!confirm("Delete ALL flashcards? This cannot be undone.")) return;
  await chrome.storage.local.set({ cards: [] });
  chrome.action.setBadgeText({ text: "" });
  alert("All flashcards cleared.");
});

load();
