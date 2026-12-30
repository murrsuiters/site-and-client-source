// What an account may put on its profile (the public site's Worker and the
// host PC's own portal share these rules):
//   bio            up to 300 characters, plain text
//   age            required (the site holds every account on a screen until it says its age); a
//                  whole number from 16 to 99, and it can be changed but not removed
//   gender         optional; one of GENDERS (a fixed list: no free text on name tags)
//   preference     optional, 18 and over only (as free use): one of PREFERENCES (Top, Switch, Bottom), on the name tag in the game
//   friendsPublic  whether other people see the friends list on the profile
//                  (they do until the account turns it off)
//   freeUse        optional, 18 and over only (the site's Worker checks: age.js canFreeUse): the account accepts a sync request from any
//                  player at once, with a notification to kick them (GOATED(ECH): tools/server-scripts/rooms). Shown on the
//                  profile to other adults, and on the name tag in the game
export const BIO_MAX = 300;
export const PREFERENCES = ["Top", "Switch", "Bottom"];
export const AGE_MIN = 16, AGE_MAX = 99;
export const GENDERS = ["Male", "Female", "Non-binary", "Femboy", "Futa", "Other"]; // (Trans man, Trans woman and Genderfluid taken out 2026-12-10; an account that had one shows none)

/** { bio, age, friendsPublic } cleaned, or { error }. Only the fields given are returned. */
export function checkProfile(body) {
  const out = {};
  if (body?.bio !== undefined) {
    const bio = String(body.bio ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/\n{3,}/g, "\n\n").trim();
    if (bio.length > BIO_MAX) return { error: `A bio can be up to ${BIO_MAX} characters.` };
    out.bio = bio;
  }
  if (body?.age !== undefined) {
    if (body.age === null || body.age === "") return { error: "Your age can't be empty." };
    const age = Number(body.age);
    if (!Number.isInteger(age) || age < AGE_MIN || age > AGE_MAX) return { error: `Age is a whole number from ${AGE_MIN} to ${AGE_MAX}. This site is for people ${AGE_MIN} and over.` };
    out.age = age;
  }
  if (body?.gender !== undefined) {
    if (body.gender === null || body.gender === "") out.gender = null;
    else if (GENDERS.includes(String(body.gender))) out.gender = String(body.gender);
    else return { error: "Pick a gender from the list (or leave it empty)." };
  }
  if (body?.preference !== undefined) {
    if (body.preference === null || body.preference === "") out.preference = null;
    else if (PREFERENCES.includes(String(body.preference))) out.preference = String(body.preference);
    else return { error: "Pick Top, Switch or Bottom (or leave it empty)." };
  }
  if (body?.friendsPublic !== undefined) out.friendsPublic = Boolean(body.friendsPublic);
  if (body?.freeUse !== undefined) out.freeUse = Boolean(body.freeUse);
  return out;
}

/** What a profile shows of these fields. */
export const profileOf = (u) => ({ bio: u?.bio ?? "", age: u?.age ?? null, gender: GENDERS.includes(u?.gender) ? u.gender : null, friendsPublic: u?.friendsPublic !== false, freeUse: u?.freeUse === true,
  preference: PREFERENCES.includes(u?.preference) ? u.preference : null });

/** An account whose profile age is under 18: kept out of 18+ games and games with name tags. */
export const isMinor = (u) => Number.isInteger(Number(u?.age)) && u?.age !== null && u?.age !== "" && Number(u.age) < 18;
/** Whether the account has said its age (the site asks before anything else). */
export const hasAge = (u) => u?.age !== null && u?.age !== undefined && u?.age !== "" && Number.isInteger(Number(u.age));

/**
 * What a game's name tag shows of an account (games with tags on, player-tags client script):
 * its age, whatever it is (an under-18 age is shown too, in red: if one gets into an adult game
 * anyway, everyone can see it, and so can a moderator), its gender, and whether it has free use on (a join from the site
 * only passes it on for an adult: host.js).
 */
export function tagOf(u) {
  const age = Number(u?.age);
  // (the preference only for an adult profile: an under-18 age never shows one)
  return { age: Number.isInteger(age) && age >= AGE_MIN && age <= AGE_MAX ? age : null, gender: GENDERS.includes(u?.gender) ? u.gender : null, freeUse: u?.freeUse === true,
    preference: PREFERENCES.includes(u?.preference) && Number.isInteger(age) && age >= 18 ? u.preference : null,
    minutes: Number.isInteger(u?.minutes) && u.minutes > 0 && u.minutes < 1e8 ? u.minutes : null };
}

