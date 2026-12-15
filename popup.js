const WORKDAY_URL = "https://wd10.myworkday.com/ubc/d/task/1422$5132.htmld";
const BACKEND_URL = "http://127.0.0.1:3737"; // must match background.js + server/.env PORT

// Latest /status from the Node backend, or null if it isn't running.
let serverState = null;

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
  const btn = getEl("checkNow");
  btn.textContent = "Checking...";
  btn.disabled = true;
  try {
    if (serverState) {
      await fetch(`${BACKEND_URL}/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      await refreshServer();
    } else {
      await chrome.runtime.sendMessage({ type: "RUN_CHECK_NOW" });
    }
  } catch (e) {
    console.error("Check failed:", e);
  }
  await renderSections();
  btn.textContent = "Check now";
  btn.disabled = false;
}

// ── Node backend status ───────────────────────────────────────────────────────

async function fetchServerStatus() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const resp = await fetch(`${BACKEND_URL}/status`, { signal: controller.signal });
    return resp.ok ? await resp.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function setServerStatus(kind, text, detailHtml = "") {
  const box = getEl("serverStatus");
  box.className = `server-status ${kind}`;
  getEl("serverStatusText").textContent = text;
  getEl("serverStatusDetail").innerHTML = detailHtml;
}

async function refreshServer() {
  serverState = await fetchServerStatus();
  const connected = !!serverState;

  // While the server runs it does the checking and emailing, so the
  // extension's own switch and EmailJS setup aren't needed.
  getEl("extensionControls").classList.toggle("hidden-by-server", connected);
  getEl("emailSection").classList.toggle("hidden-by-server", connected);
  getEl("serverInterval").classList.toggle("hidden-by-server", !connected);
  const intervalInput = getEl("serverIntervalMinutes");
  if (connected && document.activeElement !== intervalInput) {
    intervalInput.value = serverState.intervalMinutes;
    intervalInput.min = serverState.minIntervalMinutes || 2;
  }

  if (!connected) {
    setServerStatus(
      "offline",
      "Server not running",
      `Run <code>npm start</code> in the <code>server</code> folder to check seats with Chrome closed. ` +
        `Until then, the extension's own checking below is used.`
    );
    return;
  }

  // Avoid double emails: turn off the extension's own polling.
  const { enabled } = await chrome.storage.local.get(["enabled"]);
  if (enabled) {
    await chrome.storage.local.set({ enabled: false });
    getEl("enabled").checked = false;
    await chrome.runtime.sendMessage({ type: "RESCHEDULE" });
  }

  const login = serverState.login || {};
  const count = Object.keys(serverState.sections || {}).length;
  const emailLine = serverState.emailConfigured
    ? `Emails go to ${escapeHtml((serverState.emailTo || []).join(", ") || "(NOTIFY_TO not set)")}`
    : `Email isn't set up - fill in the SMTP lines in <code>server/.env</code>`;
  const base = `Checking ${count} section${count === 1 ? "" : "s"}.<br/>${emailLine}`;

  if (login.blocked) {
    setServerStatus(
      "warning",
      "Server running - login paused",
      `CWL login failed. Check your username/password in <code>server/.env</code>, then restart the server.<br/>${base}`
    );
  } else if (login.nextAttemptAt && login.nextAttemptAt > Date.now()) {
    const at = new Date(login.nextAttemptAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    setServerStatus(
      "warning",
      "Server running - waiting to log in",
      `Workday logged out and Duo wasn't approved. Next try at ${escapeHtml(at)}.<br/>${base}`
    );
  } else if (!serverState.emailConfigured) {
    setServerStatus("warning", "Server connected", base);
  } else {
    setServerStatus("connected", "Server connected", base);
  }
}

function openWorkday() {
  chrome.tabs.create({ url: WORKDAY_URL });
}

async function saveServerInterval() {
  const input = getEl("serverIntervalMinutes");
  const note = getEl("serverIntervalSaved");
  const min = Number(input.min) || 2;
  const minutes = Math.round(Number(input.value));
  note.classList.remove("error");
  if (!Number.isFinite(minutes) || minutes < min || minutes > 1440) {
    note.textContent = `${min}–1440 only`;
    note.classList.add("error");
    return;
  }
  try {
    const resp = await fetch(`${BACKEND_URL}/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intervalMinutes: minutes })
    });
    if (!resp.ok) throw new Error((await resp.json()).error || `HTTP ${resp.status}`);
    input.value = minutes;
    note.textContent = "✓ Saved";
    setTimeout(() => (note.textContent = ""), 2000);
  } catch (e) {
    note.textContent = "Couldn't save - restart the server?";
    note.classList.add("error");
  }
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

  // Course name/title/term are read from Workday on every check; the server
  // has the freshest copy when it's running. Older entries fall back to the
  // label typed when they were followed.
  const nameOf = (s) => serverState?.sections?.[s.url]?.courseName || s.courseName || s.label || "";
  entries.sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }));

  container.innerHTML = entries
    .map((local) => {
      // Prefer the server's latest results when it's running.
      const remote = serverState?.sections?.[local.url];
      const s = remote
        ? {
            ...local,
            lastStatusText: remote.lastStatusText,
            lastCheckedAt: remote.lastCheckedAt,
            lastSeatOpen: remote.lastSeatOpen,
            lastWaitlistOpen: remote.lastWaitlistOpen
          }
        : local;
      const checked = s.lastCheckedAt ? new Date(s.lastCheckedAt).toLocaleString() : "never";
      const status = s.lastStatusText || "-";
      const openClass =
        s.lastSeatOpen === true ? "seat-open" : s.includeWaitlist && s.lastWaitlistOpen === true ? "waitlist-open" : "";
      const reservedChecked = s.includeReserved ? "checked" : "";
      const waitlistChecked = s.includeWaitlist ? "checked" : "";
      return `
        <div class="section-card ${openClass}" data-url="${escapeHtml(s.url)}">
          <div class="section-label">${escapeHtml(nameOf(s))}</div>
          <div class="section-status">${escapeHtml(status)}</div>
          <div class="section-meta">Checked: ${escapeHtml(checked)}</div>
          <label class="reserved-toggle">
            <input type="checkbox" class="reserved-checkbox" data-url="${escapeHtml(s.url)}" ${reservedChecked} />
            Also track reserved seats
          </label>
          <label class="reserved-toggle">
            <input type="checkbox" class="waitlist-checkbox" data-url="${escapeHtml(s.url)}" ${waitlistChecked} />
            Also track waitlist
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

  container.querySelectorAll(".waitlist-checkbox").forEach((cb) => {
    cb.addEventListener("change", async () => {
      await chrome.runtime.sendMessage({
        type: "SET_INCLUDE_WAITLIST",
        url: cb.dataset.url,
        includeWaitlist: cb.checked
      });
    });
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await renderEmails();
  // Make sure the server has the current followed list (e.g. if it was
  // started after courses were followed), then show its status.
  await chrome.runtime.sendMessage({ type: "SYNC_BACKEND" }).catch(() => {});
  await refreshServer();
  await renderSections();
});

getEl("enabled").addEventListener("change", persistSettings);
getEl("checkIntervalMinutes").addEventListener("change", persistSettings);
getEl("checkIntervalMinutes").addEventListener("input", persistSettings);
getEl("checkNow").addEventListener("click", checkNow);
getEl("serverIntervalMinutes").addEventListener("change", saveServerInterval);
getEl("openWorkday").addEventListener("click", openWorkday);
getEl("addEmailBtn").addEventListener("click", () => openEmailForm(null));
getEl("saveEmailBtn").addEventListener("click", saveEmail);
getEl("cancelEmailBtn").addEventListener("click", closeEmailForm);
