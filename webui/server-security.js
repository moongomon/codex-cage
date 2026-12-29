import {legacyMethods} from './cage-plugins.js';
import { lstatSync, realpathSync, statSync } from "node:fs";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";

const BROWSER_RPC_METHODS = new Set([
  "model/list", "host/preferences", "host/catalog", "host/voice", "host/files", "host/remote", "host/migration",
  "permissionProfile/list",
  "account/logout",
  "account/rateLimits/read",
  "thread/list", "thread/search", "thread/search/stream", "thread/search/stream/cancel", "thread/search/cancel",
  "thread/read", "thread/timeline/list", "host/aside",
  "thread/readState/update",
  "thread/queue/list", "thread/queue/update", "thread/queue/delete", "thread/queue/reorder",
  "thread/attachment/list", "thread/attachment/add", "thread/attachment/remove", "thread/attachmentOwner/list",
  "thread/metadata/list", "thread/metadata/update",
  "thread/delete",
  "thread/fork",
  "review/start",
  "thread/archive",
  "thread/unarchive",
  "thread/name/set",
  "thread/compact/start", "thread/prepareApprovedPlan",
  "thread/goal/get", "thread/goal/set", "thread/goal/clear",
  "skills/list",
  "skills/config/write",
  "plugin/installed",
  "mcpServerStatus/list",
  "thread/resume",
  "thread/turns/list", "thread/items/list", "thread/items/read",
  "thread/backgroundTerminals/list", "thread/backgroundTerminals/terminate", "thread/backgroundTerminals/clean",
  // 改消息 = thread/revert 回退到该轮之前再重发，不在白名单里前端就调不到
  "thread/revert",
  "host/edit",
  "host/thread/import", "host/thread/extract", "host/thread/rank", "host/thread/retitle", "host/thread/project", "host/thread/live",
  "host/continuation", "host/queue", "host/nativeQueue", "host/nativeProjects",
  "host/project",
  "host/text",
  "host/skill",
  "host/mcp",
  "mcpServer/oauth/login",
  "plugin/read",
  "thread/prediction/request",
  ...legacyMethods, "host/cagePlugins",
  "host/schedules",
  "plugin/list",
  "plugin/install",
  "plugin/uninstall",
  "config/mcpServer/reload",
  "thread/start",
  "turn/start", "turn/settings/update",
  "turn/steer",
  "turn/interrupt",
]);

const PUBLIC_ASSETS = new Set([
  "/index.html",
  "/manifest.webmanifest", "/service-worker.js",
  "/style.css",
  "/favicon.svg",
  "/auth-bootstrap.js",
  "/conversation-cache.js",
  "/history-preview.bundle.js",
  "/ui-values.js",
  "/account-routing.js",
  "/ui-core.js",
  "/conversation-scroll.js",
  "/standard-controls.js",
  "/i18n.js",
  "/codex-brand.js",
  "/app.bundle.js",
  "/preview.bundle.js",
]);

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PASSWORD_SESSION_COOKIE = "codex_webui_session";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_PASSWORD_VERSION = 1;

function sessionSignature(payload, password) {
  return createHmac("sha256", password).update(payload).digest("base64url");
}

export function parseCookieHeader(header) {
  const values = {};
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    try { values[name] = decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { values[name] = part.slice(separator + 1).trim(); }
  }
  return values;
}

export function createPasswordSession(password, { now = Date.now(), ttlMs = DEFAULT_SESSION_TTL_MS } = {}) {
  const expiresAt = now + ttlMs;
  const payload = `${expiresAt}.${randomBytes(24).toString("base64url")}`;
  return { token: `${payload}.${sessionSignature(payload, password)}`, expiresAt };
}

export function verifyPasswordSession(token, password, { now = Date.now() } = {}) {
  if (!token || !password) return false;
  const pieces = String(token).split(".");
  if (pieces.length !== 3) return false;
  const [expiresText, nonce, signature] = pieces;
  const expiresAt = Number(expiresText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !nonce || !signature) return false;
  return safeEqual(signature, sessionSignature(`${expiresText}.${nonce}`, password));
}

// Partition browser previews by the authenticated session, never by password.
// A loopback-only instance has no cookie, so its namespace lasts for this process.
const localCacheScope=randomBytes(24).toString('base64url');
// Rotate the preview namespace when a worker is replaced under the same
// public id. Only the opaque revision crosses the gateway boundary.
export function profileCacheRevision(profiles){
  const rows=Array.from(profiles.values(),p=>[p.id,p.host,p.port,p.shared,p.secret]);
  rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return createHash('sha256').update('profile-set:'+JSON.stringify(rows)).digest('base64url');
}

