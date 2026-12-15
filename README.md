# UBC Course Seat Notifier

Get an email when a seat opens up in a UBC Workday course section, so you
don't have to keep refreshing Workday all day.

You "Follow" sections in a Chrome extension while browsing Workday
normally. A small program on your computer (the **server**) then checks
them on a schedule and emails you when an **unreserved** seat (or, if you
opt in per course, a **reserved** seat or a spot on the **waitlist**) opens
up.

> Unofficial project, not affiliated with UBC or Workday. Use at your own
> risk.

## Two ways to run it

| | **Extension + server** (recommended) | **Extension only** |
|---|---|---|
| Checks seats while Chrome is closed | Yes | No - Chrome must stay open |
| When Workday logs you out | Logs back in by itself (emails you if Duo needs approval) | Pauses and asks you to log back in |
| Email setup | Gmail App Password in `server/.env` | An EmailJS account |

When the server is running, the extension hands all checking and emailing
over to it, and the popup hides the EmailJS settings. You only need EmailJS
if you want to use the extension **without** the server.

## 1. Download

```bash
git clone https://github.com/anny282/Ubc-course-seat-notify.git
```

or click **Code -> Download ZIP** on GitHub and unzip it somewhere
permanent (Chrome loads the extension live from this folder, so don't
delete it).

## 2. Install the extension

1. Go to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the downloaded folder (the one with
   `manifest.json` in it).

## 3. Set up the server

You need [Node.js](https://nodejs.org) 21 or newer.

```bash
cd server
npm install
npm run setup          # downloads the browser the server uses
cp .env.example .env
```

Open `server/.env` and fill in:

- `CWL_USERNAME` / `CWL_PASSWORD` - your CWL login, used only when Workday
  has logged the server out.
- `SMTP_USER` / `SMTP_PASS` - the Gmail account that sends the alerts. Use
  a [Gmail App Password](https://myaccount.google.com/apppasswords), not
  your normal password.
- `NOTIFY_TO` - where alerts go (comma-separated for more than one).

`.env` stays on your computer and is ignored by Git - never share it or
commit it.

Then log in once by hand, so Duo remembers this device:

```bash
npm run login
```

A browser window opens. Log in, approve Duo, choose **"Yes, this is my
device"** / **"Remember me"**, and press Enter in the terminal once the
Workday home page shows.

Check that email works:

```bash
npm run test-email
```

## 4. Start the server

```bash
cd server
npm start
```

Keep this terminal open - the server only checks while it's running, and
stops if your Mac goes to sleep. Press **Ctrl + C** to stop it.

To keep a log of every check:

```bash
npm start 2>&1 | tee -a server.log
```

Open the extension popup - it should say the server is connected. You can
change the check interval there (minimum 2 minutes).

## 5. Follow a course section

1. Click **Open Workday** in the popup, search for a course, and click into
   the specific section you want.
2. A box appears in the bottom-right corner with a guessed label and the
   current seat count. Tick **"Also notify if a reserved seat opens"** if
   you're eligible for reserved seats, and **"Also notify if the waitlist
   has room"** to get an email when the section's waitlist isn't full.
3. Edit the label if you like and click **Follow**. The extension sends the
   list to the server automatically.

You can turn reserved-seat and waitlist tracking on or off later from each
section's card in the popup. To stop tracking a section, click **Unfollow**.

## How login and Duo work (server)

When Workday logs the server out, it signs in again with the CWL login in
`.env`:

- Usually Duo remembers the device, so only the password is needed.
- If Duo asks for approval, you get an email (with the code and a
  screenshot if Duo shows one) and the server waits 2 minutes for you to
  approve the push on your phone.
- If you don't approve it, the server waits 60 minutes before trying again,
  so you don't get a stream of pushes.
- If the password is rejected, it stops trying right away (so your account
  can't get locked) and emails you.

**To test the Duo flow**, with the server running, open a second terminal:

```bash
cd server
npm run logout -- --duo   # log out and make Duo forget this device
npm run logout            # log out only (should log back in with just the password)
```

More details and troubleshooting: [server/README.md](server/README.md).

## Optional: extension only (no server)

If you don't want to run the server, the extension can check and email by
itself while Chrome is open. Email then goes through
[EmailJS](https://www.emailjs.com), since an extension can't send email on
its own.

1. Create a free EmailJS account.
2. Under **Email Services**, connect an email account to get a
   **Service ID**.
3. Under **Email Templates**, create a template, for example:

   ```
   Subject: Seat open - {{course_label}}

   {{status_text}}
   Checked at: {{checked_at}}
   ```

   In the template's **Settings** tab, set **To Email** to `{{to_email}}` -
   otherwise EmailJS reports success but the email goes nowhere.

   Optionally make a second template for "Workday logged you out" alerts
   and put its ID in "EmailJS Template ID (login timeout)". Every email also
   includes `notification_type` (`SEAT_OPEN` or `LOGIN_TIMEOUT`).
4. Under **Account -> General**, copy your **Public Key**.
5. Under **Account -> Security**, turn off the allowed-origins restriction
   or add your extension's ID (shown on `chrome://extensions`).
6. In the popup, click **+ Add email** and fill in the address, Service ID,
   Template ID and Public Key. You can add several recipients.
7. Set the check interval and turn **Active** on.

In this mode, if Workday logs you out, the extension sends one reminder and
pauses. Log back in and turn **Active** on again - your followed list is
kept.

If you later start the server, turn the extension's **Active** switch off,
or you'll get two emails for every opening.

## Troubleshooting

- **The Follow box never appears** - click all the way into a section's
  detail view (not just the results list). Check DevTools -> Console for
  errors from `fetch-hook.js` or `content.js`.
- **Popup says "Server not running"** - run `npm start` in the `server`
  folder. If it says the port is in use, a server is already running in
  another terminal.
- **`(couldn't find seat field...)`** - Workday's response may have
  changed. Click into the section again and re-follow it.
- **Login keeps failing** - set `HEADLESS=false` in `server/.env` and
  restart to watch the browser, or run `npm run login` again (with the
  server stopped).
- **Email not arriving** - check spam / Promotions, and run
  `npm run test-email`. In extension-only mode, check EmailJS's Email
  History.

See [HOW_IT_WORKS.md](HOW_IT_WORKS.md) for how the extension finds the
seat data.
