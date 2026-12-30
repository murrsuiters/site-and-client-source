// three.js as this client needs it: bundled from its own source (node_modules/three/src), without what is never used here (VR, its own shadow maps,
// baked surroundings, the shaders of materials nobody asks for) and with a few hot spots made quicker. Nothing in node_modules is changed. Every
// change below says what it expects to find: after an update of three.js that has it otherwise, the build stops and says which.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../node_modules/three/src/", import.meta.url)), OURS = fileURLToPath(new URL("src/", import.meta.url));
const read = (path) => readFileSync(SRC + path, "utf8").replaceAll("\r\n", "\n").replace(/^\ufeff/, "");

/** What is left out, and what stands there instead: enough for the renderer to be made and to find it switched off. */
const GONE = {
  "renderers/webxr/WebXRManager.js": "export class WebXRManager { constructor() { this.enabled = this.isPresenting = this.cameraAutoUpdate = false; } addEventListener() {} removeEventListener() {} setAnimationLoop() {} dispose() {} hasDepthSensing() { return false; } getEnvironmentBlendMode() { return 'opaque'; } }",
  "renderers/webgl/WebGLShadowMap.js": "export class WebGLShadowMap { constructor() { this.enabled = this.needsUpdate = false; this.autoUpdate = true; this.type = 1; } render() {} dispose() {} }",
  "renderers/webgl/WebGLOutput.js": "export class WebGLOutput { constructor() { throw new Error('three.js: its own output pass is left out (client/experimental/three.mjs)'); } }",
  "renderers/shaders/DFGLUTData.js": "export function getDFGLUT() { return null; }",
  "extras/PMREMGenerator.js": "export class PMREMGenerator { constructor() { throw new Error('three.js: baked surroundings are left out (client/experimental/three.mjs)'); } }",
};

/** What the renderer may ask of those without their being switched on (looked at when it is built: something new there would fail in the middle of a picture). */
const ASKED = { xr: ["addEventListener", "cameraAutoUpdate", "dispose", "enabled", "getCamera", "getDepthSensingMesh", "getEnvironmentBlendMode", "hasDepthSensing", "isPresenting", "removeEventListener", "setAnimationLoop", "updateCamera"], shadowMap: ["autoUpdate", "enabled", "needsUpdate", "render", "type"] };
function asked() {
  const files = ["renderers/WebGLRenderer.js", ...readdirSync(`${SRC}renderers/webgl`).map((n) => `renderers/webgl/${n}`)].filter((n) => !GONE[n]).map(read).join("\n");
  for (const [what, known] of Object.entries(ASKED)) for (const [, name] of files.matchAll(new RegExp(`\\b${what}\\.(\\w+)`, "g"))) if (!known.includes(name)) throw new Error(`three.js has changed: it uses ${what}.${name}, which its stand-in may not have (client/experimental/three.mjs)`);
}

