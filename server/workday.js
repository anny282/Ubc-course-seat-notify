// workday.js - owns the headless browser, fetches section JSON with its
// cookies, and logs back in via CWL when the Workday session has expired.
//
// A persistent browser profile (data/browser-profile) keeps Duo's
// "remember this device" cookie between runs, so most logins only need the
// username + password. When Duo does ask, we never try to get around it:
// the caller is told (so it can email you), and we wait for you to approve
// the push on your phone.

import path from "node:path";
import { chromium } from "playwright";

const DATA_DIR = path.join(import.meta.dirname, "data");
export const PROFILE_DIR = path.join(DATA_DIR, "browser-profile");

// CWL / Shibboleth field names vary between versions of the page, so try
// several. Pressing Enter in the password field submits the form.
const USERNAME_SELECTOR =
  'input[name="j_username"], input#username, input[name="username"], input[autocomplete="username"]';
const PASSWORD_SELECTOR = 'input[name="j_password"], input#password, input[type="password"]';

// Duo Universal Prompt (full-page) and the older iframe prompt.
const DUO_SEND_PUSH = /send( me a)? push/i;
const DUO_TRUST_DEVICE = /yes, this is my device|trust (this )?browser/i;

let context = null;

export async function getContext({ headless = process.env.HEADLESS !== "false" } = {}) {
  if (context) return context;
  context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless,
    viewport: { width: 1280, height: 900 }
  });
  context.on("close", () => {
    context = null;
  });
  return context;
}

export async function closeContext() {
  if (context) await context.close().catch(() => {});
  context = null;
}

// Ends the Workday/CWL session by deleting its cookies, so the next check
// has to log in again. Duo's "remember this device" cookies are kept unless
// forgetDevice is true - then Duo will ask for approval on the next login.
export async function logout({ forgetDevice = false } = {}) {
  const ctx = await getContext();
  const keep = forgetDevice ? [] : (await ctx.cookies()).filter((c) => c.domain.includes("duosecurity.com"));
  await ctx.clearCookies();
  if (keep.length) await ctx.addCookies(keep);
}

// Same request the extension makes: GET the section URL asking for JSON.
// Returns { status: "ok", data } | { status: "logged-out" } |
//         { status: "error", message }
export async function fetchSection(url) {
  const ctx = await getContext();
  let resp;
  try {
    resp = await ctx.request.get(url, {
      headers: { Accept: "application/json" },
      failOnStatusCode: false,
      timeout: 30000
    });
  } catch (e) {
    return { status: "error", message: `network error: ${e.message}` };
  }
  const contentType = resp.headers()["content-type"] || "";
  if (resp.status() === 401 || resp.status() === 403) return { status: "logged-out" };
  if (!resp.ok()) return { status: "error", message: `request failed: HTTP ${resp.status()}` };
  if (!contentType.includes("json")) return { status: "logged-out" };
  try {
    return { status: "ok", data: await resp.json() };
  } catch {
    return { status: "error", message: "couldn't parse JSON response" };
  }
}

async function isVisible(locator) {
  try {
    return await locator.first().isVisible();
  } catch {
    return false;
  }
}

function duoFrames(page) {
  return page.frames().filter((f) => f.url().includes("duosecurity.com"));
}

// Duo "Verified Push" shows a 3-6 digit code on the login screen that must
// be typed into Duo Mobile. The browser is headless, so read it off the page
// and pass it on to the user.
async function findDuoCode(frames) {
  for (const frame of frames) {
    const text = await frame
      .locator("body")
      .innerText({ timeout: 2000 })
      .catch(() => "");
    const match =
      /(?:enter|verification|verify|code)[^\d]{0,80}?\b(\d{3,6})\b/i.exec(text) || /^\s*(\d{3,6})\s*$/m.exec(text);
    if (match) return match[1];
  }
  return null;
}

async function clickIfVisible(frame, name) {
  const btn = frame.getByRole("button", { name });
  if (await isVisible(btn)) {
    await btn.first().click().catch(() => {});
    return true;
  }
  return false;
}

// Logs in so that `probeUrl` (any followed section) returns JSON again.
// onDuo({ code, screenshot }) is called once if Duo asks for approval:
// `code` is the Verified Push number (or null if none is shown) and
// `screenshot` a PNG Buffer of the Duo screen.
// Returns { ok: true } or { ok: false, reason: "bad-credentials" |
//   "duo-timeout" | "no-credentials" | "timeout" | "error", message? }
export async function login({ probeUrl, onDuo, duoWaitMs = 120000 }) {
  const username = process.env.CWL_USERNAME;
  const password = process.env.CWL_PASSWORD;

  const ctx = await getContext();
  const page = await ctx.newPage();
  let deadline = Date.now() + 60000;
  let submittedCredentials = false;
  let duoSeenAt = 0;
  let duoNotified = false;
  let pushRequested = false;

  const probe = async () => (await fetchSection(probeUrl)).status === "ok";

  try {
    await page.goto(process.env.WORKDAY_HOME || "https://wd10.myworkday.com/ubc/d/home.htmld", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });

    while (Date.now() < deadline) {
      await page.waitForTimeout(2000);
      const url = page.url();

      // Back on Workday - check whether the session actually works now.
      if (url.includes("myworkday.com") && duoFrames(page).length === 0) {
        if (!(await isVisible(page.locator(PASSWORD_SELECTOR))) && (await probe())) return { ok: true };
        continue;
      }

      // Duo is asking. Tell the user once, then wait for their approval.
      const frames = duoFrames(page);
      if (frames.length > 0) {
        if (!duoSeenAt) {
          duoSeenAt = Date.now();
          deadline = Date.now() + duoWaitMs;
        }
        for (const frame of frames) {
          // Only ever request one push per login attempt.
          if (!pushRequested && (await clickIfVisible(frame, DUO_SEND_PUSH))) pushRequested = true;
          // After approval, let Duo remember this browser so next time
          // only the password is needed.
          await clickIfVisible(frame, DUO_TRUST_DEVICE);
        }
        if (!duoNotified) {
          // Send as soon as a Verified Push code shows up; if none appears
          // within ~10s it's a plain push, so send without one.
          const code = await findDuoCode(frames);
          if (code || Date.now() - duoSeenAt > 10000) {
            duoNotified = true;
            const screenshot = await page.screenshot().catch(() => null);
            await onDuo?.({ code, screenshot });
          }
        }
        continue;
      }

      // CWL login form.
      if (await isVisible(page.locator(PASSWORD_SELECTOR))) {
        if (!username || !password) return { ok: false, reason: "no-credentials" };
        // Form is back after we already submitted -> credentials rejected.
        // Stop immediately so repeated attempts can't lock the account.
        if (submittedCredentials) return { ok: false, reason: "bad-credentials" };

        const userField = page.locator(USERNAME_SELECTOR).first();
        if (await isVisible(userField)) await userField.fill(username);
        const passField = page.locator(PASSWORD_SELECTOR).first();
        await passField.fill(password);
        const before = page.url();
        await passField.press("Enter");
        submittedCredentials = true;
        await page.waitForURL((u) => u.href !== before, { timeout: 20000 }).catch(() => {});
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        continue;
      }
    }

    return { ok: false, reason: duoSeenAt ? "duo-timeout" : "timeout", message: `stuck at ${page.url()}` };
  } catch (e) {
    return { ok: false, reason: "error", message: e.message };
  } finally {
    await page.close().catch(() => {});
  }
}
