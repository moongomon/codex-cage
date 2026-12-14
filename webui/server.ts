import {RemoteHosts} from './remote-hosts.js';
import {importThread} from "./thread-import.js";
import {ThreadProjects} from './thread-projects.js';
import {skillFile,mcpAction} from './extensions.js';
import {textFile} from './text-files.js';
import {TaskCenter} from './task-center.js';
import {serveHistory,historyCall} from './history-mcp.js';
import {historyTools} from './history-tools.js';
import {Attention} from './attention.js';
import {createRegistry} from "./provision.js";
import {QuotaHistory} from './quota-history.js';
import {AccountHealth} from './account-health.js';
import {MemoryService} from './memory-mcp.js';
import {Conversations} from "./shared-conversations.js";
import {createMessageEditor} from './edit-service.js';
import {sharedRpcLimit,workerRpc,readProfiles,publicProfiles,policyDates,profileRoute,forwardHttp,forwardSocket} from "./account-hub.js";
import { addModelLimits, contextConfigFromCache } from "./model-limits.js";
import { accountState } from "./account-state.js";
import { Schedules } from "./schedules.js";
import { projectAction, cloneProject } from "./project-service.js";
import { TurnQueue } from "./turn-queue.js";
import { closeSync, createReadStream, existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, extname, basename } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { WebSocketServer, WebSocket } from "ws";
import { projectDirectory, defaultBrowseRoots, projectFolder, listFolders, resolveBrowsePath } from "./folder-service.js";
import { applyReviewPatch } from "./review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./review-state.js";
import { unifiedDiffFromFileChanges } from "./public/codex-surfaces.js";
import { rpcErrorPayload } from "./public/bridge-errors.js";
import { createTerminalSession, normalizeTerminalResize, resolveTerminalCwd } from "./terminal-service.js";
import { readWorkspaceContext } from "./workspace-context.js";
import { searchWorkspaceFiles } from "./file-search.js";
import { artifactError, resolveLocalFile } from "./file-service.js";
import { resolveLocalImage } from "./image-service.js";
import { LiveSessionStore } from "./live-session-service.js";
import {
  createPasswordSession,
  createStoredPassword,
  isAllowedBrowserRpcMethod,
  isAuthorizedHttpRequest,
  isRequestAuthorized,
  passwordSessionCookie,
  resolvePublicAsset,
  resolveSafeRegularFile,
  storedPasswordSessionSecret,
  unauthorizedResponse,
  verifyStoredPassword,
} from "./server-security.js";
import { loadStoredPassword, passwordStorePath, saveStoredPassword, type StoredPassword } from "./password-store.js";
import {
  createAccountIdentityLoader,
  fetchProfileAvatar,
  isLocalAccountRequest,
  resolveAccountIdentity,
  toPublicAccountIdentity,
} from "./profile-service.js";

const hub = process.env.CAGE_PROFILES ? readProfiles(process.env.CAGE_PROFILES) : null;
const brokerSocket = process.env.CAGE_ACCOUNT_SOCKET || join(process.env.HOME || process.cwd(), ".cage-account.sock");
const registry = hub ? createRegistry(hub,brokerSocket) : null;
const conversations = hub ? new Conversations(hub,workerRpc,
  process.env.CAGE_CONVERSATIONS_DB || join(process.env.HOME || process.cwd(),'.cage-conversations.sqlite')) : null;
const worker = process.env.CAGE_ACCOUNT_WORKER === "true";
if (hub && (!process.env.CODEX_WEBUI_PASSWORD || worker)) throw Error("Invalid gateway configuration");
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8899);
const accessToken = process.env.CODEX_WEBUI_ACCESS_TOKEN || null;
const environmentPassword = process.env.CODEX_WEBUI_PASSWORD || null;
const managedPasswordPath = passwordStorePath();
let managedPassword: StoredPassword | null = environmentPassword || accessToken ? null : loadStoredPassword(managedPasswordPath);
let authSecret = environmentPassword || accessToken || storedPasswordSessionSecret(managedPassword);
let passwordSetupInProgress = false;
const localhostOnly = host === "127.0.0.1" || host === "::1" || host === "localhost";
const appRoot = existsSync(resolve(import.meta.dir, "public")) ? import.meta.dir : resolve(import.meta.dir, "..");
const publicDir = resolve(appRoot, "public");
const homeDir = process.env.HOME || process.cwd();
const managedRemote=process.env.CAGE_REMOTE_CHILD==='1';
const remoteHosts=(()=>{
  if(worker||managedRemote)return null;
  try{return new RemoteHosts(process.env.CAGE_REMOTE_HOSTS_FILE || join(homeDir,'.config','codex-cage','remotes.json'))}
  catch{console.warn('[codex-webui] Invalid remote project configuration. Remote access disabled.');return null}
})();
const projectless = process.env.CODEX_WEBUI_PROJECTLESS === "true";
// 账号身份默认只给 localhost；容器部署场景下前端拿不到身份就不会去读额度，
// 所以提供一个显式开关：打开后对已登录的远程请求也返回身份（仍然要求通过认证）
const remoteAccountIdentity = process.env.CODEX_WEBUI_ALLOW_REMOTE_ACCOUNT === "true";
const configuredReviewRoot = process.env.CODEX_WEBUI_REVIEW_ROOT || null;
const ntfyTopic = process.env.CODEX_WEBUI_NTFY_TOPIC || null;
const ntfyUrl = (process.env.CODEX_WEBUI_NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "");
if (projectless && !configuredReviewRoot) {
  throw new Error("CODEX_WEBUI_REVIEW_ROOT is required when CODEX_WEBUI_PROJECTLESS=true");
}
const defaultCwd = resolve(process.env.CODEX_WEBUI_CWD || (projectless ? homeDir : appRoot));
// 项目选择器的根默认只有 $HOME，容器里项目在 /workspace，所以支持用环境变量追加根目录
const extraBrowseRoots = (process.env.CODEX_WEBUI_BROWSE_ROOTS || "")
  .split(/[:,]/)
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => resolve(entry));
const browseRoots = [...new Set([...defaultBrowseRoots(homeDir), ...extraBrowseRoots])];
const uploadRoot = worker ? join(homeDir,".local","share","codex-cage","uploads") : join(appRoot,"tmp");
// Generated artifacts are readable via conversation links, not project browsing or terminals.
const imageRoots = [...new Set([...browseRoots, uploadRoot, resolve(tmpdir()), resolve("/tmp"), "/mnt/data"])];
const fileRoots = [...new Set([...imageRoots, defaultCwd])];
const reviewRoots = [resolve(configuredReviewRoot || defaultCwd)];
const clients = new Set<WebSocket>();
const sseClients = new Set<ServerResponse>();
const terminalSessions = new Map<WebSocket, ReturnType<typeof createTerminalSession>>();
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
const attention=new Attention();
const reviewDiffs = new ReviewDiffStore();
const liveSessions = new LiveSessionStore();
let serverStartedAt = 0;
const threadPaths = new Map<string, string>();
const codexHome = resolve(process.env.CODEX_HOME || join(homeDir, ".codex"));
const quotaHistory=worker?new QuotaHistory(codexHome):null;
const accountHealth=worker?new AccountHealth(codexHome):null;
if(accountHealth)setInterval(()=>{
  if(accountHealth.turns.size)accountHealth.snapshot();
},20000).unref();
let codexSessionsRoot = resolve(codexHome, "sessions");
let seq = 1;
let codex: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = "";
let connected = false;
let shuttingDown = false;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let httpClosed = false;
const accountLoader = createAccountIdentityLoader(async (refresh) => {
  const account = await request("account/read", { refreshToken: refresh });
  return resolveAccountIdentity(account);
});

