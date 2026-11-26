// logout.js - tells the running server to log out of Workday so you can
// watch it log back in.
//
//   npm run logout           # Duo still remembers this device (password only)
//   npm run logout -- --duo  # also forget the device, so Duo sends a push

import path from "node:path";

try {
  process.loadEnvFile(path.join(import.meta.dirname, ".env"));
} catch {}

const port = Number(process.env.PORT) || 3737;
const forgetDevice = process.argv.includes("--duo");

try {
  const res = await fetch(`http://127.0.0.1:${port}/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ forgetDevice })
  });
  const body = await res.json();
  if (!res.ok) {
    console.error(`Server said: ${body.error}`);
    process.exit(1);
  }
  console.log(
    forgetDevice
      ? "Logged out and Duo device forgotten. Watch the server terminal - a Duo push and email should arrive shortly."
      : "Logged out. Watch the server terminal - it should log back in on its own."
  );
} catch {
  console.error(`Couldn't reach the server on port ${port}. Is "npm start" running?`);
  process.exit(1);
}
