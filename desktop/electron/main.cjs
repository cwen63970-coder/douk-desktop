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
  runtime = { port, token, volume };
  return runtime;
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