function startCodex() {
  if (shuttingDown) return;
  if (codex && codex.exitCode === null) return;
  serverStartedAt = Date.now();
  const memoryConfig='mcp_servers.cage_memory={command='+JSON.stringify(process.execPath)+',args=['+JSON.stringify(join(appRoot,'memory-stdio.js'))+']}';
  const child = spawn("codex", ["-c",memoryConfig,"app-server", "--stdio", "-c", "features.default_mode_request_user_input=true"], {
    cwd: defaultCwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  codex = child;
  connected = false;
  stdoutBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    for (;;) {
      const pos = stdoutBuffer.indexOf("\n");
      if (pos < 0) break;
      const line = stdoutBuffer.slice(0, pos).trim();
      stdoutBuffer = stdoutBuffer.slice(pos + 1);
      if (!line) continue;
      try { handleCodex(JSON.parse(line)); }
      catch (error) { console.error("[codex-webui] invalid app-server JSON:", line, error); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => console.error("[codex app-server]", String(data).trimEnd()));
  child.on("exit", (code, signal) => {
    connected = false;
    accountHealth?.turns.clear();
    if (!hub) turnQueue.disconnected();
    accountLoader.invalidate();
    reviewDiffs.clear();
    broadcast({ type: "bridge/status", status: "disconnected", code, signal });
    for (const item of pending.values()) item.reject(new Error("Codex app-server exited"));
    pending.clear();
    attention.pending.clear();
    taskCenter.reset();
    if (codex === child) codex = null;
    if (shuttingDown) maybeFinishShutdown();
    else restartTimer = setTimeout(startCodex, 1000);
  });
  initialize().catch((error) => {
    console.error("[codex-webui] initialize failed", error);
    terminateCodex();
  });
}

function terminateCodex(signal: NodeJS.Signals = "SIGTERM") {
  const child = codex;
  if (!child || child.exitCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; }
    catch { /* Fall back to terminating the wrapper process. */ }
  }
  child.kill(signal);
}

function maybeFinishShutdown() {
  if (shuttingDown && httpClosed && !codex) process.exit(0);
}

function sendRaw(message: any) {
  if (shuttingDown) throw new Error("Codex WebUI is shutting down");
  startCodex();
  codex!.stdin.write(JSON.stringify(message) + "\n");
}

let memory: MemoryService | undefined;
function localMemory(){return memory ??= new MemoryService(homeDir)}
const threadProjects = hub ? null : new ThreadProjects(join(codexHome,'codex-cage','thread-projects.json'),browseRoots,homeDir);
async function request(method: string, params: any = {}): Promise<any> {
  return threadProjects ? threadProjects.call(method,params,nativeRequest) : nativeRequest(method,params);
}
async function nativeRequest(method: string, params: any = {}) {
  if (worker && ["thread/start","turn/start","turn/steer","thread/goal/set","thread/goal/clear"].includes(method)) {
    const info = await request("account/read");
    if (!info.account && info.requiresOpenaiAuth !== false) {
      broadcast({type:"codex/notification",payload:{method:"host/loginRequired",params:{}}});
      throw Object.assign(Error("账号未登录，任务已暂停。请在当前工作站重新登录。"),{code:"login_required"});
    }
  }
  if (["thread/start", "thread/resume", "thread/fork"].includes(method) && !params.experimentalPredictionMode) {
    const limits = await contextConfigFromCache(resolve(codexSessionsRoot, "../models_cache.json"));
    if (limits.model_context_window) params = { ...params, config: { ...params.config, ...limits } };
  }
  const capture=params.cageCapture===true;
  if(capture){params={...params};delete params.cageCapture}
  if(method==='turn/start' && params.threadId){
    try{
      if(!params.cwd)params={...params,cwd:(await request('thread/read',{threadId:params.threadId,includeTurns:false})).thread.cwd};
      params=await localMemory().attach(params);
    }catch{
      params={...params};delete params.cageMemoryRoot;
      console.warn('Local memory unavailable, continuing without recall');
    }
  }
  const id = seq++;
  sendRaw({ id, method, params });
  return new Promise<any>((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, 30000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        if(capture)try{localMemory().submitted(value?.turn?.id||value?.turnId,params)}catch{console.warn('Memory hook unavailable')}
        resolvePromise(value);
      },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
}

async function initialize() {
  const result = await request("initialize", {
    clientInfo: { name: "codex-webui", title: "Codex WebUI", version: "0.2.0" },
    capabilities: { experimentalApi: true },
  });
  sendRaw({ method: "initialized", params: {} });
  if (typeof result?.codexHome === "string") codexSessionsRoot = resolve(result.codexHome, "sessions");
  connected = true;
  broadcast({ type: "bridge/status", status: "connected", info: result });
}

const storage = hub ? null : accountState(homeDir,codexHome,worker);
const taskCenter=new TaskCenter(hub?null:join(codexHome,"codex-cage","tasks.json"));
const schedules = new Schedules(storage?.daily,reviewRoots,request);
setInterval(()=>{if(storage && connected) void schedules.tick().catch(console.error);},15000).unref();
const turnQueue = new TurnQueue(
  (params:any) => request("turn/start",{...params,cageCapture:true}),
  (params:any) => broadcast({ type:"codex/notification", payload:{method:"host/queue",params} }),
  storage?.queue
);
const editMessage = createMessageEditor(request,turnQueue);
function handleCodex(message: any) {
  if(worker && accessToken && message.id!==undefined && message.method==='item/tool/call'
      && historyTools.some(t=>t.name===message.params?.tool) && !message.params.namespace){
    const child=codex;
    void historyCall(accessToken,message.params).then(result=>{
      if(child && codex===child && !shuttingDown)sendRaw({id:message.id,result});
    }).catch(()=>console.warn('History tool reply unavailable'));
    return;
  }
  accountHealth?.observe(message);
  attention.observe(message);
  taskCenter.observe(message);
  if (message.id !== undefined && ("result" in message || "error" in message)) {
    const item = pending.get(Number(message.id));
    if (item) {
      pending.delete(Number(message.id));
      if (message.error) item.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
  }
  if (message.id !== undefined && message.method) {
    broadcast({ type: "codex/request", payload: message });
    return;
  }
  if (message.method) {
    if (["account/updated","account/login/completed"].includes(message.method)) accountLoader.invalidate();
    if (message.method === "turn/diff/updated") reviewDiffs.record(message.params || {});
    if (message.method === "item/fileChange/patchUpdated") recordFileChangeDiff(message.params || {});
    if (message.method === "item/completed" && message.params?.item?.type === "fileChange") {
      recordFileChangeDiff({ ...message.params, changes: message.params.item.changes });
    }
    if (message.method === "turn/started") turnQueue.started(message.params);
    if (message.method === "item/started" || message.method === "item/completed") {
      turnQueue.accepted(message.params);
    }
    if (message.method === "turn/completed") {
      void memory?.completed(message.params).catch(()=>console.warn('Local memory capture failed'));
      void turnQueue.completed(message.params);
      try { schedules.completed(message.params); } catch(error) { console.error(error); }
    }
    if (message.method === "turn/completed") notifyNtfyTurnCompleted(message.params || {});
    broadcast({ type: "codex/notification", payload: message });
  }
}

async function notifyNtfyTurnCompleted(params: any) {
  if (!ntfyTopic) return;
  const turnId = typeof params?.turn?.id === "string" ? params.turn.id : "";
  const threadId = typeof params?.threadId === "string" ? params.threadId : "";
  const body = `Codex task completed${threadId ? ` (thread ${threadId.slice(0, 8)})` : ""}`;
  try {
    await fetch(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, {
      method: "POST",
      headers: { Title: "Codex task completed", Tags: "white_check_mark", ...(turnId ? { "X-Turn-Id": turnId } : {}) },
      body,
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    console.error("ntfy notification failed:", error instanceof Error ? error.message : error);
  }
}

function recordFileChangeDiff({ threadId, turnId, changes }: any) {
  const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
  if (diff) reviewDiffs.record({ threadId, turnId, diff });
}

function recordReviewDiffsFromRpc(method: string, params: any, result: any) {
  if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
  const threadId = result?.thread?.id || params?.threadId;
  const turns = result?.thread?.turns || result?.data || [];
  if (typeof threadId !== "string" || !Array.isArray(turns)) return;
  for (const turn of turns) {
    const changes = (turn?.items || []).flatMap((item: any) => item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    const diff = unifiedDiffFromFileChanges(changes);
    if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
  }
}

function recordThreadPathsFromRpc(result: any) {
  const threads = [result?.thread, ...(Array.isArray(result?.data) ? result.data : [])].filter(Boolean);
  for (const thread of threads) {
    if (typeof thread?.id === "string" && typeof thread?.path === "string") threadPaths.set(thread.id, thread.path);
  }
}

async function readLiveThread(threadId: unknown) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  let path = threadPaths.get(threadId);
  if (!path) {
    const result = await request("thread/read", { threadId, includeTurns: false });
    recordThreadPathsFromRpc(result);
    path = threadPaths.get(threadId);
  }
  if (!path) return { active: false, turn: null, lastEventAt: null };
  const child = relative(codexSessionsRoot, resolve(path));
  const safePath = child && !child.startsWith("..") ? resolveSafeRegularFile(codexSessionsRoot, child) : null;
  if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
  return liveSessions.read(safePath, serverStartedAt);
}

function broadcast(data: any) {
  const text = JSON.stringify(data);
  for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(text);
  for (const client of sseClients) if (!client.writableEnded) client.write(`data: ${text}\n\n`);
}

async function dispatchBrowserMessage(message: any) {
  const id = message?.id;
  if (message?.type === "rpc") {
    try {
      if (!isAllowedBrowserRpcMethod(message.method)) throw new Error("RPC method is not available to browser clients");
      const params = message.params || {};
      if (worker && message.method === "account/logout" && turnQueue.hasWork()) {
        throw Error("请先完成当前账号的任务并处理待发队列。");
      }
      if (["plugin/installed","plugin/list","skills/list"].includes(message.method)) {
        params.cwds = (params.cwds || []).map((cwd:string) => resolveBrowsePath(cwd,browseRoots));
      }
      if (message.method === "thread/fork") {
        for (const key of Object.keys(params)) if (!["threadId","lastTurnId","beforeTurnId","cwd"].includes(key)) throw Error("Invalid fork option");
        if(params.cwd)params.cwd=resolveBrowsePath(params.cwd,reviewRoots);
        if(params.lastTurnId&&params.beforeTurnId)throw Error("请指定一个分叉位置。");
      }
      if(worker && message.method==="host/edit"){
        const auth=await request("account/read");
        if(!auth.account&&auth.requiresOpenaiAuth!==false)throw Error("请先登录当前账号。");
      }
      if(message.method==='host/queue' && params.action==='retry'){
        const {thread}=await request('thread/read',{threadId:params.threadId,includeTurns:true});
        if(thread.turns.some((turn:any)=>turn.items.some((item:any)=>item.type==='userMessage'&&item.clientId===params.id))){
          throw Error('这条消息已发送，请删除重复的待发记录。');
        }
        if(thread.status.type==='notLoaded')await request('thread/resume',{threadId:params.threadId,excludeTurns:true});
        else if(!['idle','systemError'].includes(thread.status.type))throw Error('请先等待当前任务结束。');
      }
      if(message.method==='host/memory'&&params.topic)throw Error('自动记忆仅由回合钩子写入。');
      if(message.method==='account/rateLimits/read'&&params.includeUsageHistory===true){
        const usage=await request(message.method,{});
        const estimate=await quotaHistory?.summary(usage).catch(()=>null);
        return {type:'rpc/result',id,result:{...usage,cageUsageEstimate:estimate}};
      }
      const result = message.method === 'host/memory' ? await localMemory().change(params)
        : message.method === 'host/thread/import' ? await importThread(params.threadId,codexSessionsRoot,request,turnQueue)
        : message.method === 'host/thread/project' ? await threadProjects!.change(params,request,turnQueue)
        : message.method === "host/edit" ? await editMessage(params)
         : message.method === "host/skill" ? await skillFile(params,{codexHome,roots:reviewRoots,request})
        : message.method === "host/mcp" ? await mcpAction(params,request)
        : message.method === "host/text" ? textFile(params,reviewRoots)
        : message.method === "host/schedules" ? await schedules.change(params)
        : message.method === "host/project" ? await projectAction(params,reviewRoots,async target=>{
            if(turnQueue.hasWork())return true;
            const {rows,partial}=await taskCenter.snapshot(request,attention);
            return partial||rows.some((r:any)=>{
              if(!["running","approval","question"].includes(r.status)||!r.cwd)return false;
              // Threads may still use the home-directory alias for this worktree.
              let cwd=r.cwd;
              try{cwd=projectDirectory(cwd,reviewRoots[0],homeDir)}catch{return true}
              return cwd===target||cwd.startsWith(target+"/");
            });
          })
        : message.method === "host/queue" ? turnQueue.change(params)
        : message.method === "host/thread/live"
        ? await readLiveThread(params.threadId)
        : await request(message.method, ['turn/start','turn/steer'].includes(message.method)?{...params,cageCapture:true}:params);
      if (message.method === "model/list") await addModelLimits(result.data, resolve(codexSessionsRoot, "../models_cache.json"));
      recordThreadPathsFromRpc(result);
      recordReviewDiffsFromRpc(message.method, params, result);
      return { type: "rpc/result", id, result };
    } catch (error) {
      return rpcErrorPayload(id, error);
    }
  }
  if (message?.type === "codex/response") {
    if (!Number.isSafeInteger(message.requestId)) throw new Error("Invalid Codex request id");
    sendRaw({ id: message.requestId, result: message.result });
    attention.pending.delete(message.requestId);
    return { type: "ack" };
  }
  if (message?.type === "codex/error") {
    if (!Number.isSafeInteger(message.requestId)) throw new Error("Invalid Codex request id");
    sendRaw({ id: message.requestId, error: message.error });
    attention.pending.delete(message.requestId);
    return { type: "ack" };
  }
  if (message?.type === "ping") return { type: "pong" };
  throw new Error("Unsupported browser bridge message");
}

async function handleClient(client: WebSocket, message: any) {
  try { client.send(JSON.stringify(await dispatchBrowserMessage(message))); }
  catch (error) { client.send(JSON.stringify(rpcErrorPayload(message?.id, error))); }
}

function readJsonBody(req: IncomingMessage, maxBytes = 256_000) {
  return new Promise<any>((resolvePromise, reject) => {
    let body = "", tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (tooLarge) return;
      if (Buffer.byteLength(body) + Buffer.byteLength(chunk) > maxBytes) { tooLarge = true; return; }
      body += chunk;
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) return reject(new Error("Bridge payload too large"));
      try { resolvePromise(JSON.parse(body || "{}")); }
      catch { reject(new Error("Invalid JSON payload")); }
    });
  });
}

function passwordSetupRequired() {
  return !localhostOnly && !authSecret;
}

function browserPasswordConfigured() {
  return Boolean(environmentPassword || managedPassword || accessToken);
}

function requestMatchesSecret(req: IncomingMessage, submittedPassword: string, expectedSecret: string | null) {
  if (!submittedPassword || !expectedSecret) return false;
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: `Bearer ${submittedPassword}`,
    accessToken: expectedSecret,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback: false,
  });
}

function validBrowserPassword(req: IncomingMessage, submittedPassword: string) {
  if (environmentPassword) return requestMatchesSecret(req, submittedPassword, environmentPassword);
  if (managedPassword) {
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) return false;
    return verifyStoredPassword(submittedPassword, managedPassword);
  }
  return requestMatchesSecret(req, submittedPassword, accessToken);
}

