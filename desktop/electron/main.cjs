const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const {
  findFreePort,
  resolveVolume,
  resolveSidecarPath,
  buildSidecarArgs,
  newToken,
  isInsideVolume,
  resolveCandidatePath,
} = require("./helpers.cjs");

let sidecarProcess = null;
let sidecarExit = null;
let sidecarStderr = "";
let runtime = null;

const STDERR_LIMIT = 4096;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LOGIN_CONFIG = {
  douyin: {
    label: "抖音",
    url: "https://www.douyin.com/",
    domain: "douyin.com",
    cookieNames: ["sessionid_ss", "sessionid"],
    selfUrl: "https://www.douyin.com/user/self",
  },
  tiktok: {
    label: "TikTok",
    url: "https://www.tiktok.com/login",
    domain: "tiktok.com",
    cookieNames: ["sessionid_ss", "sessionid", "sid_tt"],
    selfUrl: null,
  },
};

function appendStderr(chunk) {
  sidecarStderr += chunk.toString();
  if (sidecarStderr.length > STDERR_LIMIT) {
    sidecarStderr = sidecarStderr.slice(-STDERR_LIMIT);
  }
}

function stderrHint() {
  const tail = sidecarStderr.trim();
  return tail ? `\n--- sidecar stderr (tail) ---\n${tail}` : "";
}

async function waitForHealth(port, token, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (sidecarExit) {
      throw new Error(
        `DouK sidecar exited before becoming healthy (code=${sidecarExit.code}, signal=${sidecarExit.signal})${stderrHint()}`,
      );
    }
    if (sidecarProcess && sidecarProcess.exitCode !== null) {
      throw new Error(
        `DouK sidecar exited before becoming healthy (code=${sidecarProcess.exitCode})${stderrHint()}`,
      );
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "X-Desktop-Token": token },
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return true;
    } catch (err) {
      // sidecar not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function startSidecar() {
  const port = await findFreePort();
  const token = newToken();
  const volume = resolveVolume(process.env, app.getPath("userData"));
  const exe = resolveSidecarPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    env: process.env,
  });
  if (!fs.existsSync(exe)) {
    throw new Error(`Sidecar executable not found: ${exe}`);
  }
  sidecarExit = null;
  sidecarStderr = "";
  sidecarProcess = spawn(exe, buildSidecarArgs(volume, port, token), {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (sidecarProcess.stderr) {
    sidecarProcess.stderr.on("data", appendStderr);
  }
  sidecarProcess.on("error", (err) => {
    appendStderr(`\n[spawn error] ${err && err.message ? err.message : String(err)}\n`);
    sidecarExit = { code: null, signal: null, error: err };
  });
  sidecarProcess.on("exit", (code, signal) => {
    sidecarExit = { code, signal };
    sidecarProcess = null;
  });
  const ready = await waitForHealth(port, token);
  if (!ready) {
    throw new Error(`DouK sidecar failed to start (timed out waiting for /health)${stderrHint()}`);
  }
  runtime = { port, token, volume, startedAt: new Date().toISOString() };
  return runtime;
}

async function stopSidecar() {
  const proc = sidecarProcess;
  runtime = null;
  if (!proc) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    proc.once("exit", finish);
    try {
      proc.kill();
    } catch (err) {
      finish();
    }
    setTimeout(() => {
      if (!settled) {
        try {
          proc.kill();
        } catch (err) {
          // ignore
        }
        finish();
      }
    }, 4000);
  });
  sidecarProcess = null;
}

