// content.js
// Runs on the Workday course page. Waits for the status element to appear
// (Workday is a slow-loading SPA), then reports its text back to the
// background service worker.

const SELECTOR = '[data-automation-id="compositeSubHeaderOne"]';
const MAX_WAIT_MS = 15000;
const POLL_INTERVAL_MS = 500;

function looksLoggedOut() {
  // Heuristics: a password field on the page, or common sign-in wording,
  // usually means we landed on a login/SSO page instead of the course page.
  if (document.querySelector('input[type="password"]')) return true;

  const bodyText = (document.body && document.body.innerText || "").slice(0, 3000).toLowerCase();
  const signInHints = ["sign in", "log in", "campus wide login", "cwl", "duo mobile", "two-factor"];
  return signInHints.some((hint) => bodyText.includes(hint));
}

function findAndReport() {
  const start = Date.now();

  const tryFind = () => {
    const el = document.querySelector(SELECTOR);
    if (el && el.textContent && el.textContent.trim().length > 0) {
      chrome.runtime.sendMessage({
        type: "SEAT_STATUS_RESULT",
        text: el.textContent.trim(),
        loggedOut: false,
        url: window.location.href
      });
      return;
    }

    if (Date.now() - start > MAX_WAIT_MS) {
      // Element never showed up - probably not logged in, or the page
      // structure changed, or it landed on a login/redirect page.
      chrome.runtime.sendMessage({
        type: "SEAT_STATUS_RESULT",
        text: null,
        loggedOut: looksLoggedOut(),
        url: window.location.href
      });
      return;
    }

    setTimeout(tryFind, POLL_INTERVAL_MS);
  };

  tryFind();
}

findAndReport();
