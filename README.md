# UBC Course Seat Notifier

A Chrome extension that lets you "Follow" any UBC Workday course section
while browsing normally, then checks its seat availability on a schedule
and emails you (plus a desktop notification) when an **unreserved** seat
opens up.

## How it works

1. You browse Workday and click into a section's detail view like normal
   (search for a course, click a section title).
2. That click makes Workday's own app load detailed seat data behind the
   scenes. The extension watches for that specific request as it happens
   and, when it sees one, shows a small floating "Follow this section?"
   prompt in the corner of the page.
3. Click **Follow** (optionally editing the auto-detected label first) and
   it's saved to a persistent followed-sections list - no URLs to copy,
   no DevTools needed.
4. In the background, every N minutes (your chosen interval), the
   extension fetches each followed section's data directly - no tabs
   opening, no re-searching, no re-clicking. It just calls the same
   endpoint Workday itself uses, with your existing login session.
5. When a followed section's `wd:Unreserved_Seats_Available` value goes
   above 0, you get a desktop notification and an email. It won't spam
   you for the same opening - only re-notifies after it fills back up and
   opens again.
6. If Workday logs you out, checks pause and you get a one-time reminder
   to log back in. Nothing needs re-following after that - the list only
   stores stable section URLs, not session data.

## 1. Install the extension (unpacked)

1. Unzip this folder somewhere permanent (don't delete it after - Chrome
   loads it live from disk).
2. Go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked**, and select this folder.

## 2. Set up EmailJS (for the email notification)

1. Go to https://www.emailjs.com and create a free account.
2. Under **Email Services**, connect an email account (e.g. Gmail) to get
   a **Service ID**.
3. Under **Email Templates**, create a template using variables like:

   ```
   Subject: A seat opened up!

   {{status_text}}
   Checked at: {{checked_at}}
   ```

   Important: in the template's **Settings** tab, set the "To Email"
   field to `{{to_email}}` (or hardcode your address directly) - otherwise
   EmailJS reports success but the email goes nowhere.
4. Under **Account -> General**, copy your **Public Key**.
5. Under **Account -> Security**, either disable the allowed-origins
   restriction, or add your extension's ID (shown on `chrome://extensions`)
   to the allowlist - requests come from a `chrome-extension://` origin.

## 3. Configure the extension

1. Click the extension icon -> fill in your notify email + EmailJS
   Service ID, Template ID, Public Key -> set check interval -> check
   **Enabled** -> **Save**.
2. Go follow some courses (see below).

## 4. Follow a course section

1. In Workday, search for a course and click into the specific section
   you want to track.
2. A floating box should appear in the bottom-right corner of the page
   within a second or two, showing a guessed label and the current
   unreserved-seat count.
3. Edit the label if you want something clearer, then click **Follow**.
4. Repeat for as many sections as you want to track. They all show up in
   the extension popup under "Followed sections."

To stop tracking one, open the popup and click **Unfollow** next to it.

## Login timeouts

Still depends on staying logged into Workday in that browser profile -
requests ride on your existing session cookies. If Workday logs you out
(idle timeout, or the ~60 minute hard session limit), the extension
detects this on the next check, sends a one-time reminder (desktop +
email) to log back in, and **pauses itself** so it doesn't keep silently
failing. Log back in, then re-enable it in the popup - your followed list
is untouched.

There's no way to auto-bypass this given UBC's CWL + Duo 2FA - by design,
2FA can't be automated.

## Troubleshooting

- **The Follow prompt never appears** - make sure you're clicking all the
  way into a section's detail view (not just hovering/expanding a row in
  the results list). Open DevTools -> Console and check for errors from
  `fetch-hook.js` or `content.js`.
- **`(couldn't find seat field...)`** for a followed section - Workday's
  response structure may have changed. Re-follow that section (click into
  it again to get a fresh capture) or let me know and I'll help debug.
- **`(logged out - Workday session expired)`** - log back into Workday,
  then re-enable the extension in the popup.
- **Email not arriving** - check spam/Promotions/Updates tabs in Gmail,
  and confirm the EmailJS template's "To Email" field is wired up (see
  setup step 2) and the EmailJS Email History shows a successful send.
