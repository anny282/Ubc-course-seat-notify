// background.js

const ALARM_NAME = "seatCheck";
const TAB_TIMEOUT_MS = 25000;

let pendingTabId = null;
let pendingTimeout = null;

const DEFAULTS = {
  enabled: false,
  courseUrl: "",
  checkIntervalMinutes: 10,
  emailjsServiceId: "",
  emailjsTemplateId: "",
  emailjsPublicKey: "",
  notifyEmail: "",
  lastCheckedAt: null,
  lastStatusText: null,
  lastSeatOpen: null,
  alreadyNotifiedForThisOpening: false,
  lastLoginReminderAt: null
};

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

async function saveSettings(partial) {
  await chrome.storage.local.set(partial);
}

async function scheduleAlarm() {
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM_NAME);
  if (settings.enabled && settings.courseUrl) {
    chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: Math.max(1, Number(settings.checkIntervalMinutes) || 10),
      delayInMinutes: 0.1
    });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  scheduleAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  scheduleAlarm();
});

// Popup calls this after saving settings so the alarm picks up new interval/enabled state
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "RESCHEDULE") {
    scheduleAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "RUN_CHECK_NOW") {
    runCheck().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "SEAT_STATUS_RESULT") {
    handleStatusResult(message, sender);
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runCheck();
  }
});

async function runCheck() {
  const settings = await getSettings();
  if (!settings.enabled || !settings.courseUrl) return;

  // Close any stale pending tab from a previous run that never resolved
  if (pendingTabId !== null) {
    try {
      await chrome.tabs.remove(pendingTabId);
    } catch (e) {
      /* tab may already be gone */
    }
    pendingTabId = null;
  }
  if (pendingTimeout) {
    clearTimeout(pendingTimeout);
    pendingTimeout = null;
  }

  const tab = await chrome.tabs.create({ url: settings.courseUrl, active: false });
  pendingTabId = tab.id;

  pendingTimeout = setTimeout(async () => {
    if (pendingTabId !== null) {
      try {
        await chrome.tabs.remove(pendingTabId);
      } catch (e) {}
      pendingTabId = null;
      await saveSettings({
        lastCheckedAt: new Date().toISOString(),
        lastStatusText: "(no response - not logged in, or page timed out)"
      });
    }
  }, TAB_TIMEOUT_MS);
}

async function handleStatusResult(message, sender) {
  if (!sender.tab || sender.tab.id !== pendingTabId) return;

  if (pendingTimeout) {
    clearTimeout(pendingTimeout);
    pendingTimeout = null;
  }

  const tabIdToClose = pendingTabId;
  pendingTabId = null;

  const text = message.text;
  const settings = await getSettings();

  if (!text) {
    await saveSettings({
      lastCheckedAt: new Date().toISOString(),
      lastStatusText: message.loggedOut
        ? "(logged out - Workday session expired)"
        : "(couldn't read status - page may have changed)"
    });
    if (message.loggedOut) {
      await maybeSendLoginReminder(settings);
    }
    try { await chrome.tabs.remove(tabIdToClose); } catch (e) {}
    return;
  }

  const seatOpen = parseSeatOpen(text);

  await saveSettings({
    lastCheckedAt: new Date().toISOString(),
    lastStatusText: text
  });

  if (seatOpen === true) {
    if (!settings.alreadyNotifiedForThisOpening) {
      await notifyUser(text, settings);
      await saveSettings({ alreadyNotifiedForThisOpening: true, lastSeatOpen: true });
    } else {
      await saveSettings({ lastSeatOpen: true });
    }
  } else {
    // Section is closed/full again - re-arm so the next opening notifies again
    await saveSettings({ alreadyNotifiedForThisOpening: false, lastSeatOpen: false });
  }

  try { await chrome.tabs.remove(tabIdToClose); } catch (e) {}
}

function parseSeatOpen(text) {
  const capacityMatch = text.match(/Enrolled\/Capacity:\s*(\d+)\s*\/\s*(\d+)/i);
  let numericOpen = null;
  if (capacityMatch) {
    const enrolled = parseInt(capacityMatch[1], 10);
    const capacity = parseInt(capacityMatch[2], 10);
    numericOpen = enrolled < capacity;
  }

  const saysClosed = /\bClosed\b/i.test(text);
  const saysOpen = /\bOpen\b/i.test(text);

  if (numericOpen !== null) return numericOpen;
  if (saysOpen) return true;
  if (saysClosed) return false;
  return null; // unknown - don't notify
}

async function maybeSendLoginReminder(settings) {
  const REMINDER_COOLDOWN_MS = 60 * 60 * 1000; // once per hour
  const last = settings.lastLoginReminderAt ? new Date(settings.lastLoginReminderAt).getTime() : 0;
  if (Date.now() - last < REMINDER_COOLDOWN_MS) return;

  await saveSettings({ lastLoginReminderAt: new Date().toISOString() });

  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title: "Workday logged you out",
    message: "Log back in so seat checks can keep running.",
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
            status_text: "Workday session expired - please log back in so seat checks can resume.",
            course_url: settings.courseUrl,
            checked_at: new Date().toLocaleString()
          }
        })
      });
      if (!resp.ok) {
        const body = await resp.text();
        console.error("EmailJS reminder send failed:", resp.status, body);
      }
    } catch (e) {
      console.error("EmailJS reminder request error:", e);
    }
  }
}

async function notifyUser(statusText, settings) {
  // Local desktop notification (always fires, no setup needed)
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title: "Seat open!",
    message: statusText,
    priority: 2
  });

  // Email via EmailJS, if configured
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
            status_text: statusText,
            course_url: settings.courseUrl,
            checked_at: new Date().toLocaleString()
          }
        })
      });
      if (!resp.ok) {
        const body = await resp.text();
        console.error("EmailJS send failed:", resp.status, body);
      }
    } catch (e) {
      console.error("EmailJS request error:", e);
    }
  }
}
