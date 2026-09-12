// background.js
// Polls every followed section on a schedule by fetching its Workday detail
// endpoint directly (using existing browser session cookies) and reading
// wd:Unreserved_Seats_Available from the JSON response.

const ALARM_NAME = "seatCheck";

const SETTINGS_DEFAULTS = {
  enabled: false,
  checkIntervalMinutes: 10,
  emailjsServiceId: "",
  emailjsTemplateId: "",
  emailjsPublicKey: "",
  notifyEmail: "",
  lastLoginReminderAt: null
};

async function getGlobalSettings() {
  const stored = await chrome.storage.local.get(Object.keys(SETTINGS_DEFAULTS));
  return { ...SETTINGS_DEFAULTS, ...stored };
}

async function saveGlobalSettings(partial) {
  await chrome.storage.local.set(partial);
}

async function getFollowedSections() {
  const stored = await chrome.storage.local.get(["followedSections"]);
  return stored.followedSections || {};
}

async function saveFollowedSections(sections) {
  await chrome.storage.local.set({ followedSections: sections });
}

function cleanUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.origin + u.pathname;
  } catch (e) {
    return rawUrl;
  }
}

async function scheduleAlarm() {
  const settings = await getGlobalSettings();
  const sections = await getFollowedSections();
  await chrome.alarms.clear(ALARM_NAME);
  if (settings.enabled && Object.keys(sections).length > 0) {
    chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: Math.max(1, Number(settings.checkIntervalMinutes) || 10),
      delayInMinutes: 0.1
    });
  }
}

chrome.runtime.onInstalled.addListener(() => scheduleAlarm());
chrome.runtime.onStartup.addListener(() => scheduleAlarm());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "RESCHEDULE") {
    scheduleAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "RUN_CHECK_NOW") {
    runCheck().then((result) => sendResponse(result));
    return true;
  }
  if (message.type === "ADD_FOLLOWED_SECTION") {
    addFollowedSection(message).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "REMOVE_FOLLOWED_SECTION") {
    removeFollowedSection(message.url).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "GET_FOLLOWED_SECTIONS") {
    getFollowedSections().then((sections) => sendResponse({ sections }));
    return true;
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) runCheck();
});

async function addFollowedSection(message) {
  const url = cleanUrl(message.url);
  const sections = await getFollowedSections();
  const statusText = message.unreserved ? `Unreserved Seats Available: ${message.unreserved}` : null;
  sections[url] = {
    url,
    label: message.label || "Unnamed section",
    lastStatusText: statusText,
    lastCheckedAt: statusText ? new Date().toISOString() : null,
    lastSeatOpen: parseXofY(message.unreserved) ? parseXofY(message.unreserved).available > 0 : null,
    alreadyNotifiedForThisOpening: false,
    addedAt: new Date().toISOString()
  };
  await saveFollowedSections(sections);
  await scheduleAlarm();
}

async function removeFollowedSection(rawUrl) {
  const url = cleanUrl(rawUrl);
  const sections = await getFollowedSections();
  delete sections[url];
  await saveFollowedSections(sections);
  await scheduleAlarm();
}

function findByPropertyName(obj, propName) {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findByPropertyName(item, propName);
      if (found) return found;
    }
    return null;
  }
  if (obj.propertyName === propName) return obj;
  for (const key in obj) {
    const found = findByPropertyName(obj[key], propName);
    if (found) return found;
  }
  return null;
}

function parseXofY(value) {
  const match = /(\d+)\s*of\s*(\d+)/i.exec(value || "");
  if (!match) return null;
  return { available: parseInt(match[1], 10), total: parseInt(match[2], 10) };
}

async function runCheck() {
  const settings = await getGlobalSettings();
  if (!settings.enabled) return { ok: false, reason: "disabled" };

  const sections = await getFollowedSections();
  const urls = Object.keys(sections);
  if (urls.length === 0) return { ok: false, reason: "no-sections" };

  for (const url of urls) {
    const result = await checkOneSection(sections[url], settings);
    sections[url] = result.updatedSection;
    await saveFollowedSections(sections);

    if (result.loggedOut) {
      await maybeSendLoginReminder(settings);
      break; // session is invalid for every section - no point checking the rest
    }
  }

  return { ok: true };
}