function sendAuthError(res: ServerResponse, status: number, error: string, extraHeaders: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error }));
}

function issueBrowserSession(req: IncomingMessage, res: ServerResponse) {
  if (!authSecret) throw new Error("Authentication is not configured");
  const session = createPasswordSession(authSecret);
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": passwordSessionCookie(session.token, { secure: Boolean((req.socket as any).encrypted) }),
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ ok: true }));
}

function encodeContentDispositionFilename(filename: string) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const mime: Record<string, string> = {
  ".webmanifest":"application/manifest+json",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

const server = createServer(async (req, res) => {
  let url: URL;
  try { url = new URL(req.url || "/", "http://localhost"); }
  catch {
    const body=JSON.stringify({error:"Invalid request URL"});
    res.writeHead(400, { "content-type": "application/json; charset=utf-8", "content-length":Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(body);
    return;
  }
  const appRoute = req.method === "GET" && (url.pathname === "/" || /^\/settings(?:\/[^/]+)?\/?$/.test(url.pathname));
  const loginAssets = new Set(["/", "/manifest.webmanifest", "/service-worker.js", "/index.html", "/style.css", "/favicon.svg", "/auth-bootstrap.js", "/standard-controls.js", "/i18n.js", "/codex-brand.js"]);
  if (url.pathname === "/api/auth/status") {
    const authenticated = isAuthorizedHttpRequest(req, authSecret, !hub&&!managedRemote);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({
      setupRequired: passwordSetupRequired() && !authenticated,
      passwordRequired: browserPasswordConfigured(),
      authenticated,
      ...(hub ? {multiAccount:true} : {}),
      ...(remoteHosts?.hosts.size ? {remoteProjects:true} : {}),
    }));
    return;
  }
  if (url.pathname === "/api/auth/setup") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch (error) {
      sendAuthError(res, 400, error instanceof Error ? error.message : "Invalid setup request");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (submittedPassword.length < 12 || submittedPassword.length > 256) {
      sendAuthError(res, 400, "Password must be between 12 and 256 characters");
      return;
    }
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) {
      sendAuthError(res, 403, "Password setup request was rejected");
      return;
    }
    if (!passwordSetupRequired() || passwordSetupInProgress) {
      sendAuthError(res, 409, "Password setup is no longer available");
      return;
    }
    passwordSetupInProgress = true;
    try {
      const credential = createStoredPassword(submittedPassword) as StoredPassword;
      saveStoredPassword(managedPasswordPath, credential);
      managedPassword = credential;
      authSecret = storedPasswordSessionSecret(credential);
      issueBrowserSession(req, res);
    } catch (error: any) {
      if (error?.code === "EEXIST") {
        try {
          managedPassword = loadStoredPassword(managedPasswordPath);
          authSecret = storedPasswordSessionSecret(managedPassword);
        } catch { /* Keep the original exclusive-create failure as the response. */ }
        sendAuthError(res, 409, "Password setup is no longer available");
      } else {
        console.error("[codex-webui] password setup failed", error);
        sendAuthError(res, 500, "Unable to save the password");
      }
    } finally {
      passwordSetupInProgress = false;
    }
    return;
  }
  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (!validBrowserPassword(req, submittedPassword)) {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    issueBrowserSession(req, res);
    return;
  }
  if (!isAuthorizedHttpRequest(req, authSecret, !hub&&!managedRemote)) {
    if (appRoute || loginAssets.has(url.pathname)) {
      const file = resolvePublicAsset(appRoute ? "/" : url.pathname, publicDir);
      if (file) {
        res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
        res.end(readFileSync(file));
        return;
      }
    }
    unauthorizedResponse(res);
    return;
  }
  if (url.pathname === '/api/remote-hosts' && req.method === 'GET') {
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify(remoteHosts?.list()||[]));return;
  }
  if (url.pathname.startsWith('/_remote/')) {
    try {
      const route=await remoteHosts?.route(url);
      if(!route){res.writeHead(404);res.end();return}
      forwardHttp(req,res,route);
    } catch {
      res.writeHead(503,{'content-type':'application/json'});
      res.end(JSON.stringify({error:'远程工作站不可用'}));
    }
    return;
  }
  if (hub) {
    if (url.pathname === "/api/provision") {
      await registry!.handle(req,res,readJsonBody);
      return;
    }
    if (url.pathname === "/api/profiles" && req.method === "GET") {
      if(existsSync(brokerSocket)) await registry!.refresh().catch(()=>{});
      res.writeHead(200, {"content-type":"application/json","cache-control":"no-store"});
      res.end(JSON.stringify(publicProfiles(hub)));
      return;
    }
    if (url.pathname === "/api/policy-dates" && req.method === "GET") {
      res.writeHead(200, {"content-type":"application/json","cache-control":"no-store"});
      res.end(JSON.stringify(await policyDates()));
      return;
    }
    const route = profileRoute(hub,url);
    if (route && route.path.split('?')[0] === '/api/rpc') {
      if(req.method !== 'POST'){res.writeHead(405);res.end();return}
      try {
        const message=await readJsonBody(req);
        const reply=await conversations!.dispatch(route.profile,message);
        res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
        res.end(JSON.stringify(reply));
      }catch{res.writeHead(400);res.end()}
      return;
    }
    if (route) { forwardHttp(req,res,route); return; }
    if (url.pathname.startsWith("/_profiles/") || url.pathname.startsWith("/api/")) {
      res.writeHead(404); res.end(); return;
    }
  }
  if (url.pathname === "/api/tasks" && req.method === "GET") {
    const headers={"content-type":"application/json","cache-control":"no-store"};
    try {
      if(!connected)throw Error("Disconnected");
      const data=await taskCenter.snapshot(request,attention);
      res.writeHead(200,headers);
      res.end(JSON.stringify(data));
    } catch {
      res.writeHead(503,headers);
      res.end(JSON.stringify({error:"工作站暂时不可用"}));
    }
    return;
  }
  if (url.pathname === "/api/attention" && req.method === "GET") {
    res.writeHead(200, {"content-type":"application/json","cache-control":"no-store"});
    res.end(JSON.stringify(attention.snapshot(url.searchParams.get("threadId"))));
    return;
  }
  if (worker && url.pathname === "/api/profile/activity" && req.method === "GET") {
    res.writeHead(200, {"content-type":"application/json","cache-control":"no-store"});
    res.end(JSON.stringify({connected, ...turnQueue.activity(),health:accountHealth?.snapshot()}));
    return;
  }
  if (worker && url.pathname === "/api/profile/signed-in" && req.method === "GET") {
    res.setHeader("cache-control","no-store");
    res.setHeader("content-type","application/json");
    try {
      const result=await request("account/read");
      res.end(JSON.stringify({ready:result.account?.type==="chatgpt"}));
    }catch{res.writeHead(503);res.end("{}");}
    return;
  }
  if (worker && url.pathname === "/api/profile/login" && req.method === "POST") {
    res.writeHead(200, {"content-type":"application/json","cache-control":"no-store"});
    try {
      const identity = await request("account/read");
      if (identity.account) throw Error("Account is in use");
      const result = await request("account/login/start",{type:"chatgpt"});
      if (result.type !== "chatgpt" || new URL(result.authUrl).protocol !== "https:") throw Error("Unexpected login response");
      res.end(JSON.stringify({url:result.authUrl}));
    } catch { res.end(JSON.stringify({error:"无法启动登录，请检查当前账号或在终端运行 codex login。"})); }
    return;
  }
  if (url.pathname === "/api/events") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.flushHeaders?.();
    res.write("retry: 1000\n\n");
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting" })}\n\n`);
    req.on("close", () => sseClients.delete(res));
    return;
  }
  if (url.pathname === "/api/rpc" || url.pathname === "/api/codex/respond") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const handoff=worker && url.pathname==='/api/rpc' && req.headers['x-cage-history']==='1';
      const payload = await readJsonBody(req,handoff?sharedRpcLimit:undefined);
      const message = url.pathname === "/api/rpc"
        ? { type: "rpc", id: payload.id, method: payload.method, params: payload.params || {} }
        : { type: payload.error ? "codex/error" : "codex/response", requestId: payload.requestId, result: payload.result, error: payload.error };
      const reply = await dispatchBrowserMessage(message);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(reply));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, codex: connected, version: "0.2.0" }));
    return;
  }
  if (url.pathname === "/api/config") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ home: homeDir, defaultCwd, reviewRoot: reviewRoots[0], desktopUrl: process.env.CODEX_WEBUI_DESKTOP_URL || null, browserUrl: process.env.CODEX_WEBUI_BROWSER_URL || null, projectless }));
    return;
  }
  if (url.pathname === "/api/workspace/context") {
    try {
      const context = readWorkspaceContext(url.searchParams.get("cwd") || defaultCwd, browseRoots);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(context));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/files/search") {
    try {
      const cwd = url.searchParams.get("cwd") || defaultCwd;
      const query = url.searchParams.get("query") || "";
      const items = await searchWorkspaceFiles(cwd, query, { allowedRoots: browseRoots, limit: 30 });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ cwd, query, items }));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/files/upload") {
    const reply = (status: number, payload: object) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", allow: "POST" });
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
    if (req.headers["content-type"] !== "application/octet-stream") {
      return reply(415, { error: "Expected a binary file upload" });
    }
    const maxBytes = 25 * 1024 * 1024;
    const name = basename((url.searchParams.get("name") || "").replaceAll("\\", "/"))
      .replace(/[\u0000-\u001f\u007f]/g, "_");
    if (!name || name === "." || name === ".." || Buffer.byteLength(name) > 255) {
      return reply(400, { error: "Invalid file name" });
    }
    if (Number(req.headers["content-length"]) > maxBytes) {
      req.resume();
      return reply(413, { error: "Files must be 25 MB or smaller" });
    }
    let directory: string | undefined;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBytes) {
          req.resume();
          return reply(413, { error: "Files must be 25 MB or smaller" });
        }
        chunks.push(chunk);
      }
      const root = uploadRoot;
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw new Error("Upload directory is unavailable");
      directory = await mkdtemp(join(root, "attachment-"));
      const path = join(directory, name);
      await writeFile(path, Buffer.concat(chunks, size), { flag: "wx", mode: 0o600 });
      reply(201, { path });
    } catch {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      reply(500, { error: "Could not save the attachment" });
    }
    return;
  }
  if (url.pathname === "/api/files/download" || url.pathname === "/api/images/local") {
    const image = url.pathname === "/api/images/local";
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" });
      res.end();
      return;
    }
    let fd: number | undefined;
    try {
      const options = {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: image ? imageRoots : fileRoots,
        artifact: { protectedPaths: [codexHome, managedPasswordPath] },
      };
      const path = url.searchParams.get("path");
      const file = image ? resolveLocalImage(path, options) : resolveLocalFile(path, options);
      fd = file.fd;
      const disposition = image ? "inline" : 'attachment; filename="download"';
      res.writeHead(200, {
        "content-type": file.contentType || "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": disposition + "; filename*=UTF-8''" + encodeContentDispositionFilename(file.filename),
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      if (req.method === "HEAD" || !file.size) { res.end(); return; }
      const stream = createReadStream(file.path, { fd, end: file.size - 1 });
      fd = undefined; // stream owns the checked descriptor
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const [status, reason] = artifactError(error);
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
        "x-cage-file-error": reason, "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: reason }));
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    return;
  }
  if (url.pathname === "/api/account" || url.pathname === "/api/account/avatar") {
    const proxied = Boolean(req.headers["x-forwarded-for"] || req.headers.forwarded || req.headers["x-real-ip"]);
    const localAccountAllowed = !proxied && isLocalAccountRequest(req.socket.remoteAddress, req.headers.host, req.headers["sec-fetch-site"] as string | undefined);
    const remoteAccountAllowed = remoteAccountIdentity && isAuthorizedHttpRequest(req, authSecret);
    if (!localAccountAllowed && !remoteAccountAllowed) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Account identity is available only on localhost" }));
      return;
    }
    try {
      const account = await accountLoader.get(url.searchParams.get("refresh") === "1");
      if (url.pathname === "/api/account") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(JSON.stringify(toPublicAccountIdentity(account)));
        return;
      }
      if (!account.imageUrl) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "No profile avatar" }));
        return;
      }
      const avatar = await fetchProfileAvatar(account.imageUrl);
      res.writeHead(200, {
        "content-type": avatar.contentType,
        "content-length": String(avatar.body.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      });
      res.end(avatar.body);
    } catch (error) {
      console.warn("[codex-webui] account request failed:", error instanceof Error ? error.message : String(error));
      if (url.pathname === "/api/account/avatar") {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "Profile avatar unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(toPublicAccountIdentity(await resolveAccountIdentity({ account: null, requiresOpenaiAuth: true }))));
    }
    return;
  }
  if (url.pathname === "/api/folders") {
    try {
      if (req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw Error("Expected JSON");
        const body = await readJsonBody(req, 16384);
        const result = body.action==='clone' ? await cloneProject(body,browseRoots,homeDir)
          : projectFolder(body.path, browseRoots, homeDir, true);
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
        return;
      }
      if (req.method !== "GET") { res.writeHead(405, { allow: "GET, POST" }); res.end(); return; }
      const workspaceRoot = url.searchParams.get("workspaceRoot");
      const roots = workspaceRoot ? [resolveBrowsePath(workspaceRoot, [...browseRoots, defaultCwd], homeDir)] : browseRoots;
      const input = url.searchParams.get("path") || workspaceRoot || "~";
      const preview = !workspaceRoot && url.searchParams.has("project") ? projectFolder(input, roots, homeDir) : null;
      const listing = preview?.missing ? preview : listFolders(resolveBrowsePath(input, roots, homeDir), roots, { includeFiles: Boolean(workspaceRoot) });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(listing));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/review/patch") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 2_000_000) req.destroy(new Error("Review patch payload too large"));
    });
    req.on("end", async () => {
      let requestPayload: ReturnType<typeof parseReviewPatchRequest> | null = null;
      let operationStarted = false;
      let success = false;
      try {
        const payload = JSON.parse(body || "{}");
        requestPayload = parseReviewPatchRequest(payload);
        const stored = reviewDiffs.begin(requestPayload.threadId, requestPayload.turnId, requestPayload.action);
        operationStarted = true;
        const threadResult = await request("thread/read", { threadId: requestPayload.threadId, includeTurns: false });
        const rawCwd = threadResult?.thread?.cwd;
        const cwd = rawCwd && projectDirectory(rawCwd,reviewRoots[0],homeDir);
        if (typeof cwd !== "string" || !cwd) throw new Error("Thread working directory is unavailable");
        const result = await applyReviewPatch({ cwd, diff: stored.diff, action: requestPayload.action }, reviewRoots);
        success = true;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      } finally {
        if (operationStarted && requestPayload) reviewDiffs.finish(requestPayload.threadId, requestPayload.turnId, requestPayload.action, success);
      }
    });
    return;
  }
  if (url.pathname.startsWith("/vendor/katex/")) {
    let relative;
    try { relative = decodeURIComponent(url.pathname.slice("/vendor/katex/".length)); }
    catch { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return; }
    const katexDir = resolve(appRoot, "node_modules/katex/dist");
    const file = resolveSafeRegularFile(katexDir, relative);
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "cache-control": "public, max-age=86400" });
    res.end(readFileSync(file));
    return;
  }
  if (url.pathname === "/vendor/xterm/xterm.css") {
    const xtermDir = resolve(appRoot, "node_modules/@xterm/xterm/css");
    const file = resolveSafeRegularFile(xtermDir, "xterm.css");
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=86400" });
    res.end(readFileSync(file));
    return;
  }
  const file = resolvePublicAsset(appRoute ? "/" : url.pathname, publicDir);
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
  }
  const body=readFileSync(file);
  res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "content-length":body.length, "cache-control": "no-store" });
  res.end(body);
});