/** The shaders that are used: those of the materials here, and every piece that these or our own code include. A piece that is missing is an error when a material is made, not a wrong picture. */
const MATERIALS = ["meshbasic", "meshlambert"];
function shaders() {
  const has = new Set(readdirSync(`${SRC}renderers/shaders/ShaderChunk`).map((n) => n.replace(".glsl.js", ""))), keep = new Set();
  const look = (text) => { for (const [, name] of text.matchAll(/#include <(\w+)>/g)) if (has.has(name) && !keep.has(name)) { keep.add(name); look(read(`renderers/shaders/ShaderChunk/${name}.glsl.js`)); } };
  for (const m of MATERIALS) look(read(`renderers/shaders/ShaderLib/${m}.glsl.js`));
  // (and those the renderer takes by name, or has in shaders of its own)
  for (const f of readdirSync(`${SRC}renderers/webgl`)) { const n = `renderers/webgl/${f}`, text = GONE[n] ? "" : read(n); look(text); for (const [, name] of text.matchAll(/ShaderChunk *(?:\[ *['"]|\.)(\w+)/g)) look(`#include <${name}>`); }
  for (const f of readdirSync(OURS)) if (f.endsWith(".js")) look(readFileSync(OURS + f, "utf8"));
  const out = [...keep].map((n) => `import ${n} from './ShaderChunk/${n}.glsl.js';`);
  for (const m of MATERIALS) out.push(`import * as ${m} from './ShaderLib/${m}.glsl.js';`);
  return `${out.join("\n")}\nexport const ShaderChunk = { ${[...keep].join(", ")}, ${MATERIALS.map((m) => `${m}_vert: ${m}.vertex, ${m}_frag: ${m}.fragment`).join(", ")} };`;
}

/** [what is there, what is there instead] */
const QUICKER = {
  // The way from a thing to its vertex array: five lookups for every draw. The last one of each is kept with it, until any array is let go of.
  "renderers/webgl/WebGLBindingStates.js": [
    ["	function getBindingState( object, geometry, program, material ) {\n\n		const wireframe = ( material.wireframe === true );\n", `	let age = 0;
	const kept = new WeakMap();
	function getBindingState( object, geometry, program, material ) {

		const wireframe = ( material.wireframe === true );
		if ( object.isInstancedMesh !== true || wireframe ) return findBindingState( object, geometry, program, wireframe );
		let last = kept.get( object );
		if ( last === undefined ) kept.set( object, last = { age: - 1, geometry: null, programs: [], states: [] } );
		if ( last.age !== age || last.geometry !== geometry ) { last.age = age; last.geometry = geometry; last.programs.length = last.states.length = 0; }
		const at = last.programs.indexOf( program );
		if ( at >= 0 ) return last.states[ at ];
		const state = findBindingState( object, geometry, program, wireframe );
		last.programs.push( program ); last.states.push( state );
		return state;

	}

	function findBindingState( object, geometry, program, wireframe ) {
`],
    ["	function deleteVertexArrayObject( vao ) {\n", "	function deleteVertexArrayObject( vao ) {\n\n		age ++;\n"],
    // Whether what a thing is drawn from has changed: over a list, not over the names of an object.
    [`		const programAttributes = program.getAttributes();

		for ( const name in programAttributes ) {

			const programAttribute = programAttributes[ name ];

			if ( programAttribute.location >= 0 ) {

				const cachedAttribute = cachedAttributes[ name ];
				let geometryAttribute`, `		let names = used.get( program );
		if ( names === undefined ) { const all = program.getAttributes(); used.set( program, names = Object.keys( all ).filter( ( n ) => all[ n ].location >= 0 ) ); }

		for ( let n = 0; n < names.length; n ++ ) {

			const name = names[ n ];

			{

				const cachedAttribute = cachedAttributes[ name ];
				let geometryAttribute`],
    ["	function needsUpdate( object,", "	const used = new WeakMap();\n	function needsUpdate( object,"],
  ],
};

export const three = { name: "three", setup(b) {
  asked();
  b.onResolve({ filter: /^three$/ }, () => ({ path: `${SRC}Three.js`, sideEffects: false }));
  // (its notice is only in the files it has bundled itself)
  const notice = /\/\*\*\s+\* @license[\s\S]*?\*\//.exec(readFileSync(new URL("../../node_modules/three/build/three.core.js", import.meta.url), "utf8"))?.[0];
  if (!notice) throw new Error("three.js: its licence notice is not where it was (client/experimental/three.mjs)");
  b.onLoad({ filter: /[\\/]node_modules[\\/]three[\\/]src[\\/].*\.js$/ }, ({ path }) => {
    const name = path.slice(SRC.length).replaceAll("\\", "/");
    if (name === "Three.js") return { contents: `${notice}\n${read(name)}`, loader: "js" };
    if (GONE[name]) { read(name); return { contents: GONE[name], loader: "js" }; }
    if (name === "renderers/shaders/ShaderChunk.js") return { contents: shaders(), loader: "js", resolveDir: `${SRC}renderers/shaders` };
    if (!QUICKER[name]) return undefined;
    let text = read(name);
    for (const [was, now] of QUICKER[name]) { if (text.split(was).length !== 2) throw new Error(`three.js has changed: ${name} no longer has "${was.trim().slice(0, 80)}" once (client/experimental/three.mjs)`); text = text.replace(was, () => now); }
    return { contents: text, loader: "js" };
  });
} };