async function checkOneSection(section, settings) {
  let resp;
  try {
    resp = await fetch(section.url, { credentials: "include", headers: { Accept: "application/json" } });
  } catch (e) {
    return {
      loggedOut: false,
      updatedSection: {
        ...section,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: `(network error: ${e.message})`
      }
    };
  }

  const contentType = resp.headers.get("content-type") || "";

  if (!resp.ok) {
    return {
      loggedOut: false,
      updatedSection: {
        ...section,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: `(request failed: HTTP ${resp.status})`
      }
    };
  }

  if (!contentType.includes("json")) {
    return {
      loggedOut: true,
      updatedSection: {
        ...section,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: "(logged out - Workday session expired)"
      }
    };
  }

  let data;
  try {
    data = await resp.json();
  } catch (e) {
    return {
      loggedOut: false,
      updatedSection: {
        ...section,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: "(couldn't parse JSON response)"
      }
    };
  }

  const unreservedField = findByPropertyName(data, "wd:Unreserved_Seats_Available");
  if (!unreservedField) {
    return {
      loggedOut: false,
      updatedSection: {
        ...section,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: "(couldn't find seat field - response structure may have changed)"
      }
    };
  }

  const parsed = parseXofY(unreservedField.value);
  const seatOpen = parsed ? parsed.available > 0 : null;
  const statusText = `Unreserved Seats Available: ${unreservedField.value}`;

  let alreadyNotified = section.alreadyNotifiedForThisOpening;
  if (seatOpen === true) {
    if (!alreadyNotified) {
      await notifyUser(section.label, statusText, settings);
      alreadyNotified = true;
    }
  } else {
    alreadyNotified = false; // re-arm for next opening
  }

  return {
    loggedOut: false,
    updatedSection: {
      ...section,
      lastCheckedAt: new Date().toISOString(),
      lastStatusText: statusText,
      lastSeatOpen: seatOpen,
      alreadyNotifiedForThisOpening: alreadyNotified
    }
  };
}

async function maybeSendLoginReminder(settings) {
  if (!settings.enabled) return;

  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title: "Workday logged you out - checks paused",
    message: "The extension has been turned off. Log back in, then re-enable it in the popup.",
    priority: 1
  });

  if (settings.emailjsServiceId && settings.emailjsTemplateId && settings.emailjsPublicKey && settings.notifyEmail) {
    try {
      const resp = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service_id: settings.emailjsServiceId,
          template_id: settings.emailjsTemplateId,
          user_id: settings.emailjsPublicKey,
          template_params: {
            to_email: settings.notifyEmail,
            status_text: "Workday session expired - checks have been PAUSED. Log back in and re-enable the extension in the popup to resume.",
            course_url: "",
            checked_at: new Date().toLocaleString()
          }
        })
      });
      if (!resp.ok) console.error("EmailJS reminder send failed:", resp.status, await resp.text());
    } catch (e) {
      console.error("EmailJS reminder request error:", e);
    }
  }

  await saveGlobalSettings({ enabled: false, lastLoginReminderAt: new Date().toISOString() });
  await scheduleAlarm();
}

async function notifyUser(label, statusText, settings) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title: `Seat open: ${label}`,
    message: statusText,
    priority: 2
  });

  if (settings.emailjsServiceId && settings.emailjsTemplateId && settings.emailjsPublicKey && settings.notifyEmail) {
    try {
      const resp = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service_id: settings.emailjsServiceId,
          template_id: settings.emailjsTemplateId,
          user_id: settings.emailjsPublicKey,
          template_params: {
            to_email: settings.notifyEmail,
            status_text: `${label}: ${statusText}`,
            course_url: "",
            checked_at: new Date().toLocaleString()
          }
        })
      });
      if (!resp.ok) console.error("EmailJS send failed:", resp.status, await resp.text());
    } catch (e) {
      console.error("EmailJS request error:", e);
    }
  }
}