const sseKeepalive = setInterval(() => {
  for (const client of sseClients) if (!client.writableEnded) client.write(": keepalive\n\n");
}, 25_000);
sseKeepalive.unref();

const wss = new WebSocketServer({ noServer: true });
const terminalWss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try { pathname = new URL(req.url || "/", "http://localhost").pathname; }
  catch { socket.destroy(); return; }
  if (pathname.startsWith('/_remote/')) {
    if (!remoteHosts || !isAuthorizedHttpRequest(req,authSecret,!hub)) {socket.destroy();return}
    void remoteHosts.route(new URL(req.url!, 'http://localhost'),true).then(route=>{
      if(!route||socket.destroyed){socket.destroy();return}
      wss.handleUpgrade(req,socket,head,client=>forwardSocket(client,route,null));
    }).catch(()=>socket.destroy());
    return;
  }
  if (hub) {
    const route = profileRoute(hub,new URL(req.url || "/", "http://localhost"),true);
    if (!route || !isAuthorizedHttpRequest(req,authSecret,false)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    wss.handleUpgrade(req,socket,head,client=>forwardSocket(client,route,conversations));
    return;
  }
  if ((pathname !== "/ws" && pathname !== "/terminal") || !isAuthorizedHttpRequest(req, authSecret,!managedRemote)) {
    const body = JSON.stringify({ error: "Authentication required" });
    socket.end([
      "HTTP/1.1 401 Unauthorized",
      "Connection: close",
      'WWW-Authenticate: Basic realm="Codex WebUI", charset="UTF-8"',
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"));
    return;
  }
  const target = pathname === "/terminal" ? terminalWss : wss;
  target.handleUpgrade(req, socket, head, client => target.emit("connection", client, req));
});
wss.on("connection", (client) => {
  clients.add(client);
  client.send(JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting" }));
  client.on("message", (raw) => {
    try { handleClient(client, JSON.parse(String(raw))); }
    catch (error) { client.send(JSON.stringify({ type: "rpc/error", error: String(error) })); }
  });
  client.on("close", () => clients.delete(client));
});
terminalWss.on("connection", (client, req) => {
  let terminal: ReturnType<typeof createTerminalSession> | null = null;
  try {
    const url = new URL(req.url || "/terminal", "http://localhost");
    const cwd = resolveTerminalCwd(url.searchParams.get("cwd"), browseRoots, defaultCwd);
    terminal = createTerminalSession({
      cwd,
      cols: 100,
      rows: 24,
      onData: data => { if (client.readyState === WebSocket.OPEN) client.send(data); },
      onExit: event => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(`\r\n[Process exited ${event.exitCode}]\r\n`);
          client.close(1000, "Terminal exited");
        }
      },
    });
    terminalSessions.set(client, terminal);
  } catch (error) {
    console.error("[codex-webui] terminal failed", error);
    client.close(1011, "Terminal unavailable");
    return;
  }
  client.on("message", (raw, isBinary) => {
    if (!terminal || raw.byteLength > 1_000_000) return;
    if (isBinary) {
      terminal.write(Buffer.from(raw as Buffer).toString("utf8"));
      return;
    }
    try {
      const resize = normalizeTerminalResize(JSON.parse(String(raw)));
      if (resize) terminal.resize(resize.cols, resize.rows);
    } catch { /* Terminal input is sent as binary; ignore malformed control frames. */ }
  });
  client.on("close", () => {
    terminalSessions.delete(client);
    terminal?.kill();
    terminal = null;
  });
  client.on("error", () => client.close());
});

