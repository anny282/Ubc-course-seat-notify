# UBC Course Seat Notifier

A Chrome extension that lets you "Follow" any UBC Workday course section
while browsing normally, then checks its seat availability on a schedule
and emails one or more recipients (plus a desktop notification) when an
**unreserved** - or, if you opt in per-course, **reserved** - seat opens up.

## How it works

1. You browse Workday and click into a section's detail view like normal
   (search for a course, click a section title).
2. That click makes Workday's own app load detailed seat data behind the
   scenes. The extension watches for that specific request as it happens
   and, when it sees one, shows a small floating "Follow this section?"
   prompt in the corner of the page.
3. Click **Follow** (optionally editing the auto-detected label, and
   optionally checking "also track reserved seats") and it's saved to a
   persistent followed-sections list - no URLs to copy, no DevTools needed.
4. In the background, every N minutes (your chosen interval), the
   extension fetches each followed section's data directly - no tabs
   opening, no re-searching, no re-clicking. It just calls the same
   endpoint Workday itself uses, with your existing login session.
5. When a followed section's `wd:Unreserved_Seats_Available` (or, if
   enabled, `wd:Reserved_Seats_Available`) value goes above 0, every
   configured recipient gets a desktop notification and an email. It won't
   spam you for the same opening - only re-notifies after it fills back up
   and opens again.
6. If Workday logs you out, checks pause and every recipient gets a
   one-time reminder to log back in. Nothing needs re-following after
   that - the list only stores stable section URLs, not session data.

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
   Subject: Seat open - {{course_label}}

   {{status_text}}
   Checked at: {{checked_at}}
   ```

   Important: in the template's **Settings** tab, set the "To Email"
   field to `{{to_email}}` (or hardcode your address directly) - otherwise
   EmailJS reports success but the email goes nowhere.

   Optional but recommended: create a SECOND template just for login-timeout
   alerts, so it's immediately distinguishable from a seat-open email in
   your inbox, e.g.:

   ```
   Subject: Workday logged you out - checks paused

   {{status_text}}
   Checked at: {{checked_at}}
   ```

   Then paste that template's ID into "EmailJS Template ID (login timeout)"
   in the popup. If you leave that field blank, timeout alerts just reuse
   your main template - still functional, just with the same subject line
   as a seat-open email. Every email also carries a `notification_type`
   variable (`SEAT_OPEN` or `LOGIN_TIMEOUT`) if you'd rather handle both
   cases in one template with conditional text instead.
4. Under **Account -> General**, copy your **Public Key**.
5. Under **Account -> Security**, either disable the allowed-origins
   restriction, or add your extension's ID (shown on `chrome://extensions`)
   to the allowlist - requests come from a `chrome-extension://` origin.

## 3. Add one or more email recipients

The extension supports multiple recipients, each with their own EmailJS
account/service/templates - useful if you and a friend both want alerts,
or if you want a personal + a backup email.

1. Click the extension icon -> **"+ Add email"** under "Email
   notifications."
2. Fill in that recipient's notify address + their EmailJS Service ID,
   Template ID, Public Key (from step 2 above).
3. Optionally set a separate "login timeout" template ID for that same
   recipient - leave blank to just reuse their main template.
4. Click **Save email**. Repeat for additional recipients.
5. Each saved recipient shows as a card with **Edit**/**Remove** buttons.

Set your check interval and flip **Active** on at the top of the popup -
this is a single shared setting for all followed courses and all
recipients.

## 4. Follow a course section

1. Click **Open Workday** in the popup (or navigate there yourself), search
   for a course, and click into the specific section you want to track.
2. A floating box should appear in the bottom-right corner of the page
   within a second or two, showing a guessed label and the current
   unreserved-seat count. Check "Also notify if a reserved seat opens" if
   you're eligible for reserved seats in that section.
3. Edit the label if you want something clearer, then click **Follow**.
4. Repeat for as many sections as you want to track. They all show up in
   the extension popup under "Followed sections," each with its own
   reserved-seat toggle you can flip later without re-following.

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