async function openLoginWindow(platform, parent) {
  const conf = LOGIN_CONFIG[platform];
  if (!conf) return { ok: false, error: "不支持的平台" };
  const partition = `douk-login-${platform}-${Date.now()}`;
  const win = new BrowserWindow({
    width: 520,
    height: 780,
    parent: parent || undefined,
    title: `登录${conf.label}`,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setUserAgent(BROWSER_UA);
  win.webContents.setWindowOpenHandler(({ url }) =>
    /^https:\/\//i.test(url) ? { action: "allow" } : { action: "deny" },
  );
  const ses = win.webContents.session;
  return await new Promise((resolve) => {
    let finished = false;
    let pollTimer = null;
    let timeoutTimer = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (!win.isDestroyed()) win.close();
      resolve(result);
    };
    win.on("closed", () => finish({ ok: false, cancelled: true }));
    timeoutTimer = setTimeout(
      () => finish({ ok: false, cancelled: true, error: "登录超时，请重试" }),
      5 * 60 * 1000,
    );
    pollTimer = setInterval(async () => {
      if (finished || win.isDestroyed()) return;
      try {
        const cookies = await ses.cookies.get({ domain: conf.domain });
        const logged = cookies.some((c) => conf.cookieNames.includes(c.name) && c.value);
        if (!logged) return;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        await new Promise((r) => setTimeout(r, 1500));
        let profile = {};
        if (conf.selfUrl && !win.isDestroyed()) {
          try {
            await win.loadURL(conf.selfUrl);
            await new Promise((r) => setTimeout(r, 2500));
            if (!win.isDestroyed()) {
              profile = await win.webContents.executeJavaScript(`(() => {
                try {
                  const href = location.href || "";
                  const m = href.match(/\\/user\\/([^/?#]+)/);
                  let sec_uid = m ? decodeURIComponent(m[1]) : "";
                  if (!/^MS4w[A-Za-z0-9_-]{20,}$/.test(sec_uid)) sec_uid = "";
                  const pick = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || "").trim() : ""; };
                  const title = document.title || "";
                  let nickname = pick('[data-e2e="user-name"]') || pick("h1") || "";
                  if (!nickname && title.includes("的抖音主页")) nickname = title.split("的抖音主页")[0].trim();
                  if (!nickname && title.includes("的主页")) nickname = title.split("的主页")[0].trim();
                  const img = document.querySelector('[data-e2e="user-avatar"] img') || document.querySelector('img[src*="aweme-avatar"]') || document.querySelector('img[src*="douyinpic"]');
                  const avatar = img && img.src ? img.src : "";
                  return { sec_uid, nickname, avatar };
                } catch (err) { return {}; }
              })()`);
            }
          } catch (err) {
            profile = {};
          }
        }
        const all = await ses.cookies.get({ domain: conf.domain });
        const map = {};
        for (const c of all) {
          if (c.name && c.value && !(c.name in map)) map[c.name] = c.value;
        }
        finish({ ok: true, cookies: map, ...profile });
      } catch (err) {
        // keep polling until logged in / closed / timeout
      }
    }, 1000);
    win.loadURL(conf.url).catch(() => {});
  });
}

async function checkReachability(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(6000),
      headers: { "User-Agent": BROWSER_UA },
    });
    return { ok: res.status < 500, ms: Date.now() - started, detail: `HTTP ${res.status}` };
  } catch (err) {
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, ms: Date.now() - started, detail: timeout ? "超时" : "无法连接" };
  }
}

async function runDiagnostics(options = {}) {
  const items = [];
  {
    const started = Date.now();
    let ok = false;
    let detail = "无法连接";
    try {
      const res = await fetch(`http://127.0.0.1:${runtime.port}/health`, {
        headers: { "X-Desktop-Token": runtime.token },
        signal: AbortSignal.timeout(3000),
      });
      ok = res.ok;
      detail = ok ? "正常" : `HTTP ${res.status}`;
    } catch (err) {
      detail = "无法连接";
    }
    items.push({ key: "sidecar", label: "后台服务可达", ok, ms: Date.now() - started, detail });
  }
  {
    const proxy = String(options.proxy || "").trim();
    const proxyTikTok = String(options.proxy_tiktok || "").trim();
    const configured = [proxy, proxyTikTok].filter(Boolean);
    items.push({
      key: "proxy",
      label: "代理配置",
      ok: true,
      ms: 0,
      detail: configured.length ? `已配置：${configured.join(" / ")}` : "未配置，跟随系统代理",
    });
  }
  const douyin = await checkReachability("https://www.douyin.com/");
  items.push({ key: "douyin", label: "抖音可达", ...douyin });
  const tiktok = await checkReachability("https://www.tiktok.com/");
  items.push({ key: "tiktok", label: "TikTok 可达", ...tiktok });
  return { checkedAt: new Date().toISOString(), items };
}

