// notify.js - sends alert emails via SMTP (e.g. Gmail with an App Password).
// If SMTP isn't configured, alerts are only printed to the console.

import nodemailer from "nodemailer";

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  const port = Number(SMTP_PORT) || 465;
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS }
  });
  return transporter;
}

// attachments: optional nodemailer attachments, e.g.
//   [{ filename: "duo.png", content: <Buffer> }]
export async function sendAlert(subject, text, { attachments } = {}) {
  console.log(`[alert] ${subject}\n        ${text.replace(/\n/g, "\n        ")}`);
  const t = getTransporter();
  const to = (process.env.NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!t || to.length === 0) {
    console.warn("[alert] SMTP / NOTIFY_TO not configured - email not sent.");
    return;
  }
  try {
    await t.sendMail({
      from: process.env.SMTP_USER,
      to: to.join(", "),
      subject,
      text: `${text}\n\nSent at ${new Date().toLocaleString()}`,
      ...(attachments?.length ? { attachments } : {})
    });
  } catch (e) {
    console.error("[alert] Email send failed:", e.message);
  }
}