/** People matching a search: by username or display name; exact, then starts-with, then contains. */
export function searchPeople(people, query, limit = 20) {
  const q = String(query ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!q) return [];
  const scored = [];
  for (const p of people) {
    const name = String(p.name ?? "").toLowerCase(), display = String(p.displayName ?? "").toLowerCase();
    const score = name === q || display === q ? 0 : name.startsWith(q) || display.startsWith(q) ? 1 : name.includes(q) || display.includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, p]);
  }
  return scored.sort((a, b) => a[0] - b[0] || String(a[1].name).localeCompare(String(b[1].name))).slice(0, limit).map(([, p]) => p);
}

// ---- age safety: flags for the admin panel ----------------------------------------------------------------------------------------
/** Two synced players whose ages are further apart than this many years are taken out of the game and both accounts are flagged
 *  (tools/server-scripts/age-gap) when one of them is under 18: 19 and 16, or 20 and 17, but not 18 and 16, and never two adults. */
export const AGE_GAP_MAX = 2;
export function ageGapTooBig(a, b) {
  // (only when one of them is under 18: two adults may be any ages apart)
  return Number.isFinite(a) && Number.isFinite(b) && Math.min(a, b) < 18 && Math.abs(a - b) > AGE_GAP_MAX;
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15 };
const WORDS = Object.keys(NUMBER_WORDS).join("|");
/**
 * Ages under 16 a bio says, for the admin panel's flags: "i'm 15", "15yo", "15 y/o", "15f", "age: 14", "fourteen years old", and an age
 * written backwards (51 for 15, 41 for 14, 31 for 13, 21 for 12) the same way. [{ text, age, reversed }]; none when the bio says no age.
 * A flag is for somebody to look at, not a verdict: "21f" is flagged too, and so is any other 7 to 15 (or 21, 31, 41, 51) in the bio.
 */
export function bioAgeHits(bio) {
  const text = String(bio ?? "").toLowerCase().replace(/[​-‏⁠﻿]/g, "");
  const hits = [];
  const seen = new Set();
  const note = (raw, spelled, least = 1) => {
    const n = spelled ? NUMBER_WORDS[raw] : Number(raw);
    if (!Number.isInteger(n)) return;
    let age = null, reversed = false;
    if (n >= least && n <= 15) age = n;
    else if (!spelled && /^\d\d$/.test(raw)) {
      const r = Number(raw[1] + raw[0]);
      if (r >= 10 && r <= 15 && r !== n) { age = r; reversed = true; } // (20 backwards is 02: not an age)
    }
    if (age === null || seen.has(`${raw}`)) return;
    seen.add(`${raw}`);
    hits.push({ text: raw, age, reversed });
  };
  const run = (re, spelled = false, least = 1) => { for (const m of text.matchAll(re)) note(m[1], spelled, least); };
  run(/\b(?:i\s*'?\s*a?m|i\s+am|age[ds]?|turn(?:ing|ed)|just\s+turned)\s*[:\-]?\s*(\d{1,2})(?!\d)/g);
  run(/(?<!\d)(\d{1,2})\s*(?:yo|y\/o|y\.o\.?|yrs?|years?[\s-]*old)(?![a-z])/g);
  run(/(?<!\d)(\d{1,2})\s*(?:f|m|nb|girl|boy|female|male|fem|masc)(?![a-z])/g, false, 10); // ("5m" is not an age)
  run(/^\s*(\d{1,2})\s*$/g);
  // Whatever the words around it: any number from 10 to 15 in a bio, and 21 / 31 / 41 / 51 (read backwards: 12 to 15), is flagged ("i like the
  // number 15", "51 inches tall"). Numbers above 15 are not (16 is the site's lowest age).
  run(/(?<!\d)(\d{2})(?!\d)/g, false, 10);
  run(new RegExp(`\\b(eleven|twelve|thirteen|fourteen|fifteen)\\b`, "g"), true);
  // 7, 8 and 9 too (and the words), whatever is around them. (Smaller numbers only with an age word: "im 5", "6yo".)
  run(/(?<![\d.])([7-9])(?![\d])/g);
  run(new RegExp(`\\b(seven|eight|nine)\\b`, "g"), true);
  run(new RegExp(`\\b(${WORDS})\\s*(?:yo|y/o|years?[\\s-]*old|yrs?)(?![a-z])`, "g"), true);
  run(new RegExp(`\\b(?:i\\s*'?\\s*a?m|i\\s+am|age[ds]?)\\s*[:\\-]?\\s*(${WORDS})(?![a-z])`, "g"), true);
  return hits;
}
