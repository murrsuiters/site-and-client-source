// Roblox's fonts, from the engine's own files: Enum.Font, the families and
// their weights, each file fetched when a text first needs it.
const ENUM = ["LegacyArial", "Arial", "Arial:700", "SourceSansPro", "SourceSansPro:700", "SourceSansPro:300", "SourceSansPro:400:1", "AccanthisADFStd", "Guru", "ComicNeueAngular", "Inconsolata", "HighwayGothic", "Zekton", "PressStart2P", "Balthazar", "RomanAntique", "SourceSansPro:600",
  "Montserrat", "Montserrat:500", "Montserrat:700", "Montserrat:900", "AmaticSC", "Bangers", "Creepster", "DenkOne", "Fondamento", "FredokaOne", "GrenzeGotisch", "IndieFlower", "JosefinSans", "Jura", "Kalam", "LuckiestGuy", "Merriweather", "Michroma", "Nunito", "Oswald", "PatrickHand", "PermanentMarker",
  "Roboto", "RobotoCondensed", "RobotoMono", "Sarpanch", "SpecialElite", "TitilliumWeb", "Ubuntu", "BuilderSans", "BuilderSans:500", "BuilderSans:700", "BuilderSans:800", "Arimo", "Arimo:700"];
export function fontOf(n) { const [name, weight = 400, style = 0] = (ENUM[n] ?? ENUM[0]).split(":"); return { family: `rbxasset://fonts/families/${name}.json`, weight: Number(weight), style: Number(style) }; }
export function enumOf(font) {
  const name = familyName(font.family), wanted = (e) => { const [n, w = 400, s = 0] = e.split(":"); return n === name && Number(w) === font.weight && Number(s) === font.style; };
  const at = ENUM.findIndex(wanted);
  return at < 0 ? 100 : at;
}
const ALIASES = { GothamSSm: "Montserrat", Gotham: "Montserrat", Arial: "Arimo", LegacyArial: "LegacyArimo", Bodoni: "AccanthisADFStd", Garamond: "Guru" };
const familyName = (url) => /([^/]+?)(\.json)?$/.exec(String(url || "LegacyArial"))[1];
const families = new Map(), faces = new Map();
let changed = () => {};
/** Called when a font has arrived: texts measured before then are measured again. */
export const onFont = (f) => { changed = f; };
const BASE = "/webclient/content/fonts/";

function family(name) {
  let f = families.get(name);
  if (!f) {
    f = { name, list: null };
    families.set(name, f);
    f.wait = fetch(`${BASE}families/${name}.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status)))).then((j) => { f.list = j.faces.map((e) => ({ weight: e.weight, style: e.style === "italic" ? 1 : 0, file: e.assetId.replace(/^rbxasset:\/\/fonts\//, "").replace(/^rbxassetid:\/\//, "/v1/asset?id=") })); }, () => { f.list = []; });
  }
  return f;
}
/** The CSS family for a Font ({ family, weight, style }), asking for its file the first time; and whether it is here. */
export function css(font) {
  const asked = familyName(font.family), name = ALIASES[asked] ?? asked, key = `${name}-${font.weight}-${font.style}`;
  let face = faces.get(key);
  if (!face) {
    face = { css: `"r-${key}", "r-emoji", "r-badge", system-ui, sans-serif`, ready: false };
    faces.set(key, face);
    const f = family(name);
    f.wait.then(async () => {
      const list = f.list.length ? f.list : [{ weight: 400, style: 0, file: "SourceSansPro-Regular.ttf" }];
      const near = [...list].sort((a, b) => (a.style !== font.style) - (b.style !== font.style) || Math.abs(a.weight - font.weight) - Math.abs(b.weight - font.weight));
      for (const [n, best] of near.entries()) { // (some weights are Roblox assets this site may not have)
        try { document.fonts.add(await new FontFace(`r-${key}`, `url(${/^(\/|https?:)/.test(best.file) ? best.file : BASE + best.file})`).load()); return; } catch (error) { if (n === near.length - 1) throw error; }
      }
    }).catch((error) => console.warn(`font ${key}: ${error.message}`)).finally(() => { face.ready = true; changed(face); });
  }
  return face;
}
const emoji = new FontFace("r-emoji", `url(${BASE}TwemojiMozilla.ttf)`, { unicodeRange: "U+203C-3299, U+1F000-1FAFF, U+FE0F, U+200D" });
document.fonts.add(emoji);
// Roblox's own characters: the verified badge.
document.fonts.add(new FontFace("r-badge", "url(/lite/badge.ttf)", { unicodeRange: "U+E000" }));
// The font of Roblox's own panels (index.html), fetched when they first need it.
for (const [weight, file] of [[400, "Regular"], [500, "Medium"], [700, "Bold"]]) document.fonts.add(new FontFace("Builder Sans", `url(${BASE}BuilderSans-${file}.otf)`, { weight: String(weight), display: "swap" }));
for (const [weight, file] of [[400, "Regular"], [700, "Bold"]]) document.fonts.add(new FontFace("Source Sans", `url(${BASE}SourceSansPro-${file}.ttf)`, { weight: String(weight), display: "swap" })); // its notices
