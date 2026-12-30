// Instance trees as JSON, for the public site's Worker, which can't read XML
// model files (rbx-reader's XML parser needs jsdom). website/tools/build.mjs
// stores the client's R6 rig with toJson(); the Worker rebuilds it with
// fromJson() in the shape server/gameserver/*.mjs expect: { ClassName, Properties:
// { Name: { value } ... }, Children, Parent }, references between instances
// kept as instances.

/** Node side: a root instance (rbx-reader shape) to plain JSON. */
export function toJson(root) {
  const list = [];
  const index = new Map();
  const childrenOf = (e) => (e.Children ?? []).filter((c) => c.Parent === e || c.Properties?.Parent?.value === e);
  const visit = (e) => { index.set(e, list.length); list.push(e); for (const c of childrenOf(e)) visit(c); };
  visit(root);
  const encode = (value) => {
    if (value === null || value === undefined) return value ?? null;
    if (index.has(value)) return { $ref: index.get(value) };
    if (value instanceof Uint8Array) return { $b64: Buffer.from(value).toString("base64") };
    if (Array.isArray(value)) return value.map(encode);
    if (typeof value === "object") {
      if (value.ClassName && value.Properties) return null; // an instance outside this tree
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
    }
    return typeof value === "bigint" ? Number(value) : value;
  };
  return list.map((e) => ({
    c: e.ClassName,
    p: Object.fromEntries(Object.entries(e.Properties ?? {}).filter(([k]) => k !== "Parent").map(([k, v]) => [k, encode(v?.value)])),
    k: childrenOf(e).map((c) => index.get(c))
  }));
}

/** Worker side: a fresh copy of the tree (callers change it). Returns the root. */
export function fromJson(list) {
  const made = list.map((e) => ({ ClassName: e.c, Properties: {}, Children: [], Parent: null }));
  const decode = (value) => {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(decode);
    if ("$ref" in value) return made[value.$ref] ?? null;
    if ("$b64" in value) return Uint8Array.from(atob(value.$b64), (ch) => ch.charCodeAt(0));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)]));
  };
  list.forEach((e, i) => {
    const inst = made[i];
    for (const [k, v] of Object.entries(e.p)) inst.Properties[k] = { value: decode(v) };
    for (const child of e.k) { made[child].Parent = inst; inst.Children.push(made[child]); }
  });
  return made[0];
}