const previewBuild = await Bun.build({ entrypoints: [resolve(publicDir, "preview.js")], outdir: publicDir, naming: "preview.bundle.js", target: "browser", format: "iife" });
if (!previewBuild.success) throw new Error(String(previewBuild.logs));
const frontendBuild = await Bun.build({
  entrypoints: [resolve(publicDir, "app.js")],
  outdir: publicDir,
  naming: "app.bundle.js",
  target: "browser",
  minify: false,
});
if (!frontendBuild.success) throw new Error(`Frontend build failed: ${frontendBuild.logs.join("\n")}`);

// Reconcile before accepting restored tabs that reconnect directly to a worker.
if (registry && existsSync(brokerSocket)) await registry.refresh().catch(()=>{
  console.warn("Account controller unavailable at startup, using configured profiles");
});
const historyServer=conversations ? serveHistory(conversations,host) : null;
if (!hub) startCodex();
server.listen(port, host, () => {
  console.log(`Codex WebUI listening on http://${host}:${port}`);
  if (passwordSetupRequired()) console.warn(`[codex-webui] LAN password setup is required; the first LAN visitor will create it in ${managedPasswordPath}`);
  if (!localhostOnly) {
    const addresses = Object.values(networkInterfaces()).flat().filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.family === "IPv4" && !entry.internal);
    for (const entry of addresses) console.log(`LAN: http://${entry.address}:${port} (authentication required)`);
  }
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  connected = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  remoteHosts?.close();
  historyServer?.stop(true);
  clearInterval(sseKeepalive);
  for (const item of pending.values()) item.reject(new Error("Codex WebUI is shutting down"));
  pending.clear();
  for (const client of clients) client.terminate();
  clients.clear();
  for (const client of sseClients) client.end();
  sseClients.clear();
  wss.close();
  for (const [client, terminal] of terminalSessions) { terminal.kill(); client.terminate(); }
  terminalSessions.clear();
  terminalWss.close();
  terminateCodex();
  server.close(() => { httpClosed = true; maybeFinishShutdown(); });
  server.closeAllConnections?.();
  const forceExit = setTimeout(() => {
    terminateCodex("SIGKILL");
    process.exit(0);
  }, 5000);
  forceExit.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// A managed worker belongs to its SSH connection. Stop it when the gateway
// disconnects so the next connection can bind the same remote port.
if(managedRemote){
  process.stdin.on('end',shutdown);
  process.stdin.resume();
}
