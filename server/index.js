// index.js - Course Seat Notifier backend.
//
// - Receives your followed-sections list from the Chrome extension
//   (PUT http://127.0.0.1:PORT/sections) and stores it in data/state.json.
// - Every CHECK_INTERVAL_MINUTES, fetches each section's Workday JSON with
//   its own headless browser session and emails you when a seat opens.
// - When the Workday session has expired, logs back in with your CWL
//   username/password. If Duo asks, you get an email and it waits for you
//   to approve the push. It is careful not to spam pushes or retry a wrong
//   password.

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { closeContext, fetchSection, login, logout } from "./workday.js";
import { sendAlert } from "./notify.js";

try {
  process.loadEnvFile(path.join(import.meta.dirname, ".env"));
} catch {
  console.warn("No .env file found - copy .env.example to .env and fill it in.");
}

const PORT = Number(process.env.PORT) || 3737;
const MIN_INTERVAL = 2; // be gentle with Workday
const MAX_INTERVAL = 1440;
const DEFAULT_INTERVAL_MIN = Math.max(MIN_INTERVAL, Number(process.env.CHECK_INTERVAL_MINUTES) || 10);
const DUO_WAIT_MS = (Number(process.env.DUO_WAIT_SECONDS) || 120) * 1000;
const DUO_RETRY_MS = (Number(process.env.DUO_RETRY_MINUTES) || 60) * 60000;

const DATA_DIR = path.join(import.meta.dirname, "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");

// ---------- state ----------

let state = { sections: {}, settings: {} };

async function loadState() {
  try {
    state = JSON.parse(await fs.readFile(STATE_FILE, "utf8"));
  } catch {
    state = {};
  }
  state.sections ||= {};
  state.settings ||= {};
}

// The popup can change the interval; that choice is saved in state.json and
// wins over CHECK_INTERVAL_MINUTES in .env.
function getIntervalMin() {
  return state.settings.intervalMinutes || DEFAULT_INTERVAL_MIN;
}

let timer = null;
function scheduleChecks() {
  clearInterval(timer);
  timer = setInterval(() => runCheck(), getIntervalMin() * 60000);
}

async function saveState() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

// Login throttling, kept in memory (reset on restart on purpose).
const loginGuard = {
  blocked: false, // wrong password / missing credentials - needs a human
  nextAttemptAt: 0, // back-off after an unapproved Duo push or failures
  failures: 0
};

// ---------- seat parsing (same logic as the extension) ----------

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
// courseTitle: "Stress and Strategies...", term }. Keep in sync with background.js.
function readSectionInfo(data) {
  const firstText = (f) => (f && Array.isArray(f.instances) && f.instances[0] ? f.instances[0].text : null);
  const full = firstText(
    findByPropertyName(data, "wd:Course_Section__Singular_--IS") ||
      findByPropertyName(data, "wd:Course_Listing__Singular_--IS")
  );
  const term = firstText(findByPropertyName(data, "wd:Academic_Period__Singular_--IS"));
  if (!full) return term ? { term } : {};
  const m = /^(.*?\d{3}[A-Z]?(?:-\w+)?)\s+-\s+(.+)$/.exec(full.trim());
  return m ? { courseName: m[1], courseTitle: m[2], term } : { courseName: full.trim(), term };
}