function runtimeInfo() {
  return {
    port: runtime ? runtime.port : null,
    volume: runtime ? runtime.volume : null,
    pid: sidecarProcess ? sidecarProcess.pid : null,
    startedAt: runtime ? runtime.startedAt : null,
    tokenConfigured: Boolean(runtime && runtime.token),
    packaged: app.isPackaged,
    version: app.getVersion(),
  };
}

async function allowedRoots() {
  if (!runtime) return [];
  const roots = [runtime.volume];
  try {
    const res = await fetch(`http://127.0.0.1:${runtime.port}/api/settings`, {
      headers: { "X-Desktop-Token": runtime.token },
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const data = await res.json();
      const root = data && data.root;
      if (typeof root === "string" && root.trim() !== "") {
        roots.push(path.resolve(runtime.volume, root));
      }
    }
  } catch (err) {
    // fail closed: only the volume itself is allowed
  }
  return roots;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#fdf8f4",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const allowedOrigin = devUrl ? new URL(devUrl).origin : null;
  const allowedFileHref = devUrl
    ? null
    : pathToFileURL(path.join(__dirname, "..", "renderer", "dist", "index.html")).href;

  const isAllowedUrl = (rawUrl) => {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (err) {
      return false;
    }
    if (devUrl) {
      return parsed.origin === allowedOrigin;
    }
    if (parsed.protocol !== "file:") return false;
    parsed.hash = "";
    parsed.search = "";
    return parsed.href === allowedFileHref;
  };

  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });
  win.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(__dirname, "..", "renderer", "dist", "index.html"));
}

function reportStartupError(err) {
  const message = err && err.stack ? err.stack : String(err);
  console.error(err);
  try {
    dialog.showErrorBox("DouK Desktop", message);
  } catch (dialogErr) {
    // ignore dialog failures
  }
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      try {
        await startSidecar();
      } catch (err) {
        reportStartupError(err);
        return;
      }
      ipcMain.handle("douk:config", () => runtime);
      ipcMain.handle("douk:openPath", async (_event, p) => {
        const target = resolveCandidatePath(String(p || ""), runtime ? runtime.volume : "");
        const roots = await allowedRoots();
        if (!target || !roots.some((r) => isInsideVolume(target, r))) {
          return "Path is outside the DouK volume";
        }
        return shell.openPath(target);
      });
      ipcMain.handle("douk:showItemInFolder", async (_event, p) => {
        const target = resolveCandidatePath(String(p || ""), runtime ? runtime.volume : "");
        const roots = await allowedRoots();
        if (!target || !roots.some((r) => isInsideVolume(target, r))) return false;
        if (fs.existsSync(target)) {
          shell.showItemInFolder(target);
          return true;
        }
        const dir = path.dirname(target);
        if (dir && dir !== target && roots.some((r) => isInsideVolume(dir, r)) && fs.existsSync(dir)) {
          const err = await shell.openPath(dir);
          return !err;
        }
        return false;
      });
      ipcMain.handle("douk:copyText", (_event, text) => {
        clipboard.writeText(String(text || ""));
        return true;
      });
      ipcMain.handle("douk:readClipboard", () => clipboard.readText());
      ipcMain.handle("douk:login", (event, platform) =>
        openLoginWindow(String(platform || ""), BrowserWindow.fromWebContents(event.sender)),
      );
      ipcMain.handle("douk:chooseDirectory", async (event) => {
        const parent = BrowserWindow.fromWebContents(event.sender);
        const res = await dialog.showOpenDialog(parent, {
          title: "选择保存目录",
          properties: ["openDirectory", "createDirectory"],
        });
        if (res.canceled || !res.filePaths.length) return { canceled: true, path: "" };
        return { canceled: false, path: res.filePaths[0] };
      });
      ipcMain.handle("douk:diagnostics", (_event, options) => runDiagnostics(options || {}));
      ipcMain.handle("douk:runtimeInfo", () => runtimeInfo());
      ipcMain.handle("douk:restartSidecar", async () => {
        try {
          await stopSidecar();
          await startSidecar();
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      });
      createWindow();
      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      });
    })
    .catch((err) => {
      reportStartupError(err);
    });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("before-quit", () => {
    if (sidecarProcess) {
      try {
        sidecarProcess.kill();
      } catch (err) {
        // ignore
      }
    }
  });
}
