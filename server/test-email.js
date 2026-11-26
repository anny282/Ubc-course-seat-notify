// test-email.js - checks the SMTP settings in .env by sending one test email.
// Run: npm run test-email

import path from "node:path";
import nodemailer from "nodemailer";

try {
  process.loadEnvFile(path.join(import.meta.dirname, ".env"));
} catch {
  console.error("No .env file found.");
  process.exit(1);
}

const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, NOTIFY_TO } = process.env;
const port = Number(SMTP_PORT) || 465;
const t = nodemailer.createTransport({
  host: SMTP_HOST,
  port,
  secure: port === 465,
  auth: { user: SMTP_USER, pass: SMTP_PASS }
});

try {
  await t.verify();
  console.log(`✓ Gmail accepted the login for ${SMTP_USER}`);
  await t.sendMail({
    from: SMTP_USER,
    to: NOTIFY_TO || SMTP_USER,
    subject: "Course Seat Notifier test",
    text: "If you can read this, email alerts are working."
  });
  console.log(`✓ Test email sent to ${NOTIFY_TO || SMTP_USER} - check your inbox (and spam).`);
} catch (e) {
  console.error(`✗ ${e.message}`);
  if (/535|Username and Password not accepted/i.test(e.message)) {
    console.error(
      "\nGmail rejected SMTP_USER / SMTP_PASS. Make sure:\n" +
        "  - SMTP_PASS is an App Password (https://myaccount.google.com/apppasswords), not your normal password\n" +
        "  - the App Password was created while signed in as the SAME account as SMTP_USER\n" +
        "  - it hasn't been deleted (if unsure, delete it and create a new one)"
    );
  }
  process.exit(1);
}
