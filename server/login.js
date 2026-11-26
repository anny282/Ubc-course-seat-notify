// login.js - one-time manual login in a VISIBLE browser window.
//
// Run this once (with the server stopped): log in to Workday yourself and,
// when Duo asks, approve it and choose "Yes, this is my device" / "Remember
// me". That stores Duo's remember-this-device cookie in data/browser-profile,
// so the server's automatic logins usually only need your password.

import path from "node:path";
import readline from "node:readline/promises";
import { closeContext, getContext } from "./workday.js";

try {
  process.loadEnvFile(path.join(import.meta.dirname, ".env"));
} catch {}

const ctx = await getContext({ headless: false });
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto(process.env.WORKDAY_HOME || "https://wd10.myworkday.com/ubc/d/home.htmld");

console.log(
  "\nA browser window has opened.\n" +
    "1. Log in with your CWL username and password.\n" +
    '2. Approve Duo, and tick "Remember me" / click "Yes, this is my device" if offered.\n' +
    "3. Wait until the Workday home page loads.\n"
);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
await rl.question("Press Enter here when you see the Workday home page... ");
rl.close();
await closeContext();
console.log("Saved. You can now run: npm start");
