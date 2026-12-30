// Makes the web client's WASM memory growable.
//
//   node client/tools/growable-heap.mjs   (dev only: needs acorn)
//
// The client takes its memory as one block of FIntWasmMemoryPages
// (WasmPlayer.js) and was built without memory growth: its
// emscripten_resize_heap always fails and emscripten_get_heap_max is the
// current size. Windows counts a WASM block as used (committed) in full from
// the start, so a 1.5-2 GB block shows as 1.5-2 GB whatever the game uses.
// The module itself allows growth (its memory import: 256 MB to 4 GB,
// shared). This writes client/engine/webclient/WebClient.growable.js, the glue with:
//
//   - emscripten_resize_heap growing the memory (as Emscripten's does), up to
//     the cap WasmPlayer passes (wasmMemoryMax; server/gameserver/webclient-patch.mjs
//     starts the block small);
//   - emscripten_get_heap_max = that cap (as before the engine sees the whole
//     block as its limit, so its memory decisions don't change);
//   - every use of the heap views (HEAPU8 and the others, in the glue's
//     minified names) behind a check that rebuilds them when another thread
//     grew the memory: each thread (the page and the pthread workers) has its
//     own fixed-length views. This is what Emscripten's GROWABLE_HEAP_* do in
//     builds with threads and growth.
//
// Only references that resolve to the factory's own view variables are
// changed (a scope analysis: the minified code reuses short names for locals).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE = join(ROOT, "client", "engine", "webclient", "WebClient.js");
const OUT = join(ROOT, "client", "engine", "webclient", "WebClient.growable.js");

let src = readFileSync(SOURCE, "utf8");

// ---- the targeted changes (exact snippets of this build) ----------------------------
const replaceOnce = (from, to, why) => {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + 1) >= 0) throw new Error(`${why}: the snippet occurs ${at < 0 ? "nowhere" : "more than once"}; is this another build?`);
  src = src.slice(0, at) + to + src.slice(at + from.length);
};
// The heap's cap: the main thread gets it from the module options, workers with the memory.
replaceOnce("if(f.wasmMemory)De=f.wasmMemory;", "if(f.wasmMemory)De=f.wasmMemory,Hmax=f.wasmMemoryMax||0;", "main thread memory");
replaceOnce("De=n.wasmMemory,mn(),xe=n.wasmModule", "De=n.wasmMemory,Hmax=n.wasmMemoryMax||0,mn(),xe=n.wasmModule", "worker memory");
replaceOnce("e.postMessage({cmd:1,handlers:n,wasmMemory:De,wasmModule:xe})", "e.postMessage({cmd:1,handlers:n,wasmMemory:De,wasmModule:xe,wasmMemoryMax:Hmax})", "worker load message");
// emscripten_get_heap_max: the cap (it was the current size).
replaceOnce("var Us=()=>W.length;", "var Us=()=>Hmax||De.buffer.byteLength;", "heap max");
// emscripten_resize_heap: grow, as Emscripten's does (20% more or the request
// plus 96 MB, smaller steps if that fails), up to the cap. Another thread may
// have grown it meanwhile.
replaceOnce("function Hs(e){e>>>=0;var r=W.length;return!1}",
  "function Hs(e){e>>>=0;var r=De.buffer.byteLength;if(e<=r)return mn(),!0;var a=Us();if(e>a)return!1;" +
  "for(var c=1;c<=4;c*=2){var o=Math.min(r*(1+.2/c),e+100663296),n=Math.min(a,Math.ceil(Math.max(e,o)/65536)*65536),d=n-De.buffer.byteLength;" +
  "if(d<=0)return mn(),!0;try{De.grow(Math.ceil(d/65536));mn();console.log(\"[heap] grown to \"+(De.buffer.byteLength/1048576|0)+\" MB of \"+(a/1048576|0));return!0}catch(t){}}" +
  "console.warn(\"[heap] could not grow to \"+(e/1048576|0)+\" MB of \"+(a/1048576|0));return!1}", "resize heap");

// ---- the view checks -------------------------------------------------------------------
const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "script", ranges: false });
const isNode = (v) => v && typeof v.type === "string";
const children = (n) => {
  const out = [];
  for (const k of Object.keys(n)) {
    if (k === "type" || k === "start" || k === "end") continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) if (isNode(c)) out.push(c); } else if (isNode(v)) out.push(v);
  }
  return out;
};
const isFunction = (n) => n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression";

