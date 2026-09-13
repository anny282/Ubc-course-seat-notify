const WORKDAY_URL = "https://wd10.myworkday.com/ubc/d/task/1422$5132.htmld";

function getEl(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// ── Settings (auto-saved on change) ──────────────────────────────────────────

async function loadSettings() {
  const stored = await chrome.storage.local.get(["enabled", "checkIntervalMinutes"]);
  getEl("enabled").checked = !!stored.enabled;
  getEl("checkIntervalMinutes").value = stored.checkIntervalMinutes || 10;
}

async function persistSettings() {
  await chrome.storage.local.set({
    enabled: getEl("enabled").checked,
    checkIntervalMinutes: parseInt(getEl("checkIntervalMinutes").value, 10) || 10
  });
  await chrome.runtime.sendMessage({ type: "RESCHEDULE" });
}

async function checkNow() {
  getEl("checkNow").textContent = "Checking...";
  await chrome.runtime.sendMessage({ type: "RUN_CHECK_NOW" });
  await renderSections();
  getEl("checkNow").textContent = "Check now";
}

function openWorkday() {
  chrome.tabs.create({ url: WORKDAY_URL });
}

// ── Email configs ─────────────────────────────────────────────────────────────

async function getEmailConfigs() {
  const stored = await chrome.storage.local.get(["emailConfigs"]);
  return stored.emailConfigs || [];
}

async function saveEmailConfigs(configs) {
  await chrome.storage.local.set({ emailConfigs: configs });
}

let editingEmailId = null;

function openEmailForm(config) {
  editingEmailId = config ? config.id : null;
  getEl("notifyEmail").value = config ? config.notifyEmail : "";
  getEl("emailjsServiceId").value = config ? config.emailjsServiceId : "";
  getEl("emailjsTemplateId").value = config ? config.emailjsTemplateId : "";
  getEl("emailjsLoginTemplateId").value = config ? config.emailjsLoginTemplateId || "" : "";
  getEl("emailjsPublicKey").value = config ? config.emailjsPublicKey : "";
  getEl("emailForm").classList.remove("hidden");
  getEl("notifyEmail").focus();
}

function closeEmailForm() {
  editingEmailId = null;
  getEl("emailForm").classList.add("hidden");
  getEl("notifyEmail").value = "";
  getEl("emailjsServiceId").value = "";
  getEl("emailjsTemplateId").value = "";
  getEl("emailjsLoginTemplateId").value = "";
  getEl("emailjsPublicKey").value = "";
}

async function saveEmail() {
  const notifyEmail = getEl("notifyEmail").value.trim();
  if (!notifyEmail) { getEl("notifyEmail").focus(); return; }

  const configs = await getEmailConfigs();
  const entry = {
    id: editingEmailId || String(Date.now()),
    notifyEmail,
    emailjsServiceId: getEl("emailjsServiceId").value.trim(),
    emailjsTemplateId: getEl("emailjsTemplateId").value.trim(),
    emailjsLoginTemplateId: getEl("emailjsLoginTemplateId").value.trim(),
    emailjsPublicKey: getEl("emailjsPublicKey").value.trim()
  };

  if (editingEmailId) {
    const idx = configs.findIndex((c) => c.id === editingEmailId);
    if (idx !== -1) configs[idx] = entry;
    else configs.push(entry);
  } else {
    configs.push(entry);
  }

  await saveEmailConfigs(configs);
  closeEmailForm();
  renderEmails();
}

async function deleteEmail(id) {
  const configs = await getEmailConfigs();
  await saveEmailConfigs(configs.filter((c) => c.id !== id));
  renderEmails();
}

async function renderEmails() {
  const configs = await getEmailConfigs();
  const container = getEl("emailList");

  if (configs.length === 0) {
    container.innerHTML = `<div class="email-empty">No email configured. Add one to get notified when a seat opens.</div>`;
    return;
  }

  container.innerHTML = configs
    .map((c) => {
      const serviceShort = c.emailjsServiceId ? `Service: ${escapeHtml(c.emailjsServiceId)}` : "No service ID";
      return `
        <div class="email-card" data-id="${escapeHtml(c.id)}">
          <div class="email-card-address">${escapeHtml(c.notifyEmail)}</div>
          <div class="email-card-meta">${serviceShort}</div>
          <div class="email-card-actions">
            <button class="edit-email-btn" data-id="${escapeHtml(c.id)}">Edit</button>
            <button class="delete-email-btn" data-id="${escapeHtml(c.id)}">Remove</button>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".edit-email-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const configs = await getEmailConfigs();
      const config = configs.find((c) => c.id === btn.dataset.id);
      if (config) openEmailForm(config);
    });
  });

  container.querySelectorAll(".delete-email-btn").forEach((btn) => {
    btn.addEventListener("click", () => deleteEmail(btn.dataset.id));
  });
}

// ── Followed sections ─────────────────────────────────────────────────────────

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
      const reservedChecked = s.includeReserved ? "checked" : "";
      return `
        <div class="section-card ${openClass}" data-url="${escapeHtml(s.url)}">
          <div class="section-label">${escapeHtml(s.label)}</div>
          <div class="section-status">${escapeHtml(status)}</div>
          <div class="section-meta">Checked: ${escapeHtml(checked)}</div>
          <label class="reserved-toggle">
            <input type="checkbox" class="reserved-checkbox" data-url="${escapeHtml(s.url)}" ${reservedChecked} />
            Also track reserved seats
          </label>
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

  container.querySelectorAll(".reserved-checkbox").forEach((cb) => {
    cb.addEventListener("change", async () => {
      await chrome.runtime.sendMessage({
        type: "SET_INCLUDE_RESERVED",
        url: cb.dataset.url,
        includeReserved: cb.checked
      });
    });
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await renderEmails();
  await renderSections();
});

getEl("enabled").addEventListener("change", persistSettings);
getEl("checkIntervalMinutes").addEventListener("change", persistSettings);
getEl("checkIntervalMinutes").addEventListener("input", persistSettings);
getEl("checkNow").addEventListener("click", checkNow);
getEl("openWorkday").addEventListener("click", openWorkday);
getEl("addEmailBtn").addEventListener("click", () => openEmailForm(null));
getEl("saveEmailBtn").addEventListener("click", saveEmail);
getEl("cancelEmailBtn").addEventListener("click", closeEmailForm);
