/**
 * The verbs the surgical parser understands. The repair gate uses them to spot
 * an edit that was meant but not heard, and speech repair canonicalises a
 * leading near-miss (“renaim”) to one of them before the model sees it.
 */
export const EDIT_VERBS = [
  "add",
  "append",
  "change",
  "clear",
  "comment",
  "convert",
  "delete",
  "drop",
  "duplicate",
  "extract",
  "indent",
  "insert",
  "join",
  "make",
  "move",
  "outdent",
  "prepend",
  "rename",
  "replace",
  "reverse",
  "rewrite",
  "select",
  "set",
  "split",
  "swap",
  "type",
  "uncomment",
  "update",
  "wrap",
];
