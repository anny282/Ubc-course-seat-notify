// fetch-hook.js
// Runs in the PAGE's own JS context (not the extension sandbox), injected
// via a "world": "MAIN" content script. Patches fetch and XMLHttpRequest to
// watch every response Workday's app receives. Whenever one contains a
// field with propertyName "wd:Unreserved_Seats_Available", that's an
// unambiguous fingerprint for "this is a course section detail load" -
// we grab the URL and seat numbers and hand them off to the extension's
// isolated-world content script via postMessage (page scripts can't call
// chrome.* APIs directly).

(function () {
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

  function reportIfSectionDetail(data, url) {
    const unreserved = findByPropertyName(data, "wd:Unreserved_Seats_Available");
    if (!unreserved) return;
    const reserved = findByPropertyName(data, "wd:Reserved_Seats_Available");
    const capacity = findByPropertyName(data, "wd:Section_Capacity");
    window.postMessage(
      {
        source: "course-notifier-hook",
        type: "SECTION_DETAIL_CAPTURED",
        url: url,
        unreserved: unreserved.value,
        reserved: reserved ? reserved.value : null,
        capacity: capacity ? capacity.value : null
      },
      "*"
    );
  }

  // --- fetch ---
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    return originalFetch.apply(this, args).then((response) => {
      try {
        response
          .clone()
          .json()
          .then((data) => reportIfSectionDetail(data, response.url))
          .catch(() => {});
      } catch (e) {}
      return response;
    });
  };

  // --- XMLHttpRequest (in case some requests use it instead of fetch) ---
  const OrigXHR = window.XMLHttpRequest;
  const origOpen = OrigXHR.prototype.open;
  const origSend = OrigXHR.prototype.send;

  OrigXHR.prototype.open = function (method, url, ...rest) {
    this.__cn_url = url;
    return origOpen.call(this, method, url, ...rest);
  };

  OrigXHR.prototype.send = function (...args) {
    this.addEventListener("load", function () {
      try {
        const data = JSON.parse(this.responseText);
        reportIfSectionDetail(data, this.responseURL || this.__cn_url);
      } catch (e) {}
    });
    return origSend.apply(this, args);
  };
})();
