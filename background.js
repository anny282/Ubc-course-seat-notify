// background.js
// Polls every followed section on a schedule by fetching its Workday detail
// endpoint directly (using existing browser session cookies) and reading
// wd:Unreserved_Seats_Available (and optionally wd:Reserved_Seats_Available)
// from the JSON response. Supports multiple email recipients, each with its
// own EmailJS service/template/key, and an optional separate template for
// login-timeout alerts vs seat-open alerts.

const ALARM_NAME = "seatCheck";

const SETTINGS_DEFAULTS = {
  enabled: false,
  checkIntervalMinutes: 10,
  lastLoginReminderAt: null
};

async function getGlobalSettings() {
  const stored = await chrome.storage.local.get([...Object.keys(SETTINGS_DEFAULTS), "emailConfigs"]);
  return { ...SETTINGS_DEFAULTS, ...stored, emailConfigs: stored.emailConfigs || [] };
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
  syncSectionsToBackend(sections);
}

// Optional Node backend (see server/README.md). Sends the followed list so
// the backend can poll on its own. Silently does nothing if it isn't running.
const BACKEND_URL = "http://127.0.0.1:3737";

async function syncSectionsToBackend(sections) {
  const slim = {};
  for (const [url, s] of Object.entries(sections || {})) {
    slim[url] = { label: s.label, includeReserved: !!s.includeReserved, includeWaitlist: !!s.includeWaitlist };
  }
  try {
    await fetch(`${BACKEND_URL}/sections`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sections: slim })
    });
  } catch (e) {
    // backend not running - that's fine
  }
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