export function browserCacheScope(cookie,secret){
  const token=parseCookieHeader(cookie)[PASSWORD_SESSION_COOKIE];
  if(!verifyPasswordSession(token,secret))return secret?undefined:localCacheScope;
  return createHash('sha256').update('conversation-cache:'+token).digest('base64url');
}

export function passwordSessionCookie(token, { secure = false, maxAgeSeconds = Math.floor(DEFAULT_SESSION_TTL_MS / 1000) } = {}) {
  return `${PASSWORD_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function createStoredPassword(password, { salt = randomBytes(16).toString("base64url") } = {}) {
  if (typeof password !== "string" || !password || typeof salt !== "string" || !salt) throw new Error("Password and salt are required");
  const hash = scryptSync(password, salt, 32).toString("base64url");
  return { version: STORED_PASSWORD_VERSION, algorithm: "scrypt", salt, hash };
}

export function isStoredPassword(value) {
  return value?.version === STORED_PASSWORD_VERSION
    && value?.algorithm === "scrypt"
    && typeof value?.salt === "string"
    && value.salt.length >= 16
    && typeof value?.hash === "string"
    && value.hash.length >= 32;
}

export function verifyStoredPassword(password, credential) {
  if (typeof password !== "string" || !isStoredPassword(credential)) return false;
  try { return safeEqual(scryptSync(password, credential.salt, 32).toString("base64url"), credential.hash); }
  catch { return false; }
}

export function storedPasswordSessionSecret(credential) {
  if (!isStoredPassword(credential)) return null;
  return createHash("sha256").update(`codex-webui-session:${credential.salt}:${credential.hash}`).digest("base64url");
}

function hostnameOf(hostHeader) {
  if (!hostHeader) return null;
  try { return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); }
  catch { return null; }
}

function isLoopbackAddress(address) {
  const value = (address || "").replace(/^::ffff:/, "").toLowerCase();
  return value === "127.0.0.1" || value === "::1";
}

function isLoopbackHost(hostHeader) {
  const host = hostnameOf(hostHeader);
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function isSameOrigin(origin, hostHeader) {
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === String(hostHeader || "").toLowerCase(); }
  catch { return false; }
}

function suppliedToken(authorization) {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  if (!authorization.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0 || decoded.slice(0, separator) !== "codex") return null;
    return decoded.slice(separator + 1);
  } catch { return null; }
}

export function isAllowedBrowserRpcMethod(method) {
  return typeof method === "string" && BROWSER_RPC_METHODS.has(method);
}

export function isRequestAuthorized({ remoteAddress, hostHeader, authorization, accessToken, cookie = null, origin = null, fetchSite = null, forwardedFor = null, forwarded = null, realIp = null, allowLoopback = true, now = Date.now() }) {
  if (fetchSite === "cross-site" || !isSameOrigin(origin, hostHeader)) return false;
  const proxied = Boolean(forwardedFor || forwarded || realIp);
  if (allowLoopback && !proxied && isLoopbackAddress(remoteAddress) && isLoopbackHost(hostHeader)) return true;
  if (accessToken) {
    const candidate = suppliedToken(authorization);
    if (candidate != null && safeEqual(candidate, accessToken)) return true;
    return verifyPasswordSession(parseCookieHeader(cookie)[PASSWORD_SESSION_COOKIE], accessToken, { now });
  }
  return false;
}

export function resolveSafeRegularFile(root, relativePath) {
  try {
    const canonicalRoot = realpathSync(root);
    const candidate = resolve(root, relativePath);
    if (!inside(candidate, resolve(root))) return null;
    const metadata = lstatSync(candidate);
    if (metadata.isSymbolicLink() || !metadata.isFile()) return null;
    const canonicalFile = realpathSync(candidate);
    if (!inside(canonicalFile, canonicalRoot) || !statSync(canonicalFile).isFile()) return null;
    return canonicalFile;
  } catch { return null; }
}

export function resolvePublicAsset(pathname, publicDir) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { return null; }
  if (decoded === "/") decoded = "/index.html";
  if (!PUBLIC_ASSETS.has(decoded)) return null;
  return resolveSafeRegularFile(publicDir, `.${decoded}`);
}

export function unauthorizedResponse(res) {
  res.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "www-authenticate": 'Basic realm="Codex WebUI", charset="UTF-8"',
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ error: "Authentication required" }));
}

export function isAuthorizedHttpRequest(req, accessToken, allowLoopback = true) {
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: req.headers.authorization,
    cookie: req.headers.cookie,
    accessToken,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback,
  });
}
