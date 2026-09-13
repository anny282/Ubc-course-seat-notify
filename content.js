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
      <div style="color:#555; margin-bottom:10px;">${sections[url].label}</div>
      <button id="cn-dismiss" style="width:100%; padding:6px 0; border:none; border-radius:4px; background:#eee; cursor:pointer;">Close</button>
    `;
    document.body.appendChild(box);
    document.getElementById("cn-dismiss").addEventListener("click", removePrompt);
    return;
  }

  const guessedLabel = guessLabel();
  const statusLine = capture.unreserved ? `Unreserved seats: ${capture.unreserved}` : "";
  const reservedLine = capture.reserved ? `Reserved seats: ${capture.reserved}` : "";

  box.innerHTML = `
    <div style="font-weight:600; margin-bottom:6px;">Track seat availability?</div>
    <input id="cn-label-input" type="text" value="${guessedLabel.replace(/"/g, "&quot;")}"
      style="width:100%; box-sizing:border-box; padding:6px 8px; margin-bottom:6px; border:1px solid #ccc; border-radius:4px; font-size:12px;" />
    <div style="color:#555; margin-bottom:6px; font-size:12px;">${statusLine}${reservedLine ? "<br/>" + reservedLine : ""}</div>
    <label style="display:flex; align-items:center; gap:6px; margin-bottom:10px; font-size:12px; color:#333;">
      <input type="checkbox" id="cn-include-reserved" />
      Also notify if a reserved seat opens
    </label>
    <div style="display:flex; gap:8px;">
      <button id="cn-follow" style="flex:1; padding:7px 0; border:none; border-radius:4px; background:#2563eb; color:white; cursor:pointer;">Follow</button>
      <button id="cn-dismiss" style="flex:1; padding:7px 0; border:none; border-radius:4px; background:#eee; cursor:pointer;">Dismiss</button>
    </div>
  `;

  document.body.appendChild(box);

  document.getElementById("cn-dismiss").addEventListener("click", removePrompt);
  document.getElementById("cn-follow").addEventListener("click", async () => {
    const label = document.getElementById("cn-label-input").value.trim() || guessedLabel;
    const includeReserved = document.getElementById("cn-include-reserved").checked;
    await chrome.runtime.sendMessage({
      type: "ADD_FOLLOWED_SECTION",
      url,
      label,
      includeReserved,
      unreserved: capture.unreserved,
      reserved: capture.reserved,
      capacity: capture.capacity
    });
    box.innerHTML = `<div style="font-weight:600;">✓ Now following ${label}</div>`;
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
