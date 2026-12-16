import { describe, expect, test } from "bun:test";
import { existsSync, rmSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectFolder, listFolders, resolveBrowsePath } from "../folder-service.js";

describe("folder browser", () => {
  test("lists only visible directories in stable order", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-folders-"));
    mkdirSync(join(root, "zeta"));
    mkdirSync(join(root, "Alpha"));
    mkdirSync(join(root, ".secret"));
    writeFileSync(join(root, "file.txt"), "x");
    expect(listFolders(root).folders.map((item) => item.name)).toEqual(["Alpha", "zeta"]);
    expect(listFolders(root)).not.toHaveProperty("files");
    writeFileSync(join(root, ".private"), "x");
    symlinkSync(join(root, "file.txt"), join(root, "file-link"));
    expect(listFolders(root, [root], { includeFiles: true }).files).toEqual([
      { name: "file.txt", path: join(root, "file.txt") },
    ]);
  });

  test("allows browsing only under configured roots", () => {
    const home = join(tmpdir(), "codex-webui-home");
    expect(resolveBrowsePath("~/projects", [home], home)).toBe(join(home, "projects"));
    expect(() => resolveBrowsePath("/etc", [home], home)).toThrow("outside allowed roots");
  });

  test("returns parent only when parent is still allowed", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-parent-"));
    const child = join(root, "child"); mkdirSync(child);
    expect(listFolders(child, [root]).parent).toBe(root);
    expect(listFolders(root, [root]).parent).toBeNull();
  });

  test("rejects a symbolic link that escapes an allowed root", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-symlink-root-"));
    const outside = mkdtempSync(join(tmpdir(), "codex-webui-symlink-outside-"));
    const link = join(root, "outside");
    symlinkSync(outside, link);
    expect(() => resolveBrowsePath(link, [root], root)).toThrow("outside allowed roots");
    expect(() => listFolders(link, [root])).toThrow("outside allowed roots");
  });
});

test("project folders are created only on confirmation, including missing parents", () => {
  const root = mkdtempSync(join(tmpdir(), "cage-project-"));
  try {
    const path = join(root, "新项目", "sub folder");
    expect(projectFolder("~/新项目/sub folder", [root], root)).toEqual({path, parent: root, missing:true, folders:[]});
    expect(existsSync(path)).toBe(false);
    expect(projectFolder(path, [root], root, true)).toEqual({path});
    writeFileSync(join(path, "keep"), "keep");
    expect(projectFolder(path, [root], root, true)).toEqual({path});
    expect(existsSync(join(path, "keep"))).toBe(true);
    expect(() => projectFolder(join(path, "keep"), [root], root, true)).toThrow("not a directory");
    expect(() => projectFolder("", [root], root, true)).toThrow(/absolute path/);
    expect(() => projectFolder("~/../other", [root], root, true)).toThrow("outside allowed roots");
  } finally { rmSync(root, {recursive:true}); }
});

test("rechecks the parent if a directory changes after preview", () => {
  const root = mkdtempSync(join(tmpdir(), "cage-parent-"));
  const outside = mkdtempSync(join(tmpdir(), "cage-other-"));
  try {
    const path = join(root, "child", "project");
    expect(projectFolder(path, [root]).missing).toBe(true);
    symlinkSync(outside, join(root, "child"));
    expect(() => projectFolder(path, [root], root, true)).toThrow("outside allowed roots");
    expect(existsSync(join(outside, "project"))).toBe(false);
    symlinkSync(join(outside, "absent"), join(root, "dangling"));
    expect(() => projectFolder(join(root, "dangling", "project"), [root], root, true)).toThrow(/ENOENT/);
  } finally {
    rmSync(root, {recursive:true});
    rmSync(outside, {recursive:true});
  }
});
