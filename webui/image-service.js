import { closeSync } from "node:fs";
import { extname } from "node:path";
import { resolveLocalFile } from "./file-service.js";

export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

export function imageContentType(path) {
  return IMAGE_TYPES.get(extname(path).toLowerCase());
}

export function resolveLocalImage(input, options = {}) {
  const file = resolveLocalFile(input, { maxBytes: LOCAL_IMAGE_MAX_BYTES, ...options });
  const contentType = imageContentType(file.path);
  if (!contentType) {
    if (file.fd != null) closeSync(file.fd);
    throw Object.assign(new Error("Unsupported image type"), { code: "ENOENT" });
  }
  return { ...file, contentType };
}
