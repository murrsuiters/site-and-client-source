// rbx-reader's require("assert"), for the Worker bundle.
export default function assert(value, message) {
  if (!value) throw new Error(message || "assertion failed");
}
