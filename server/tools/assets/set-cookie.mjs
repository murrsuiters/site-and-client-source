// Saves the Roblox alt's .ROBLOSECURITY cookie on this PC ("Set Cookie.bat"),
// so Setup.bat, the asset tools and item imports can download what needs a
// Roblox login without asking again.
//
//   node tools/assets/set-cookie.mjs            the value on the clipboard (or ROBLOX_COOKIE)
//   node tools/assets/set-cookie.mjs --remove   forget the saved one
//
// The cookie goes into roblox-cookie.txt in this folder (not in git), is
// checked with Roblox first and is never printed. Use an alt account: the
// cookie signs in as that account.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { COOKIE_FILE, checkCookie, clean, readClipboard } from "./cookie.mjs";

if (process.argv.includes("--remove")) {
  if (existsSync(COOKIE_FILE)) { rmSync(COOKIE_FILE); console.log("The saved cookie is removed from this PC."); }
  else console.log("No cookie is saved on this PC.");
  process.exit(0);
}
const cookie = clean(process.env.ROBLOX_COOKIE || readClipboard());
if (!cookie) {
  console.log("The clipboard is empty: copy the whole .ROBLOSECURITY value first.");
  process.exit(1);
}
if (!(await checkCookie(cookie))) {
  console.log("Nothing was saved.");
  process.exit(1);
}
writeFileSync(COOKIE_FILE, cookie + "\n", { mode: 0o600 });
console.log("Saved in roblox-cookie.txt in this folder. Keep that file private.");
