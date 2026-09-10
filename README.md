# UBC Course Seat Notifier

A Chrome extension that periodically checks a UBC Workday course page and
emails you (plus a desktop notification) when a seat opens up.

## How it works

- Every N minutes (you set the interval), it silently opens your saved
  course-search URL in a background tab, reads the
  `Lecture | Closed | ... | Enrolled/Capacity: 150/150` text, figures out
  if a seat is free, then closes the tab.
- If a seat is open, it fires a desktop notification and sends you an email.
- It won't spam you repeatedly for the same opening — it only re-notifies
  after the section closes again and then reopens.

## Important limitations (read this)

- **You must stay logged into Workday** in the Chrome profile you install
  this in. The extension rides on your existing login session — it can't
  log in for you. If UBC's SSO (CWL/Duo) logs you out or asks for 2FA
  again, the check will just come back empty until you log back in
  manually.
- Don't set the interval too low (under ~5 minutes) — it opens a real tab
  against UBC's server each time, and being too aggressive risks looking
  like unusual activity.
- The extension is watching one course/section URL. To track multiple
  sections you'd need multiple copies of this or an upgrade to support a
  list (let me know if you want that).

## 1. Install the extension (unpacked)

1. Unzip this folder somewhere permanent (don't delete it after — Chrome
   loads it live from disk).
2. Go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked**, and select this folder.
5. You should see "Course Seat Notifier" appear with the icon.

## 2. Set up EmailJS (for the email notification)

1. Go to https://www.emailjs.com and create a free account.
2. Under **Email Services**, connect an email account (e.g. Gmail) — this
   gives you a **Service ID**.
3. Under **Email Templates**, create a template. Use these variables in
   the template body, e.g.:

   ```
   Subject: A seat opened up!

   Status: {{status_text}}
   Course: {{course_url}}
   Checked at: {{checked_at}}
   ```

   Save it — you'll get a **Template ID**.
4. Under **Account → General**, copy your **Public Key**.
5. **Important:** EmailJS has an origin allowlist setting (Account →
   Security). Since this request comes from a `chrome-extension://` page,
   either turn off "allowed origins" restriction, or add your extension's
   ID (shown on the `chrome://extensions` page once loaded) to the
   allowlist.

## 3. Configure the extension

1. Click the extension icon in Chrome's toolbar.
2. Paste in:
   - **Course URL** — the exact Workday URL for the course/section page
     (the one you gave me:
     `https://wd10.myworkday.com/ubc/d/faceted-search2/c294/fs1/recover-current-state.htmld#mainContent`).
   - Your notify email address.
   - The EmailJS Service ID, Template ID, and Public Key from step 2.
   - How often to check (minutes).
3. Check **Enabled**.
4. Click **Save**.
5. Click **Check now** to test it immediately — after a few seconds,
   "Last status" should update with the text it read from the page. If it
   says it couldn't read the status, double check you're logged into
   Workday in that browser.

## Troubleshooting

- **"Couldn't read status"** → You're probably not logged in, or the
  saved URL doesn't land directly on that course's detail view. Try
  opening the URL manually and confirming the `Closed`/seat count text is
  visible without extra clicks.
- **No email arrives but desktop notification works** → Check the
  EmailJS dashboard's logs (Account → Email history) for the failed
  request, and double-check the origin allowlist mentioned above.
- **Workday's `data-automation-id` changes** → Workday sometimes changes
  these attributes after updates. If detection breaks, right-click the
  status text again → Inspect → Copy outerHTML, and send it to me so I
  can update the selector in `content.js`.
