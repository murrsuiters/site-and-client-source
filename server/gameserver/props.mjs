// An instance's properties on the server (ServerDataModel node.props), with
// the Map methods the code uses: get, set, has, delete, clear, size, keys,
// values, entries, forEach and iteration.
//
// A Map per instance cost NepGame about 1.4 KB of hash table for its ~32
// properties, over a gigabyte for its 780,000 instances. Here instances that
// have the same properties in the same order (every instance of a class in a
// place file, and their clones) share one layout: the property names and
// where each value is. This is how JavaScript engines store objects
// themselves ("hidden classes").
//
// A layout also keeps a template: for each property, the value the first
// instance with that layout had. An instance keeps only the values that
// differ from it, as [position, value, position, value, ...] (K.3). Most
// values of a place's instances are their class's usual ones (GOATED(ECH):
// 84% of 1.9 million, 6 of about 39 per instance differ), so an instance
// costs a short array instead of one slot per property, and the template's
// numbers are boxed once instead of once per instance.
//
// A copy (a clone) shares its original's values until one of them changes
// a value; then that one takes its own copy (NepGame clones 360,000
// instances at startup, most never changed).
//
// Layouts are made as properties are added (a property a script sets for
// the first time moves the instance to the next layout). Should scripts
// ever make far too many different ones, instances made after that use a
// plain Map.
const ABSENT = Symbol("absent");
const UNSET = Symbol("unset"); // a template position no instance has filled yet
const MAX_LAYOUTS = 50_000;
let layouts = 0;

class Layout {
  constructor(parent, key) {
    this.index = parent ? new Map(parent.index) : new Map();
    this.names = parent ? [...parent.names] : [];
    // The first value seen at each position (a child layout starts with its parent's).
    this.template = parent ? parent.template.slice() : [];
    if (key !== undefined) { this.index.set(key, this.names.length); this.names.push(key); this.template.push(UNSET); }
    this.next = new Map();
    layouts++;
  }
  with(key) {
    let layout = this.next.get(key);
    if (!layout) this.next.set(key, layout = new Layout(this, key));
    return layout;
  }
}
const EMPTY = new Layout(null);
const NONE = Object.freeze([]);

// The same stored value (0 and -0 are different values here).
const same = (a, b) => a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;

export class Props {
  /** Like new Map(entries). */
  constructor(entries) {
    this.layout = EMPTY;
    this.diff = NONE; // [position, value, ...] where this instance differs from the layout's template
    this.count = 0;
    this.map = null;
    this.shared = false; // diff is also another Props' diff: copy before writing
    if (entries) for (const [key, value] of entries) this.set(key, value);
  }

  /** A copy (clones): the same layout, sharing the values until either changes one. */
  static copyOf(other) {
    if (!(other instanceof Props)) return new Props(other);
    const copy = new Props();
    if (other.map) copy.map = new Map(other.map);
    else { copy.layout = other.layout; copy.diff = other.diff; copy.count = other.count; copy.shared = other.shared = other.diff !== NONE; }
    return copy;
  }

  /** The value at a layout position (ABSENT if deleted). */
  #at(at) {
    const diff = this.diff;
    for (let i = 0; i < diff.length; i += 2) if (diff[i] === at) return diff[i + 1];
    return this.layout.template[at];
  }

  get(key) {
    if (this.map) return this.map.get(key);
    const at = this.layout.index.get(key);
    if (at === undefined) return undefined;
    const value = this.#at(at);
    return value === ABSENT ? undefined : value;
  }

  has(key) {
    if (this.map) return this.map.has(key);
    const at = this.layout.index.get(key);
    return at !== undefined && this.#at(at) !== ABSENT;
  }

  /** Before changing diff: our own copy if it is shared. */
  #own() {
    if (this.shared) { this.diff = this.diff.slice(); this.shared = false; }
    else if (this.diff === NONE) this.diff = [];
  }

  /** Stores value at a layout position (as a difference from the template, or none). */
  #put(at, value) {
    const template = this.layout.template;
    if (template[at] === UNSET) template[at] = value;
    const diff = this.diff;
    let i = 0;
    while (i < diff.length && diff[i] !== at) i += 2;
    if (same(template[at], value)) {
      if (i < diff.length) { this.#own(); this.diff.splice(i, 2); }
      return;
    }
    this.#own();
    if (i < this.diff.length) this.diff[i + 1] = value;
    else this.diff.push(at, value);
  }

  set(key, value) {
    if (this.map) { this.map.set(key, value); return this; }
    const at = this.layout.index.get(key);
    if (at !== undefined) {
      if (this.#at(at) === ABSENT) this.count++;
      this.#put(at, value);
      return this;
    }
    if (layouts >= MAX_LAYOUTS) {
      this.map = new Map(this.entries());
      this.map.set(key, value);
      this.layout = EMPTY; this.diff = NONE; this.count = 0; this.shared = false;
      return this;
    }
    // A new property: the next layout, whose template at the new position
    // is the first value any instance put there.
    const layout = this.layout.with(key);
    this.layout = layout;
    this.count++;
    this.#put(layout.names.length - 1, value);
    return this;
  }

  delete(key) {
    if (this.map) return this.map.delete(key);
    const at = this.layout.index.get(key);
    if (at === undefined || this.#at(at) === ABSENT) return false;
    this.#own();
    let i = 0;
    while (i < this.diff.length && this.diff[i] !== at) i += 2;
    if (i < this.diff.length) this.diff[i + 1] = ABSENT; else this.diff.push(at, ABSENT);
    this.count--;
    return true;
  }

  clear() {
    this.shared = false;
    this.map = null;
    this.layout = EMPTY;
    this.diff = NONE;
    this.count = 0;
  }

  get size() { return this.map ? this.map.size : this.count; }

  *entries() {
    if (this.map) { yield* this.map.entries(); return; }
    const { names, template } = this.layout, diff = this.diff;
    for (let at = 0; at < names.length; at++) {
      let value = template[at];
      for (let i = 0; i < diff.length; i += 2) if (diff[i] === at) { value = diff[i + 1]; break; }
      if (value !== ABSENT && value !== UNSET) yield [names[at], value];
    }
  }
  *keys() { for (const [key] of this.entries()) yield key; }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(fn, thisArg) { for (const [key, value] of this.entries()) fn.call(thisArg, value, key, this); }
  get [Symbol.toStringTag]() { return "Props"; }
}

/** How many layouts exist (diagnostics). */
export const layoutCount = () => layouts;
