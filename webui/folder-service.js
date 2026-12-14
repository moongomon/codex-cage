import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve, sep } from "node:path";

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

export function resolveBrowsePath(input = "~", allowedRoots = [homedir()], home = homedir()) {
  const expanded = input === "~" ? home : input.startsWith("~/") ? resolve(home, input.slice(2)) : resolve(input);
  const roots = allowedRoots.map((root) => resolve(root));
  if (!roots.some((root) => inside(expanded, root))) throw new Error("outside allowed roots");
  try {
    const canonical = realpathSync(expanded);
    const canonicalRoots = roots.map((root) => realpathSync(root));
    if (!canonicalRoots.some((root) => inside(canonical, root))) throw new Error("outside allowed roots");
  } catch (error) {
    if (error instanceof Error && error.message === "outside allowed roots") throw error;
    // Non-existent paths are handled by the caller's directory check.
  }
  return expanded;
}

// Preview and creation both validate the closest existing ancestor. A missing
// leaf alone cannot tell us whether its parent is an allowed directory.
export function projectFolder(input, roots, home = homedir(), create = false) {
  if (typeof input !== "string" || !(input.startsWith("/") || input === "~" || input.startsWith("~/"))) {
    throw Error("Enter an absolute path or a path starting with ~/");
  }
  const path = resolveBrowsePath(input, roots, home);
  const allowed = roots.map(root => resolve(root)).filter(root => inside(path, root));
  const missing = [];
  let parent = path;
  while (true) {
    try {
      lstatSync(parent);
      break;
    } catch (error) {
      if (error.code !== "ENOENT" || allowed.includes(parent)) throw error;
      missing.push(parent);
      parent = dirname(parent);
    }
  }
  const base = realpathSync(parent);
  if (!allowed.some(root => inside(parent, root) && inside(base, realpathSync(root)))) {
    throw Error("outside allowed roots");
  }
  if (!statSync(base).isDirectory()) throw Error("Path is not a directory");
  if (!missing.length) return { path };
  if (!create) return { path, parent, missing: true, folders: [] };

  // Use the resolved parent and never descend through a newly introduced link.
  let current = base;
  for (const directory of missing.reverse()) {
    current = resolve(current, basename(directory));
    try { mkdirSync(current); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!lstatSync(current).isDirectory()) throw Error("Path is not a directory");
  }
  if (realpathSync(path) !== current) throw Error("Folder changed. Try again.");
  return { path };
}

export function listFolders(input, allowedRoots = [resolve(input)], { includeFiles = false } = {}) {
  const path = resolveBrowsePath(input, allowedRoots);
  const roots = allowedRoots.map((root) => resolve(root));
  const entries = readdirSync(path, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const toRow = (entry) => ({ name: entry.name, path: resolve(path, entry.name) });
  const folders = entries.filter((entry) => entry.isDirectory()).map(toRow);
  const candidate = resolve(path, "..");
  const parent = candidate !== path && roots.some((root) => inside(candidate, root)) ? candidate : null;
  return { path, parent, folders, ...(includeFiles && { files: entries.filter((entry) => entry.isFile()).map(toRow) }) };
}

export function defaultBrowseRoots(home = homedir()) {
  return [resolve(home)];
}

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

// Docker bind mounts do not resolve through realpath like symlinks do.
// Only map the configured alias when both directory pairs identify the same objects.
export function projectDirectory(input, root, home = homedir()) {
  const alias = resolve(home, 'projects');
  const path = resolve(input);
  if (!inside(path, alias)) return input;
  const target = resolve(root, path.slice(alias.length + 1));
  const same = (left, right) => {
    const a = statSync(left, {bigint:true}), b = statSync(right, {bigint:true});
    return a.isDirectory() && a.dev === b.dev && a.ino === b.ino;
  };
  if (same(alias,root) && same(path,target)) return target;
  return input;
}