// Name used in logs and emails: the one read from Workday, else the label.
function nameOf(section) {
  return section.courseName || section.label;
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
// Keep in sync with readWaitlist() in ../background.js.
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

// ---------- login ----------

async function ensureLoggedIn(probeUrl) {
  if (loginGuard.blocked) return false;
  if (Date.now() < loginGuard.nextAttemptAt) {
    console.log(`[login] Backing off until ${new Date(loginGuard.nextAttemptAt).toLocaleTimeString()}`);
    return false;
  }

  console.log("[login] Workday session expired - logging in...");
  const result = await login({
    probeUrl,
    duoWaitMs: DUO_WAIT_MS,
    onDuo: ({ code, screenshot } = {}) =>
      sendAlert(
        code ? `Duo code ${code} - approve Course Seat Notifier` : "Approve Duo for Course Seat Notifier",
        `The seat checker needs to log back into Workday and Duo is asking for approval.\n\n` +
          (code
            ? `Open the Duo push on your phone and enter this code:\n\n    ${code}\n\n`
            : `Approve the push on your phone. (If Duo Mobile asks for a code, see the attached screenshot.)\n\n`) +
          `You have about ${Math.round(DUO_WAIT_MS / 1000)} seconds. The attached screenshot shows what the login screen looks like right now.`,
        { attachments: screenshot ? [{ filename: "duo-screen.png", content: screenshot }] : [] }
      )
  });

  if (result.ok) {
    console.log("[login] Logged in.");
    loginGuard.failures = 0;
    loginGuard.nextAttemptAt = 0;
    return true;
  }

  console.warn(`[login] Failed: ${result.reason}${result.message ? ` (${result.message})` : ""}`);
  loginGuard.failures += 1;

  if (result.reason === "bad-credentials" || result.reason === "no-credentials") {
    loginGuard.blocked = true;
    await sendAlert(
      "Course Seat Notifier: login failed - checks paused",
      result.reason === "bad-credentials"
        ? "CWL rejected the username/password in .env. Auto-login is paused so your account doesn't get locked. Fix .env and restart the server."
        : "CWL_USERNAME / CWL_PASSWORD are missing from .env. Add them and restart the server."
    );
  } else if (result.reason === "duo-timeout") {
    loginGuard.nextAttemptAt = Date.now() + DUO_RETRY_MS;
    await sendAlert(
      "Course Seat Notifier: Duo not approved - checks paused for now",
      `No Duo approval was received. The next login attempt (and Duo push) will be at ${new Date(
        loginGuard.nextAttemptAt
      ).toLocaleTimeString()}.`
    );
  } else if (loginGuard.failures >= 3) {
    loginGuard.nextAttemptAt = Date.now() + DUO_RETRY_MS;
    await sendAlert(
      "Course Seat Notifier: can't log in",
      `Login failed ${loginGuard.failures} times in a row (last reason: ${result.reason}${
        result.message ? `, ${result.message}` : ""
      }). Retrying at ${new Date(loginGuard.nextAttemptAt).toLocaleTimeString()}. ` +
        `Try "npm run login" or HEADLESS=false to see what's happening.`
    );
  }
  return false;
}

// ---------- checking ----------

let checking = false;

async function runCheck({ force = false } = {}) {
  if (checking) return { ok: false, reason: "already-running" };
  const urls = Object.keys(state.sections);
  if (urls.length === 0) return { ok: false, reason: "no-sections" };
  checking = true;
  try {
    for (const url of urls) {
      let r = await fetchSection(url);
      if (r.status === "logged-out") {
        if (await ensureLoggedIn(url)) r = await fetchSection(url);
      }
      if (r.status === "logged-out") {
        updateSection(url, { lastStatusText: "(logged out - waiting to log back in)" });
        break; // session is invalid for every section
      }
      if (r.status === "error") {
        updateSection(url, { lastStatusText: `(${r.message})` });
        continue;
      }
      await applyResult(url, r.data, { force });
    }
    return { ok: true };
  } finally {
    await saveState();
    checking = false;
  }
}

function updateSection(url, partial) {
  if (!state.sections[url]) return; // unfollowed mid-check
  state.sections[url] = { ...state.sections[url], ...partial, lastCheckedAt: new Date().toISOString() };
}

async function applyResult(url, data, { force }) {
  const section = state.sections[url];
  if (!section) return;
  const info = readSectionInfo(data);
  const name = info.courseName || nameOf(section);

  const unreservedField = findByPropertyName(data, "wd:Unreserved_Seats_Available");
  // Fully reserved sections have only the Reserved field.
  if (!unreservedField && !findByPropertyName(data, "wd:Reserved_Seats_Available")) {
    updateSection(url, { ...info, lastStatusText: "(couldn't find seat field - response structure may have changed)" });
    return;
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
  console.log(`[check] ${name}: ${statusText}`);

  let { alreadyNotifiedUnreserved, alreadyNotifiedReserved, alreadyNotifiedWaitlist } = section;

  if (unreservedOpen === true) {
    if (!alreadyNotifiedUnreserved || force) {
      await sendAlert(`Seat open: ${name}`, `${name}: Unreserved seat open - ${unreservedField.value}`);
      alreadyNotifiedUnreserved = true;
    }
  } else {
    alreadyNotifiedUnreserved = false; // re-arm for the next opening
  }

  if (section.includeReserved) {
    if (reservedOpen === true) {
      if (!alreadyNotifiedReserved || force) {
        await sendAlert(`Seat open: ${name}`, `${name}: Reserved seat open - ${reservedField.value}`);
        alreadyNotifiedReserved = true;
      }
    } else {
      alreadyNotifiedReserved = false;
    }
  }

  if (section.includeWaitlist) {
    if (waitlistOpen === true) {
      if (!alreadyNotifiedWaitlist || force) {
        await sendAlert(`Waitlist open: ${name}`, `${name}: Waitlist has room - ${waitlist.text}`);
        alreadyNotifiedWaitlist = true;
      }
    } else {
      alreadyNotifiedWaitlist = false;
    }
  }

  updateSection(url, {
    ...info,
    lastStatusText: statusText,
    lastSeatOpen: unreservedOpen === true || reservedOpen === true,
    lastWaitlistOpen: waitlistOpen,
    alreadyNotifiedUnreserved,
    alreadyNotifiedReserved,
    alreadyNotifiedWaitlist
  });
}

// ---------- sync API for the extension ----------

async function replaceSections(incoming) {
  const next = {};
  for (const [url, s] of Object.entries(incoming || {})) {
    if (typeof url !== "string" || !url.startsWith("https://wd10.myworkday.com/")) continue;
    const prev = state.sections[url] || {};
    next[url] = {
      alreadyNotifiedUnreserved: false,
      alreadyNotifiedReserved: false,
      alreadyNotifiedWaitlist: false,
      ...prev,
      url,
      label: String(s?.label || prev.label || "Unnamed section"),
      includeReserved: !!s?.includeReserved,
      includeWaitlist: !!s?.includeWaitlist,
      // Turning reserved/waitlist tracking on re-arms it (same as the extension).
      ...(s?.includeReserved && !prev.includeReserved ? { alreadyNotifiedReserved: false } : {}),
      ...(s?.includeWaitlist && !prev.includeWaitlist ? { alreadyNotifiedWaitlist: false } : {})
    };
  }
  state.sections = next;
  await saveState();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method === "GET" && req.url === "/status") {
      return send(200, {
        sections: state.sections,
        login: loginGuard,
        checking,
        intervalMinutes: getIntervalMin(),
        minIntervalMinutes: MIN_INTERVAL,
        emailTo: (process.env.NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean),
        emailConfigured: !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
      });
    }
    // Requiring a JSON content type stops random websites from posting here
    // (browsers can't send that cross-origin without a CORS preflight).
    const isJson = (req.headers["content-type"] || "").includes("application/json");
    if (req.method === "PUT" && req.url === "/sections" && isJson) {
      const body = await readJsonBody(req);
      await replaceSections(body.sections);
      return send(200, { ok: true, count: Object.keys(state.sections).length });
    }
    if (req.method === "POST" && req.url === "/settings" && isJson) {
      const body = await readJsonBody(req);
      const minutes = Math.round(Number(body.intervalMinutes));
      if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL || minutes > MAX_INTERVAL) {
        return send(400, { error: `intervalMinutes must be between ${MIN_INTERVAL} and ${MAX_INTERVAL}` });
      }
      state.settings.intervalMinutes = minutes;
      await saveState();
      scheduleChecks();
      console.log(`[settings] Now checking every ${minutes} min.`);
      return send(200, { ok: true, intervalMinutes: minutes });
    }
    // Testing aid: log out of Workday, then check right away so the server
    // goes through its normal re-login (and Duo, with forgetDevice).
    if (req.method === "POST" && req.url === "/logout" && isJson) {
      if (checking) return send(409, { error: "a check is running - try again in a moment" });
      const body = await readJsonBody(req);
      const forgetDevice = !!body.forgetDevice;
      await logout({ forgetDevice });
      // Clear any back-off/block so the login is attempted immediately.
      Object.assign(loginGuard, { blocked: false, nextAttemptAt: 0, failures: 0 });
      console.log(`[logout] Logged out of Workday${forgetDevice ? " and forgot this device in Duo" : ""}. Checking now...`);
      runCheck(); // not awaited: Duo may wait minutes for approval
      return send(200, { ok: true, forgetDevice });
    }
    if (req.method === "POST" && req.url === "/check" && isJson) {
      return send(200, await runCheck({ force: true }));
    }
    send(404, { error: "not found" });
  } catch (e) {
    send(400, { error: e.message });
  }
});

// ---------- start ----------

await loadState();
server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(
      `\nPort ${PORT} is already in use - the server is probably already running in another terminal.\n` +
        `Stop that one first (Ctrl + C in its terminal), or run:  kill $(lsof -ti tcp:${PORT})\n`
    );
  } else {
    console.error("Server error:", e.message);
  }
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Course Seat Notifier backend listening on http://127.0.0.1:${PORT}`);
  console.log(`Following ${Object.keys(state.sections).length} section(s); checking every ${getIntervalMin()} min.`);
});

runCheck();
scheduleChecks();

async function shutdown() {
  clearInterval(timer);
  server.close();
  await closeContext();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
