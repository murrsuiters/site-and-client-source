// A small XML reader in place of jsdom for the Worker bundle: rbx-reader's
// XmlParser reads XML model files (.rbxmx: shirts, pants, T-shirts, classic
// faces, old hats) through `new JSDOM(text, { contentType: "text/xml" })`,
// and jsdom doesn't run on a Worker. This gives XmlParser the few DOM parts
// it uses: documentElement, children, nodeName, className, getAttribute,
// attributes[name].value, textContent, innerHTML, querySelector(":scope > X")
// and window.atob.
const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name) => {
  if (name[0] === "#") {
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  }
  return ENTITIES[name] ?? whole;
});

class Element {
  constructor(nodeName, attributes, parent) {
    this.nodeName = nodeName;
    this.attributes = attributes; // { name: { name, value } }
    this.parent = parent;
    this.children = [];
    this.nodes = []; // strings (text) and Elements, in order
  }
  get className() { return this.attributes.class?.value ?? ""; }
  getAttribute(name) { return this.attributes[name]?.value ?? null; }
  get textContent() { return this.nodes.map((n) => (typeof n === "string" ? n : n.textContent)).join(""); }
  get innerHTML() { return this.textContent; }
  querySelector(selector) {
    const name = /^:scope\s*>\s*([\w:-]+)$/.exec(selector)?.[1];
    return (name && this.children.find((c) => c.nodeName === name)) || null;
  }
}

function parseXml(text) {
  const root = new Element("#document", {}, null);
  let current = root, at = 0;
  const addText = (value) => { if (value) current.nodes.push(value); };
  while (at < text.length) {
    const open = text.indexOf("<", at);
    if (open < 0) { addText(decode(text.slice(at))); break; }
    if (open > at) addText(decode(text.slice(at, open)));
    if (text.startsWith("<!--", open)) { const end = text.indexOf("-->", open + 4); at = end < 0 ? text.length : end + 3; continue; }
    if (text.startsWith("<![CDATA[", open)) {
      const end = text.indexOf("]]>", open + 9);
      addText(text.slice(open + 9, end < 0 ? text.length : end));
      at = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text[open + 1] === "?" || text[open + 1] === "!") { const end = text.indexOf(">", open); at = end < 0 ? text.length : end + 1; continue; }
    // The end of the tag, skipping ">" inside quoted attribute values.
    let end = open + 1, quote = null;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
    }
    const tag = text.slice(open + 1, end);
    at = end + 1;
    if (tag[0] === "/") { if (current.parent) current = current.parent; continue; }
    const selfClosing = tag.endsWith("/");
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const name = /^[^\s/]+/.exec(body)?.[0] ?? "";
    const attributes = {};
    for (const m of body.slice(name.length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[m[1]] = { name: m[1], value: decode(m[2] ?? m[3] ?? "") };
    const element = new Element(name, attributes, current);
    current.children.push(element);
    current.nodes.push(element);
    if (!selfClosing) current = element;
  }
  return root;
}

export class JSDOM {
  constructor(text) {
    // rbx-reader tries XML first and reads a file as binary only when that
    // throws (jsdom does, on a binary model's bytes): so must this.
    if (!/^\uFEFF?\s*(<\?xml[^>]*>\s*)?<roblox[\s>]/.test(String(text).slice(0, 400))) throw new Error("not an XML model file");
    const document = parseXml(String(text));
    this.window = { document: { documentElement: document.children[0] ?? new Element("roblox", {}, null) }, atob: (value) => atob(value) };
  }
}
