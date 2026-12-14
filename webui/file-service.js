import { lstatSync, realpathSync, constants, openSync, closeSync, fstatSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const LOCAL_FILE_MAX_BYTES = 512 * 1024 * 1024;

const inside = (candidate, root) => candidate === root || candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

function canonicalRoots(roots) {
  const result = [];
  for (const root of roots || []) {
    try {
      const canonical = realpathSync(resolve(root));
      if (!result.includes(canonical)) result.push(canonical);
    } catch { /* Ignore unavailable roots. */ }
  }
  return result;
}

function decodePath(value) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function expandFilePath(value, home) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || input.includes("\0")) throw new Error("Invalid file path");
  if (/^file:/i.test(input)) return fileURLToPath(input);
  if (/^sandbox:/i.test(input)) return decodePath(input.replace(/^sandbox:/i, ""));
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return resolve(home, decodePath(input.slice(2)));
  return decodePath(input);
}

// Only conversation downloads and image previews opt in. Other callers remain root-bound.
function reject(code) {
  throw Object.assign(new Error(code), { code });
}

const systemPath = /^\/(?:proc|sys|dev|etc|boot|root|run|var\/(?:run|lib|log|spool|backups)|private\/etc)(?:\/|$)/i;
const privateNames = [
  /^\.(?:ssh|aws|gnupg|kube|docker|azure|codex|config|git|mozilla|password-store|netrc|npmrc|pypirc|git-credentials|bash_history|zsh_history)$/i,
  /^\.env(?:\..*)?$/i,
  /^id_(?:rsa|ecdsa|ed25519|dsa)/i,
  /^(?:auth\.json|credentials?|secrets?|passwords?|tokens?|cookies|login data|private[-_]?key)(?:[._-].*)?$/i,
  /\.(?:pem|key|p12|pfx|jks|kdbx|ppk)$/i,
];

function checkArtifactPath(path, protectedPaths) {
  if (systemPath.test(path) || protectedPaths.some(root => inside(path, root))
      || path.split(sep).some(part => privateNames.some(pattern => pattern.test(part)))) {
    reject("PROTECTED_PATH");
  }
}

export function artifactError(error) {
  switch (error?.code) {
    case "PROTECTED_PATH": return [403, "protected"];
    case "EPERM": case "EACCES": return [403, "permission"];
    case "EFBIG": return [413, "large"];
    case "ENOENT": case "ENOTDIR": return [404, "missing"];
    case "ELOOP": return [403, "protected"];
    default: return [400, "unavailable"];
  }
}

export function resolveLocalFile(input, {
  cwd = process.cwd(),
  home = process.env.HOME || process.cwd(),
  allowedRoots = [home],
  maxBytes = LOCAL_FILE_MAX_BYTES,
  artifact = null,
} = {}) {
  const expanded = expandFilePath(input, home);
  const candidate = resolve(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
  if (artifact) checkArtifactPath(candidate, artifact.protectedPaths);
  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink()) reject("PROTECTED_PATH");
  if (!metadata.isFile()) reject("ENOENT");
  const path = realpathSync(candidate);
  if (artifact) checkArtifactPath(path, artifact.protectedPaths);
  const trusted = canonicalRoots(allowedRoots).some(root => inside(path, root));
  if (!trusted && !artifact) throw new Error("File is outside allowed roots");
  if (artifact && (metadata.nlink !== 1 || (!trusted &&
      (metadata.uid !== process.getuid?.() || metadata.uid === 0)))) reject("PROTECTED_PATH");
  if (metadata.size > maxBytes) reject("EFBIG");
  const file = { path, size: metadata.size, filename: basename(path) };
  if (!artifact) return file;

  // Stream only the inode checked above, even if the path changes before the response.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== metadata.ino || opened.dev !== metadata.dev ||
        opened.nlink !== 1 || opened.uid !== metadata.uid) reject("PROTECTED_PATH");
    if (opened.size > maxBytes) reject("EFBIG");
    return { ...file, size: opened.size, fd };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
