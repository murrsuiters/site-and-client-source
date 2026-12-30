// The site's own pages and code (website/app/): not static files, so a
// visitor who is signed out, or kept out by the coming soon screen, can't
// read them. The page (website/public/portal/portal.js) asks for them after sign-in.
//
//   GET /api/portal/app.js     the signed-in site's code
//   GET /api/portal/app.html   its pages' markup
//
// 401 without a session, 403 while the coming soon screen is up for the
// account (comingsoon.js). Early testers and the admin get them.
import { accountFor } from "./accounts.js";
import { hasAccess, isActive, settings } from "./comingsoon.js";
import { json } from "./http.js";
import APP_JS from "../app/app.client.js"; // as text (website/tools/build.mjs)
import APP_HTML from "../app/app.client.html";

const FILES = { "/api/portal/app.js": [APP_JS, "text/javascript; charset=utf-8"], "/api/portal/app.html": [APP_HTML, "text/html; charset=utf-8"] };

export async function handle(c) {
  const file = FILES[c.path];
  if (!file || c.method !== "GET") return null;
  const me = await accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  if (isActive(await settings(c.env)) && !hasAccess(me)) return json(403, { error: "Coming soon." });
  // Only this browser may keep it (private), for 2 minutes, then it is shown from the cache while a fresh copy is fetched in the
  // background (it was no-store: every visit downloaded 66 KB through the Worker, with a session lookup, before anything could show).
  return new Response(file[0], { headers: { "Content-Type": file[1], "Cache-Control": "private, max-age=120, stale-while-revalidate=3600", "Vary": "Cookie", "Cross-Origin-Resource-Policy": "same-origin" } });
}
