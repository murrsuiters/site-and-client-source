// The .ROBLOSECURITY cookie for downloads that need a login. Read from the
// ROBLOX_COOKIE environment variable, with --cookie-clipboard from the
// clipboard (Windows: a pasted cookie is often longer than cmd's `set /p`
// accepts, about 1000 characters, and gets cut off), or else from
// roblox-cookie.txt in the project folder ("Set Cookie.bat",
// tools/assets/set-cookie.mjs). Never printed: only its length and whether
// Roblox accepts it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where "Set Cookie.bat" keeps the cookie on this PC (not in git). */
export const COOKIE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "roblox-cookie.txt");

export function clean(value) {
  return String(value ?? "").trim().replace(/^["']|["']$/g, "").replace(/^\.ROBLOSECURITY=/i, "").replace(/;\s*$/, "").trim();
}

export function readClipboard() {
  try {
    if (process.platform === "win32") return execFileSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (process.platform === "darwin") return execFileSync("pbpaste", { encoding: "utf8" });
    return execFileSync("xclip", ["-o", "-selection", "clipboard"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch { return ""; }
}

/** The cookie value ("" for none); --cookie-clipboard in argv reads the clipboard. */
export function robloxCookie(argv = process.argv) {
  if (argv.includes("--cookie-clipboard")) {
    const value = clean(readClipboard());
    if (value) process.env.ROBLOX_COOKIE = value;
    else console.log("the clipboard is empty: copy the cookie value first");
  }
  if (clean(process.env.ROBLOX_COOKIE)) return clean(process.env.ROBLOX_COOKIE);
  try { return clean(readFileSync(COOKIE_FILE, "utf8")); } catch { return ""; }
}

/** Asks Roblox whether the cookie signs in; prints the answer, never the cookie. */
export async function checkCookie(cookie) {
  if (!cookie) return false;
  const looksRight = cookie.startsWith("_|WARNING");
  try {
    const response = await fetch("https://users.roblox.com/v1/users/authenticated", { headers: { Cookie: `.ROBLOSECURITY=${cookie}` } });
    if (response.ok) {
      const { id } = await response.json();
      console.log(`cookie accepted: signed in as user id ${id}`);
      return true;
    }
    console.log(`cookie REJECTED by Roblox (HTTP ${response.status}). It is ${cookie.length} characters long` +
      `${looksRight ? "" : " and does not start with _|WARNING"}; a full cookie is usually 900-1500.` +
      " Copy the whole value again (it may be cut off, or expired by logging out).");
  } catch (error) {
    console.log(`could not check the cookie: ${error.message}`);
  }
  return false;
}
