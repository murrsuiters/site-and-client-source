// Stand-ins for what the Worker bundle never uses: the disk (gameserver
// modules read data/ and assets/ on the host's PC; on the site those come
// from D1/R2) and the full character builder. (jsdom, which rbx-reader's XML
// parser asks for, has a small replacement of its own: jsdom.js.)
const none = (name) => () => { throw new Error(`${name} is not available on the site`); };
export const readFileSync = none("readFileSync");
export const writeFileSync = none("writeFileSync");
export const renameSync = none("renameSync");
export const mkdirSync = () => {};
export const readdirSync = () => [];
export const statSync = none("statSync");
export const existsSync = () => false;
export const readFile = async () => { throw new Error("readFile is not available on the site"); };
// File handles (server/gameserver/place-reader.mjs reads big places in pieces, spill.mjs spills to disk).
export const openSync = none("openSync");
export const readSync = none("readSync");
export const writeSync = none("writeSync");
export const closeSync = none("closeSync");
export const fstatSync = none("fstatSync");
export const unlinkSync = none("unlinkSync");
export const makeLocalCharacter = none("makeLocalCharacter");
export default { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync, existsSync, readFile, openSync, readSync, writeSync, closeSync, fstatSync, unlinkSync };
// rbx-reader's attribute parser compiles a WebAssembly file from disk at
// load, which a Worker can't; attributes aren't needed here (BinaryParser
// reads them inside a try).
export const parse_attrs = () => new Map();
