const FIELDS = [
  "enabled",
  "courseUrl",
  "checkIntervalMinutes",
  "notifyEmail",
  "emailjsServiceId",
  "emailjsTemplateId",
  "emailjsPublicKey"
];

function getEl(id) {
  return document.getElementById(id);
}

async function load() {
  const stored = await chrome.storage.local.get([
    ...FIELDS,
    "lastCheckedAt",
    "lastStatusText"
  ]);

  getEl("enabled").checked = !!stored.enabled;
  getEl("courseUrl").value = stored.courseUrl || "";
  getEl("checkIntervalMinutes").value = stored.checkIntervalMinutes || 10;
  getEl("notifyEmail").value = stored.notifyEmail || "";
  getEl("emailjsServiceId").value = stored.emailjsServiceId || "";
  getEl("emailjsTemplateId").value = stored.emailjsTemplateId || "";
  getEl("emailjsPublicKey").value = stored.emailjsPublicKey || "";

  getEl("lastCheckedAt").textContent = stored.lastCheckedAt
    ? new Date(stored.lastCheckedAt).toLocaleString()
    : "never";
  getEl("lastStatusText").textContent = stored.lastStatusText || "-";
}

async function save() {
  const values = {
    enabled: getEl("enabled").checked,
    courseUrl: getEl("courseUrl").value.trim(),
    checkIntervalMinutes: parseInt(getEl("checkIntervalMinutes").value, 10) || 10,
    notifyEmail: getEl("notifyEmail").value.trim(),
    emailjsServiceId: getEl("emailjsServiceId").value.trim(),
    emailjsTemplateId: getEl("emailjsTemplateId").value.trim(),
    emailjsPublicKey: getEl("emailjsPublicKey").value.trim(),
    // Re-arm notifications whenever settings are saved
    alreadyNotifiedForThisOpening: false
  };

  await chrome.storage.local.set(values);
  await chrome.runtime.sendMessage({ type: "RESCHEDULE" });

  getEl("save").textContent = "Saved!";
  setTimeout(() => (getEl("save").textContent = "Save"), 1200);
}

async function checkNow() {
  getEl("checkNow").textContent = "Checking...";
  await chrome.runtime.sendMessage({ type: "RUN_CHECK_NOW" });
  setTimeout(async () => {
    await load();
    getEl("checkNow").textContent = "Check now";
  }, 6000);
}

document.addEventListener("DOMContentLoaded", load);
document.getElementById("save").addEventListener("click", save);
document.getElementById("checkNow").addEventListener("click", checkNow);