chrome.runtime.onInstalled.addListener(() => {
  scheduleAlarm();
  getFollowedSections().then(syncSectionsToBackend);
});
chrome.runtime.onStartup.addListener(() => {
  scheduleAlarm();
  getFollowedSections().then(syncSectionsToBackend);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "RESCHEDULE") {
    scheduleAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "RUN_CHECK_NOW") {
    runCheck({ force: true }).then((result) => sendResponse(result));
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
  if (message.type === "SET_INCLUDE_RESERVED") {
    setIncludeReserved(message.url, message.includeReserved).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "SET_INCLUDE_WAITLIST") {
    setIncludeWaitlist(message.url, message.includeWaitlist).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "SYNC_BACKEND") {
    getFollowedSections()
      .then(syncSectionsToBackend)
      .then(() => sendResponse({ ok: true }));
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
  const statusText = message.unreserved
    ? `Unreserved Seats Available: ${message.unreserved}`
    : message.reserved
      ? `Reserved Seats Available: ${message.reserved}`
      : null;
  sections[url] = {
    url,
    label: message.label || "Unnamed section",
    ...parseSectionName(message.sectionName, message.term),
    includeReserved: !!message.includeReserved,
    includeWaitlist: !!message.includeWaitlist,
    lastStatusText: statusText,
    lastCheckedAt: statusText ? new Date().toISOString() : null,
    lastSeatOpen: parseXofY(message.unreserved) ? parseXofY(message.unreserved).available > 0 : null,
    alreadyNotifiedUnreserved: false,
    alreadyNotifiedReserved: false,
    alreadyNotifiedWaitlist: false,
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

async function setIncludeReserved(rawUrl, includeReserved) {
  const url = cleanUrl(rawUrl);
  const sections = await getFollowedSections();
  if (!sections[url]) return;
  sections[url].includeReserved = !!includeReserved;
  // Re-arm so a newly-enabled reserved check doesn't get silently suppressed
  // by a notified flag left over from before this was turned on.
  sections[url].alreadyNotifiedReserved = false;
  await saveFollowedSections(sections);
}

async function setIncludeWaitlist(rawUrl, includeWaitlist) {
  const url = cleanUrl(rawUrl);
  const sections = await getFollowedSections();
  if (!sections[url]) return;
  sections[url].includeWaitlist = !!includeWaitlist;
  sections[url].alreadyNotifiedWaitlist = false; // re-arm, same as reserved
  await saveFollowedSections(sections);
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

// "NURS_V 180-212 - Stress and Strategies..." -> { courseName: "NURS_V 180-212",
// courseTitle: "Stress and Strategies...", term }. Keep in sync with server/index.js.
function readSectionInfo(data) {
  const firstText = (f) => (f && Array.isArray(f.instances) && f.instances[0] ? f.instances[0].text : null);
  return parseSectionName(
    firstText(
      findByPropertyName(data, "wd:Course_Section__Singular_--IS") ||
        findByPropertyName(data, "wd:Course_Listing__Singular_--IS")
    ),
    firstText(findByPropertyName(data, "wd:Academic_Period__Singular_--IS"))
  );
}

function parseSectionName(full, term) {
  const out = term ? { term } : {};
  if (!full) return out;
  const m = /^(.*?\d{3}[A-Z]?(?:-\w+)?)\s+-\s+(.+)$/.exec(full.trim());
  return m ? { ...out, courseName: m[1], courseTitle: m[2] } : { ...out, courseName: full.trim() };
}

function parseXofY(value) {
  const match = /(\d+)\s*of\s*(\d+)/i.exec(value || "");
  if (!match) return null;
  return { available: parseInt(match[1], 10), total: parseInt(match[2], 10) };
}

function findAllByPropertyName(obj, pattern, out = []) {
  if (!obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    for (const item of obj) findAllByPropertyName(item, pattern, out);
    return out;
  }
  if (typeof obj.propertyName === "string" && pattern.test(obj.propertyName)) out.push(obj);
  for (const key in obj) findAllByPropertyName(obj[key], pattern, out);
  return out;
}

// Workday's waitlist field names aren't documented, so match loosely: either
// an "X of Y" availability field (like the seat fields) or a capacity field
// plus a how-many-are-on-it field. Returns null if the response has no
// waitlist fields at all; `available` is null if they couldn't be understood
// (the raw fields are then shown in `text` so the status line explains why).
// Keep in sync with readWaitlist() in server/index.js.
function readWaitlist(data) {
  const fields = findAllByPropertyName(data, /wait_?list/i).filter(
    (f) => typeof f.value === "string" || typeof f.value === "number"
  );
  if (fields.length === 0) return null;
  const num = (f) => {
    const m = /\d+/.exec(String(f?.value ?? ""));
    return m ? parseInt(m[0], 10) : null;
  };

  const xofy = fields.find((f) => /avail/i.test(f.propertyName) && parseXofY(String(f.value)));
  if (xofy) {
    const p = parseXofY(String(xofy.value));
    return { available: p.available, capacity: p.total, text: `${p.available} of ${p.total} spots open` };
  }

  const capField = fields.find((f) => /capacity|max|limit/i.test(f.propertyName));
  const countField = fields.find(
    (f) => f !== capField && /count|number|enrolled|students|total|size|on_wait/i.test(f.propertyName)
  );
  const capacity = num(capField);
  const count = num(countField);
  if (capacity !== null && count !== null) {
    return { available: Math.max(0, capacity - count), capacity, text: `${count} of ${capacity} on waitlist` };
  }
  return {
    available: null,
    capacity,
    text: `(unrecognised: ${fields.map((f) => `${f.propertyName.replace(/^wd:/, "")}=${f.value}`).join(", ")})`
  };
}

async function runCheck({ force = false } = {}) {
  const settings = await getGlobalSettings();
  if (!settings.enabled) return { ok: false, reason: "disabled" };

  const sections = await getFollowedSections();
  const urls = Object.keys(sections);
  if (urls.length === 0) return { ok: false, reason: "no-sections" };

  for (const url of urls) {
    const result = await checkOneSection(sections[url], settings, { force });
    sections[url] = result.updatedSection;
    await saveFollowedSections(sections);

    if (result.loggedOut) {
      await maybeSendLoginReminder(settings);
      break; // session is invalid for every section - no point checking the rest
    }
  }

  return { ok: true };
}

async function checkOneSection(section, settings, { force = false } = {}) {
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

  const info = readSectionInfo(data);
  const name = info.courseName || section.courseName || section.label;
  const unreservedField = findByPropertyName(data, "wd:Unreserved_Seats_Available");
  // Fully reserved sections have only the Reserved field.
  if (!unreservedField && !findByPropertyName(data, "wd:Reserved_Seats_Available")) {
    return {
      loggedOut: false,
      updatedSection: {
        ...section,
        ...info,
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: "(couldn't find seat field - response structure may have changed)"
      }
    };
  }

  const unreservedParsed = unreservedField ? parseXofY(unreservedField.value) : null;
  const unreservedOpen = unreservedParsed ? unreservedParsed.available > 0 : null;

  let reservedField = null;
  let reservedOpen = null;
  if (section.includeReserved || !unreservedField) {
    reservedField = findByPropertyName(data, "wd:Reserved_Seats_Available");
    const reservedParsed = reservedField ? parseXofY(reservedField.value) : null;
    reservedOpen = reservedParsed ? reservedParsed.available > 0 : null;
  }

  const waitlist = section.includeWaitlist ? readWaitlist(data) : null;
  const waitlistOpen = waitlist?.available == null ? null : waitlist.available > 0;

  const statusParts = [`Unreserved Seats Available: ${unreservedField ? unreservedField.value : "(none - all reserved)"}`];
  if (section.includeReserved || !unreservedField) {
    statusParts.push(
      reservedField ? `Reserved Seats Available: ${reservedField.value}` : "Reserved Seats Available: (field not found)"
    );
  }
  if (section.includeWaitlist) {
    statusParts.push(`Waitlist: ${waitlist ? waitlist.text : "(field not found)"}`);
  }
  const statusText = statusParts.join(" | ");

  let alreadyNotifiedUnreserved = section.alreadyNotifiedUnreserved;
  let alreadyNotifiedReserved = section.alreadyNotifiedReserved;
  let alreadyNotifiedWaitlist = section.alreadyNotifiedWaitlist;

  if (unreservedOpen === true) {
    if (!alreadyNotifiedUnreserved || force) {
      await notifyUser(name, `Unreserved seat open - ${unreservedField.value}`, settings);
      alreadyNotifiedUnreserved = true;
    }
  } else {
    alreadyNotifiedUnreserved = false; // re-arm for next opening
  }

  if (section.includeReserved) {
    if (reservedOpen === true) {
      if (!alreadyNotifiedReserved || force) {
        await notifyUser(name, `Reserved seat open - ${reservedField.value}`, settings);
        alreadyNotifiedReserved = true;
      }
    } else {
      alreadyNotifiedReserved = false;
    }
  }

  if (section.includeWaitlist) {
    if (waitlistOpen === true) {
      if (!alreadyNotifiedWaitlist || force) {
        await notifyUser(name, `Waitlist has room - ${waitlist.text}`, settings, { title: "Waitlist open" });
        alreadyNotifiedWaitlist = true;
      }
    } else {
      alreadyNotifiedWaitlist = false;
    }
  }

  return {
    loggedOut: false,
    updatedSection: {
      ...section,
      ...info,
      lastCheckedAt: new Date().toISOString(),
      lastStatusText: statusText,
      lastSeatOpen: unreservedOpen || reservedOpen === true,
      lastWaitlistOpen: waitlistOpen,
      alreadyNotifiedUnreserved,
      alreadyNotifiedReserved,
      alreadyNotifiedWaitlist
    }
  };
}

// config.emailjsLoginTemplateId is optional per recipient - falls back to
// their main emailjsTemplateId if not set, so timeout alerts can look
// different from seat-open alerts even when different people use different
// templates/accounts.
async function sendEmailViaConfig(config, templateParams, { isLoginReminder = false } = {}) {
  const templateId = isLoginReminder ? config.emailjsLoginTemplateId || config.emailjsTemplateId : config.emailjsTemplateId;
  if (!config.emailjsServiceId || !templateId || !config.emailjsPublicKey || !config.notifyEmail) return;
  try {
    const resp = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service_id: config.emailjsServiceId,
        template_id: templateId,
        user_id: config.emailjsPublicKey,
        template_params: { ...templateParams, to_email: config.notifyEmail }
      })
    });
    if (!resp.ok) console.error("EmailJS send failed:", config.notifyEmail, resp.status, await resp.text());
  } catch (e) {
    console.error("EmailJS request error:", config.notifyEmail, e);
  }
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

  const templateParams = {
    notification_type: "LOGIN_TIMEOUT",
    course_label: "",
    status_text: "Workday session expired - checks have been PAUSED. Log back in and re-enable the extension in the popup to resume.",
    course_url: "",
    checked_at: new Date().toLocaleString()
  };
  for (const config of settings.emailConfigs) {
    await sendEmailViaConfig(config, templateParams, { isLoginReminder: true });
  }

  await saveGlobalSettings({ enabled: false, lastLoginReminderAt: new Date().toISOString() });
  await scheduleAlarm();
}

async function notifyUser(label, statusText, settings, { title = "Seat open" } = {}) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title: `${title}: ${label}`,
    message: statusText,
    priority: 2
  });

  const templateParams = {
    notification_type: "SEAT_OPEN",
    course_label: label,
    status_text: `${label}: ${statusText}`,
    course_url: "",
    checked_at: new Date().toLocaleString()
  };
  for (const config of settings.emailConfigs) {
    await sendEmailViaConfig(config, templateParams, { isLoginReminder: false });
  }
}
