// Downloads Roblox Studio for our engine build (0.748.0.7481526, the same version as the web client) from Roblox's CDN
// and unpacks it into the folder layout Studio expects. Every package is checked against the MD5 in Roblox's manifest.
//
//   node client/tools/get-studio.mjs [out-folder]      (default: server/vendor/studio-0.748.0.7481526)
//
// Needs about 600 MB to download and 1.2 GB unpacked. Packages already downloaded and correct are not fetched again.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { inflateRawSync } from "node:zlib";

const VERSION = "version-8d7a1009c17e4ff8"; // WindowsStudio64 0.748.0.7481526 (from MaximumADHD/Roblox-Client-Tracker)
const CDN = "https://setup.rbxcdn.com";
const out = process.argv[2] || join(process.cwd(), "vendor", "studio-0.748.0.7481526");
const zips = join(out, "_packages");

// where each package goes inside the Studio folder ("" = the folder itself)
const PLACES = {
  "RobloxStudio.zip": "", "Libraries.zip": "", "LibrariesQt5.zip": "", "redist.zip": "", "WebView2.zip": "",
  "ApplicationConfig.zip": "ApplicationConfig", "BuiltInPlugins.zip": "BuiltInPlugins",
  "BuiltInStandalonePlugins.zip": "BuiltInStandalonePlugins", "Plugins.zip": "Plugins", "StudioFonts.zip": "StudioFonts",
  "WebView2RuntimeInstaller.zip": "WebView2RuntimeInstaller",
  "content-avatar.zip": "content/avatar", "content-configs.zip": "content/configs", "content-fonts.zip": "content/fonts",
  "content-models.zip": "content/models", "content-qt_translations.zip": "content/qt_translations",
  "content-sky.zip": "content/sky", "content-sounds.zip": "content/sounds", "content-textures2.zip": "content/textures",
  "content-studio_svg_textures.zip": "content/studio_svg_textures", "content-api-docs.zip": "content/api_docs",
  "content-textures3.zip": "PlatformContent/pc/textures", "content-terrain.zip": "PlatformContent/pc/terrain",
  "content-platform-fonts.zip": "PlatformContent/pc/fonts",
  "content-platform-dictionaries.zip": "PlatformContent/pc/shared_compression_dictionaries",
  "shaders.zip": "shaders", "ssl.zip": "ssl",
  "extracontent-scripts.zip": "ExtraContent/scripts", "extracontent-luapackages.zip": "ExtraContent/LuaPackages",
  "extracontent-translations.zip": "ExtraContent/translations", "extracontent-models.zip": "ExtraContent/models",
  "extracontent-textures.zip": "ExtraContent/textures",
  "studiocontent-models.zip": "StudioContent/models", "studiocontent-textures.zip": "StudioContent/textures",
};

const md5 = (b) => createHash("md5").update(b).digest("hex");
const get = async (url) => {
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (tries >= 3) throw new Error(`${url}: ${e.message}`);
    }
  }
};

// minimal zip reader (stored and deflated entries); Roblox's zips use backslashes in names
function unzip(buf, dest) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let files = 0;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen).replace(/\\/g, "/").replace(/^\/+/, "");
    p += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith("/")) continue;
    const path = normalize(join(dest, name));
    if (!path.startsWith(normalize(dest))) throw new Error(`unsafe path in zip: ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
    if (!data) throw new Error(`${name}: compression method ${method}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    files++;
  }
  return files;
}

mkdirSync(zips, { recursive: true });
const manifest = (await get(`${CDN}/${VERSION}-rbxPkgManifest.txt`)).toString("utf8").split(/\r?\n/);
if (manifest[0] !== "v0") throw new Error("unexpected manifest");
let total = 0;
for (let i = 1; i + 3 < manifest.length; i += 4) {
  const [name, hash] = manifest.slice(i, i + 2);
  if (!(name in PLACES)) throw new Error(`${name}: no folder known for this package`);
  const file = join(zips, name);
  let data = existsSync(file) ? readFileSync(file) : null;
  if (!data || md5(data) !== hash) {
    process.stdout.write(`downloading ${name} ... `);
    data = await get(`${CDN}/${VERSION}-${name}`);
    if (md5(data) !== hash) throw new Error(`${name}: MD5 does not match the manifest`);
    writeFileSync(file, data);
    console.log(`${(data.length / 1e6).toFixed(1)} MB`);
  }
  total += unzip(data, join(out, PLACES[name]));
}
writeFileSync(join(out, "AppSettings.xml"),
  '<?xml version="1.0" encoding="UTF-8"?>\r\n<Settings>\r\n\t<ContentFolder>content</ContentFolder>\r\n\t<BaseUrl>http://www.roblox.com</BaseUrl>\r\n</Settings>\r\n');
console.log(`done: ${total} files in ${out} (RobloxStudioBeta.exe). The downloaded packages are kept in ${zips}.`);
