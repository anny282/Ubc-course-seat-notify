const SETTINGS_FIELDS = [
  "enabled",
  "checkIntervalMinutes",
  "notifyEmail",
  "emailjsServiceId",
  "emailjsTemplateId",
  "emailjsPublicKey"
];

function getEl(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_FIELDS);
  getEl("enabled").checked = !!stored.enabled;
  getEl("checkIntervalMinutes").value = stored.checkIntervalMinutes || 10;
  getEl("notifyEmail").value = stored.notifyEmail || "";
  getEl("emailjsServiceId").value = stored.emailjsServiceId || "";
  getEl("emailjsTemplateId").value = stored.emailjsTemplateId || "";
  getEl("emailjsPublicKey").value = stored.emailjsPublicKey || "";
}

async function saveSettings() {
  const values = {
    enabled: getEl("enabled").checked,
    checkIntervalMinutes: parseInt(getEl("checkIntervalMinutes").value, 10) || 10,
    notifyEmail: getEl("notifyEmail").value.trim(),
    emailjsServiceId: getEl("emailjsServiceId").value.trim(),
    emailjsTemplateId: getEl("emailjsTemplateId").value.trim(),
    emailjsPublicKey: getEl("emailjsPublicKey").value.trim()
  };
  await chrome.storage.local.set(values);
  await chrome.runtime.sendMessage({ type: "RESCHEDULE" });

  getEl("save").textContent = "Saved!";
  setTimeout(() => (getEl("save").textContent = "Save"), 1200);
}

async function checkNow() {
  getEl("checkNow").textContent = "Checking...";
  await chrome.runtime.sendMessage({ type: "RUN_CHECK_NOW" });
  await renderSections();
  getEl("checkNow").textContent = "Check now";
}

async function renderSections() {
  const { sections } = await chrome.runtime.sendMessage({ type: "GET_FOLLOWED_SECTIONS" });
  const container = getEl("sectionsList");
  const entries = Object.values(sections || {});

  if (entries.length === 0) {
    container.innerHTML = `<div class="empty-state">
      Nothing followed yet. Click into a course's detail page in Workday and
      use the "Follow" prompt that appears.
    </div>`;
    return;
  }

  entries.sort((a, b) => (a.label || "").localeCompare(b.label || ""));

  container.innerHTML = entries
    .map((s) => {
      const checked = s.lastCheckedAt ? new Date(s.lastCheckedAt).toLocaleString() : "never";
      const status = s.lastStatusText || "-";
      const openClass = s.lastSeatOpen === true ? "seat-open" : "";
      return `
        <div class="section-card ${openClass}" data-url="${escapeHtml(s.url)}">
          <div class="section-label">${escapeHtml(s.label)}</div>
          <div class="section-status">${escapeHtml(status)}</div>
          <div class="section-meta">Checked: ${escapeHtml(checked)}</div>
          <button class="unfollow-btn" data-url="${escapeHtml(s.url)}">Unfollow</button>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".unfollow-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await chrome.runtime.sendMessage({ type: "REMOVE_FOLLOWED_SECTION", url: btn.dataset.url });
      await renderSections();
    });
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await renderSections();
});
document.getElementById("save").addEventListener("click", saveSettings);
document.getElementById("checkNow").addEventListener("click", checkNow);
