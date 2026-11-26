# Course Seat Notifier – Node backend

Checks your followed sections even when Chrome is closed, and logs back in
to Workday by itself when the session expires.

- You still **follow** sections in the Chrome extension. The extension sends
  the list to this server automatically whenever it changes.
- When Workday logs the server out, it signs in again with your CWL
  username and password.
- If Duo asks for approval, you get an email and the server waits (2 min by
  default) for you to approve the push on your phone. It then clicks "Yes,
  this is my device" so Duo usually won't ask again for a while.
- If Duo isn't approved, it waits 60 min before trying again, so you don't
  get a stream of pushes. If the password is rejected, it stops trying at
  once so your account can't get locked, and emails you.

## Setup

```bash
cd server
npm install
npm run setup          # downloads the Chromium build Playwright uses
cp .env.example .env   # then fill in .env
```

In `.env`, fill in your CWL login and an email account to send alerts from.
For Gmail, use an [App Password](https://myaccount.google.com/apppasswords),
not your normal password.

## First run (once)

```bash
npm run login
```

A visible browser opens. Log in yourself, approve Duo, and pick "Remember
me" or "Yes, this is my device". Press Enter in the terminal when the
Workday home page shows. This saves Duo's remember-this-device cookie.

## Run it

```bash
npm start
```

1. Reload the extension at `chrome://extensions` once, so it picks up the
   new permission and sends your followed list to the server.
2. **Turn the extension's "Active" switch off**, or you'll get two emails
   for every opening.
3. The server must keep running. If your Mac sleeps, it stops checking.

Useful while it's running:

- `curl http://127.0.0.1:3737/status` – current seat status and login state
- `curl -X POST -H 'Content-Type: application/json' http://127.0.0.1:3737/check` – check now

## If login doesn't work

Set `HEADLESS=false` in `.env` and restart to watch the browser. If it gets
stuck on the CWL page, the form field names may differ from what
`workday.js` expects (`USERNAME_SELECTOR` / `PASSWORD_SELECTOR`).

## Notes

- Your password is stored in plain text in `server/.env`. Keep the server on
  your own computer and never share that file.
- `data/` holds the browser profile (cookies) and the followed list. Delete
  it to start fresh.
- Only one copy can use the browser profile at a time, so stop `npm start`
  before running `npm run login`.