// The factory: the function that declares mn (the glue's updateMemoryViews).
let factory = null, viewsFn = null;
(function find(n, fns) {
  if (n.type === "FunctionDeclaration" && n.id?.name === "mn") { factory = fns.at(-1); viewsFn = n; return; }
  const next = isFunction(n) ? [...fns, n] : fns;
  for (const c of children(n)) { if (!factory) find(c, next); }
})(ast, []);
if (!factory) throw new Error("mn (updateMemoryViews) not found");

// The views: what mn assigns (W = HEAPU8, _ = HEAP32, m = HEAPU32, ...), and Module's HEAP* properties.
const VIEWS = new Set();
const MODULE_PROPS = new Set();
(function collect(n) {
  if (n.type === "AssignmentExpression") {
    if (n.left.type === "Identifier") VIEWS.add(n.left.name);
    if (n.left.type === "MemberExpression" && !n.left.computed && n.left.object.name === "f") MODULE_PROPS.add(n.left.property.name);
  }
  children(n).forEach(collect);
})(viewsFn.body);
if (!VIEWS.has("W") || VIEWS.size < 8) throw new Error(`unexpected views: ${[...VIEWS]}`);
const TARGETS = new Set([...VIEWS, "f"]);

// Declared names per scope.
function patternNames(p, out) {
  if (!p) return out;
  if (p.type === "Identifier") out.push(p.name);
  else if (p.type === "ObjectPattern") p.properties.forEach((q) => patternNames(q.type === "RestElement" ? q.argument : q.value, out));
  else if (p.type === "ArrayPattern") p.elements.forEach((q) => patternNames(q, out));
  else if (p.type === "RestElement") patternNames(p.argument, out);
  else if (p.type === "AssignmentPattern") patternNames(p.left, out);
  return out;
}
/** var-scoped names of a function body (not of nested functions), and function declarations. */
function hoisted(body, out = new Set()) {
  (function visit(n, top) {
    if (n.type === "VariableDeclaration" && n.kind === "var") n.declarations.forEach((d) => patternNames(d.id, []).forEach((x) => out.add(x)));
    if (n.type === "FunctionDeclaration") { out.add(n.id.name); return; }
    if (isFunction(n) || n.type === "ClassExpression" || n.type === "ClassDeclaration") { if (n.type === "ClassDeclaration" && top) out.add(n.id.name); return; }
    for (const c of children(n)) visit(c, false);
  })(body, true);
  return out;
}
/** let/const/class/function names declared directly in a block's statements. */
function blockNames(statements) {
  const out = new Set();
  for (const s of statements) {
    if (s.type === "VariableDeclaration" && s.kind !== "var") s.declarations.forEach((d) => patternNames(d.id, []).forEach((x) => out.add(x)));
    if (s.type === "ClassDeclaration") out.add(s.id.name);
    if (s.type === "FunctionDeclaration") out.add(s.id.name);
  }
  return out;
}

const edits = []; // { at, end, text }
const factoryScope = hoisted(factory.body);
for (const v of TARGETS) if (!factoryScope.has(v)) throw new Error(`${v} is not declared in the factory`);
if (factoryScope.has("Gh") || factoryScope.has("Hmax")) throw new Error("Gh/Hmax already used");

