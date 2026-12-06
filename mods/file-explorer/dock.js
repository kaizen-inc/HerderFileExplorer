// Where the explorer sits in a layout. Pure: used by the mod (docking itself
// into whatever layout is shown) and by scripts/setup.mjs (the installer).
//
// The explorer depends on no other layout or mod. It goes on the right of the
// terminals of any layout built like Herdr's (`work-body`), so it lands the
// same way in Herdr's own layouts (through a personal copy, since those are
// read-only) and in community layouts such as grouped-spaces, whichever was
// installed first.

export const BLOCK_ID = "file-explorer";
export const MOD = "file-explorer";
/** Herdr replaces these on every start and refuses structure edits to them. */
export const SHIPPED = ["main", "terminals", "win98"];

const copy = value => JSON.parse(JSON.stringify(value));

export function block(width = 340) {
  return { id: BLOCK_ID, type: "block", size: { px: width }, min: 240, max: 900, content: { mod: MOD } };
}

function find(node, test, parent = null) {
  if (!node || typeof node !== "object") return null;
  if (test(node)) return { node, parent };
  for (const child of node.children ?? []) {
    const hit = find(child, test, node);
    if (hit) return hit;
  }
  return null;
}

const isExplorer = node => node?.content?.mod === MOD && !node.content.props?.role;

/** The id of the block showing the explorer in this layout, or null. */
export function explorerId(layout) {
  return find(layout, isExplorer)?.node.id ?? null;
}

/** Removes every block showing this mod (Herdr's own auto-dock included). */
export function strip(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node.children)) {
    node.children = node.children.filter(child => !isExplorer(child) && child?.id !== BLOCK_ID).map(strip);
  }
  return node;
}

/**
 * Returns a copy of the layout with the explorer docked on the right of the
 * terminals: last in `work-body`, else beside the active-tab block in its row,
 * else last in a row root. Throws when there is no row to put it in.
 */
export function dock(layout, width = 340) {
  const tree = strip(copy(layout));
  const body = find(tree, n => n.id === "work-body" && n.type === "row");
  if (body) { body.node.children.push(block(width)); return tree; }
  const tab = find(tree, n => n.content?.tab === "active");
  if (tab?.parent?.type === "row") { tab.parent.children.push(block(width)); return tree; }
  if (tree?.type === "row") { tree.children.push(block(width)); return tree; }
  throw new Error("This layout has no row beside the terminals for the explorer.");
}

export const isShipped = name => SHIPPED.includes(name);

/** The personal copy of a shipped layout that holds the explorer: <name>-explorer. */
export const copyName = name => `${name}-explorer`;

/** A personal copy of a shipped layout, docked. (Herdr's own `cloned_from`
 *  marker needs the shipped version, which a mod can't read; it is optional.) */
export function dockedCopy(layout, width = 340) {
  const tree = dock(layout, width);
  delete tree.cloned_from;
  return tree;
}
