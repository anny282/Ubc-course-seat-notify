// content.js
// Listens for section-detail captures from fetch-hook.js and shows a small
// floating "Follow this section?" prompt. Confirming saves it to the
// persistent followed-sections list via the background script.

const PROMPT_ID = "course-notifier-follow-prompt";
let lastShownUrl = null;
let lastShownAt = 0;

function cleanUrl(rawUrl) {
  try {
    const u = new URL(rawUrl, window.location.href);
    return u.origin + u.pathname;
  } catch (e) {
    return rawUrl;
  }
}

function guessLabel() {
  const candidates = Array.from(
    document.querySelectorAll('[data-automation-id="compositeSubHeaderOne"], h1, h2, [role="heading"]')
  );
  const coursePattern = /[A-Z]{2,10}_?[A-Z]?\s*\d{3}[\s-][\w-]+/;
  for (const el of candidates) {
    const text = (el.textContent || "").trim();
    const match = text.match(coursePattern);
    if (match) return match[0];
  }
  return document.title || "Unnamed section";
}

// Same parsing as background.js / server/index.js.
function parseSectionName(full) {
  if (!full) return {};
  const m = /^(.*?\d{3}[A-Z]?(?:-\w+)?)\s+-\s+(.+)$/.exec(full.trim());
  return m ? { courseName: m[1], courseTitle: m[2] } : { courseName: full.trim() };
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function removePrompt() {
  const existing = document.getElementById(PROMPT_ID);
  if (existing) existing.remove();
}

async function showFollowPrompt(capture) {
  if (!chrome.runtime?.id) {
    console.warn("Course Seat Notifier: extension context is stale - refresh this tab.");
    return;
  }

  const url = cleanUrl(capture.url);

  // Avoid re-showing the same prompt repeatedly if the request refires
  const now = Date.now();
  if (url === lastShownUrl && now - lastShownAt < 4000) return;
  lastShownUrl = url;
  lastShownAt = now;

  const existingList = await chrome.storage.local.get(["followedSections"]);
  const sections = existingList.followedSections || {};
  const alreadyFollowing = !!sections[url];

  removePrompt();

  const box = document.createElement("div");
  box.id = PROMPT_ID;
  box.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    z-index: 999999;
    background: white;
    border: 1px solid #ccc;
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.2);
    padding: 14px;
    width: 280px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    color: #1a1a1a;
  `;

  if (alreadyFollowing) {
    box.innerHTML = `
      <div style="font-weight:600; margin-bottom:6px;">✓ Already following</div>
      <div style="color:#555; margin-bottom:10px;">${escapeHtml(sections[url].courseName || sections[url].label)}</div>
      <button id="cn-dismiss" style="width:100%; padding:6px 0; border:none; border-radius:4px; background:#eee; cursor:pointer;">Close</button>
    `;
    document.body.appendChild(box);
    document.getElementById("cn-dismiss").addEventListener("click", removePrompt);
    return;
  }

  // Course + section read from Workday's data, e.g. "NURS_V 180-212" and
  // "Stress and Strategies to Promote Well Being". Only if that's missing do
  // we fall back to guessing from the page and let the user edit it.
  const parsed = parseSectionName(capture.sectionName);
  const guessedLabel = parsed.courseName || guessLabel();
  const nameBlock = parsed.courseName
    ? `<div style="font-size:15px; font-weight:700; margin-bottom:8px;">${escapeHtml(parsed.courseName)}</div>`
    : `<input id="cn-label-input" type="text" value="${escapeHtml(guessedLabel).replace(/"/g, "&quot;")}"
      style="width:100%; box-sizing:border-box; padding:6px 8px; margin-bottom:6px; border:1px solid #ccc; border-radius:4px; font-size:12px;" />`;
  const statusLine = capture.unreserved
    ? `Unreserved seats: ${escapeHtml(capture.unreserved)}`
    : "Unreserved seats: none listed (all seats reserved)";
  const reservedLine = capture.reserved ? `Reserved seats: ${escapeHtml(capture.reserved)}` : "";
  const waitlistLine = capture.waitlist ? escapeHtml(capture.waitlist) : "";
  const infoLines = [statusLine, reservedLine, waitlistLine].filter(Boolean).join("<br/>");

  box.innerHTML = `
    <div style="font-weight:600; margin-bottom:6px;">Follow this section?</div>
    ${nameBlock}
    <div style="color:#555; margin-bottom:6px; font-size:12px;">${infoLines}</div>
    <label style="display:flex; align-items:center; gap:6px; margin-bottom:4px; font-size:12px; color:#333;">
      <input type="checkbox" id="cn-include-reserved" ${capture.unreserved ? "" : "checked"} />
      Also notify if a reserved seat opens
    </label>
    <label style="display:flex; align-items:center; gap:6px; margin-bottom:10px; font-size:12px; color:#333;">
      <input type="checkbox" id="cn-include-waitlist" />
      Also notify if the waitlist has room
    </label>
    <div style="display:flex; gap:8px;">
      <button id="cn-follow" style="flex:1; padding:7px 0; border:none; border-radius:4px; background:#2563eb; color:white; cursor:pointer;">Follow</button>
      <button id="cn-dismiss" style="flex:1; padding:7px 0; border:none; border-radius:4px; background:#eee; cursor:pointer;">Dismiss</button>
    </div>
  `;

  document.body.appendChild(box);

  document.getElementById("cn-dismiss").addEventListener("click", removePrompt);
  document.getElementById("cn-follow").addEventListener("click", async () => {
    const labelInput = document.getElementById("cn-label-input");
    const label = (labelInput && labelInput.value.trim()) || guessedLabel;
    const includeReserved = document.getElementById("cn-include-reserved").checked;
    const includeWaitlist = document.getElementById("cn-include-waitlist").checked;
    await chrome.runtime.sendMessage({
      type: "ADD_FOLLOWED_SECTION",
      url,
      label,
      sectionName: capture.sectionName,
      term: capture.term,
      includeReserved,
      includeWaitlist,
      unreserved: capture.unreserved,
      reserved: capture.reserved,
      capacity: capture.capacity
    });
    box.innerHTML = `<div style="font-weight:600;">✓ Now following ${escapeHtml(label)}</div>`;
    setTimeout(removePrompt, 2000);
  });
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== "course-notifier-hook") return;
  if (data.type === "SECTION_DETAIL_CAPTURED") {
    showFollowPrompt(data);
  }
});
