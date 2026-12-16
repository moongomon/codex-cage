import { describe, expect, test } from "bun:test";
import { closeSync, linkSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { artifactError, resolveLocalFile } from "../file-service.js";

describe("local agent file download boundary", () => {
  test("resolves absolute, relative, file URL and sandbox file references inside an allowed root", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-file-"));
    const folder = join(root, "generated files");
    const file = join(folder, "report.txt");
    try {
      mkdirSync(folder);
      writeFileSync(file, "download me");
      const canonicalFile = realpathSync(file);
      expect(resolveLocalFile(file, { cwd: root, home: root, allowedRoots: [root] })).toMatchObject({ path: canonicalFile, filename: "report.txt", size: 11 });
      expect(resolveLocalFile("./generated%20files/report.txt", { cwd: root, home: root, allowedRoots: [root] }).path).toBe(canonicalFile);
      expect(resolveLocalFile(new URL(`file://${file}`).href, { cwd: root, home: root, allowedRoots: [root] }).path).toBe(canonicalFile);
      expect(resolveLocalFile(`sandbox:${file.replaceAll(" ", "%20")}`, { cwd: root, home: root, allowedRoots: [root] }).path).toBe(canonicalFile);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects paths outside the boundary, directories, symbolic links, invalid paths and oversized files", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-file-root-"));
    const outside = mkdtempSync(join(tmpdir(), "codex-webui-file-outside-"));
    try {
      const outsideFile = join(outside, "outside.txt");
      const localFile = join(root, "large.bin");
      writeFileSync(outsideFile, "outside");
      writeFileSync(localFile, Buffer.alloc(8));
      symlinkSync(outsideFile, join(root, "linked.txt"));

      expect(() => resolveLocalFile(outsideFile, { cwd: root, home: root, allowedRoots: [root] })).toThrow(/outside allowed roots/);
      expect(() => resolveLocalFile(root, { cwd: root, home: root, allowedRoots: [root] })).toThrow(/ENOENT/);
      expect(() => resolveLocalFile(join(root, "linked.txt"), { cwd: root, home: root, allowedRoots: [root] })).toThrow(/PROTECTED_PATH/);
      expect(() => resolveLocalFile(localFile, { cwd: root, home: root, allowedRoots: [root], maxBytes: 4 })).toThrow(/EFBIG/);
      expect(() => resolveLocalFile("bad\0path", { cwd: root, home: root, allowedRoots: [root] })).toThrow(/Invalid file path/);
      expect(() => resolveLocalFile("a".repeat(8193), { cwd: root, home: root, allowedRoots: [root] })).toThrow(/Invalid file path/);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("conversation artifacts", () => {
  const options = { allowedRoots: [], artifact: { protectedPaths: [] as string[] } };
  test.skipIf(!process.getuid?.())("opens owned outputs beyond project roots using a checked descriptor", () => {
    const root = mkdtempSync(join(tmpdir(), "artifact-"));
    try {
      const path = join(root, "outside report.html");
      writeFileSync(path, "output");
      const file = resolveLocalFile('sandbox:' + encodeURI(path), options);
      try { expect(readFileSync(file.fd, "utf8")).toBe("output"); }
      finally { closeSync(file.fd); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test("protects private paths, aliases and links inside trusted roots too", () => {
    const root = mkdtempSync(join(tmpdir(), "artifact-"));
    const privateDir = join(root, "private");
    const opts = { allowedRoots: [root], artifact: { protectedPaths: [privateDir] } };
    try {
      mkdirSync(privateDir);
      writeFileSync(join(privateDir, "data.txt"), "test");
      symlinkSync(privateDir, join(root, "alias"));
      linkSync(join(privateDir, "data.txt"), join(root, "copy.txt"));
      for (const path of ["/proc/example", "/sys/example", "/dev/example", "alias/data.txt",
        "copy.txt", ".ssh/example", ".env.local", "auth.json", "test.key"]) {
        expect(() => resolveLocalFile(path, { ...opts, cwd: root })).toThrow("PROTECTED_PATH");
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test("distinguishes access, missing and size failures", () => {
    expect(artifactError({code:"EACCES"})).toEqual([403,"permission"]);
    expect(artifactError({code:"ENOENT"})).toEqual([404,"missing"]);
    expect(artifactError({code:"EFBIG"})).toEqual([413,"large"]);
  });
});