function shadowed(name, stack) {
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].has(name)) return true;
  return false;
}
let wrapped = 0, wrappedModule = 0;
function visit(n, parent, stack) {
  if (n === viewsFn) return; // mn itself builds the views
  if (isFunction(n)) {
    if (n === factory) { for (const c of children(n.body)) visit(c, n.body, []); return; }
    const scope = new Set();
    n.params.forEach((p) => patternNames(p, []).forEach((x) => scope.add(x)));
    if (n.type !== "ArrowFunctionExpression") scope.add("arguments");
    if (n.body.type === "BlockStatement") { hoisted(n.body, scope); blockNames(n.body.body).forEach((x) => scope.add(x)); }
    const inner = n.type === "FunctionExpression" && n.id ? [...stack, new Set([n.id.name]), scope] : [...stack, scope];
    n.params.forEach((p) => visit(p, n, inner));
    if (n.body.type === "BlockStatement") n.body.body.forEach((s) => visit(s, n.body, inner));
    else visit(n.body, n, inner);
    return;
  }
  if (n.type === "BlockStatement" || n.type === "Program" || n.type === "StaticBlock") {
    const scope = blockNames(n.body);
    const inner = scope.size ? [...stack, scope] : stack;
    n.body.forEach((s) => visit(s, n, inner));
    return;
  }
  if (n.type === "ForStatement" || n.type === "ForInStatement" || n.type === "ForOfStatement") {
    const head = n.type === "ForStatement" ? n.init : n.left;
    const scope = head?.type === "VariableDeclaration" && head.kind !== "var" ? new Set(head.declarations.flatMap((d) => patternNames(d.id, []))) : null;
    const inner = scope ? [...stack, scope] : stack;
    for (const c of children(n)) visit(c, n, inner);
    return;
  }
  if (n.type === "SwitchStatement") {
    const scope = blockNames(n.cases.flatMap((c) => c.consequent));
    visit(n.discriminant, n, stack);
    const inner = scope.size ? [...stack, scope] : stack;
    n.cases.forEach((c) => { if (c.test) visit(c.test, c, inner); c.consequent.forEach((s) => visit(s, c, inner)); });
    return;
  }
  if (n.type === "CatchClause") {
    const inner = n.param ? [...stack, new Set(patternNames(n.param, []))] : stack;
    visit(n.body, n, inner);
    return;
  }
  if (n.type === "ClassDeclaration" || n.type === "ClassExpression") {
    const inner = n.id ? [...stack, new Set([n.id.name])] : stack;
    if (n.superClass) visit(n.superClass, n, inner);
    visit(n.body, n, inner);
    return;
  }
  // Positions that are not references.
  if (n.type === "MemberExpression") {
    // f.HEAPU8 and the like: Module's views.
    if (!n.computed && n.object.type === "Identifier" && n.object.name === "f" && MODULE_PROPS.has(n.property.name) && !shadowed("f", stack)) {
      if (!(parent?.type === "AssignmentExpression" && parent.left === n)) {
        edits.push({ at: n.object.start, end: n.object.end, text: "(Gh(),f)" });
        wrappedModule++;
      }
      return;
    }
    visit(n.object, n, stack);
    if (n.computed) visit(n.property, n, stack);
    return;
  }
  if (n.type === "Property" || n.type === "MethodDefinition" || n.type === "PropertyDefinition") {
    if (n.type === "Property" && n.shorthand && n.value.type === "Identifier" && VIEWS.has(n.value.name) && !shadowed(n.value.name, stack)) {
      edits.push({ at: n.start, end: n.end, text: `${n.key.name}:(Gh(),${n.value.name})` });
      wrapped++;
      return;
    }
    if (n.computed) visit(n.key, n, stack);
    if (n.value) visit(n.value, n, stack);
    return;
  }
  if (n.type === "LabeledStatement" || n.type === "BreakStatement" || n.type === "ContinueStatement") {
    if (n.body) visit(n.body, n, stack);
    return;
  }
  if (n.type === "VariableDeclarator") {
    visit(n.id, n, stack); // patterns: defaults can hold references
    if (n.init) visit(n.init, n, stack);
    return;
  }
  if (n.type === "Identifier") {
    if (!VIEWS.has(n.name) || shadowed(n.name, stack)) return;
    if (parent?.type === "VariableDeclarator" && parent.id === n) return;
    if ((parent?.type === "AssignmentExpression" && parent.left === n) || parent?.type === "UpdateExpression") throw new Error(`the view ${n.name} is assigned outside mn at ${n.start}`);
    edits.push({ at: n.start, end: n.end, text: `(Gh(),${n.name})` });
    wrapped++;
    return;
  }
  for (const c of children(n)) visit(c, n, stack);
}
visit(factory, null, []);

// Apply, last first.
edits.sort((a, b) => b.at - a.at);
let out = src;
for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.end);
// Gh and Hmax at the start of the factory's body (function declarations are hoisted).
const bodyStart = factory.body.start + 1;
out = out.slice(0, bodyStart) +
  "var Hmax=0;function Gh(){if(De&&(!W||W.length!==De.buffer.byteLength))mn()}" +
  out.slice(bodyStart);
// Still valid JavaScript?
acorn.parse(out, { ecmaVersion: "latest", sourceType: "script" });
const header = "/* WebClient.js with growable memory: generated by client/tools/growable-heap.mjs, do not edit. */\n";
writeFileSync(OUT, header + out);
console.log(`views ${[...VIEWS].join(" ")}, Module ${[...MODULE_PROPS].join(" ")}: ${wrapped} uses checked, ${wrappedModule} Module uses; ${OUT}`);
