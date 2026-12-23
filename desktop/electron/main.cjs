const { app, BrowserWindow, ipcMain, shell, clipboard } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const {
  findFreePort,
  resolveVolume,
  resolveSidecarPath,
  buildSidecarArgs,
  newToken,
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
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(__dirname, "..", "renderer", "dist", "index.html"));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.whenReady().then(async () => {
    try {
      await startSidecar();
    } catch (err) {
      console.error(err);
      app.quit();
      return;
    }
    ipcMain.handle("douk:config", () => runtime);
    ipcMain.handle("douk:openPath", async (_event, p) => shell.openPath(String(p || "")));
    ipcMain.handle("douk:showItemInFolder", async (_event, p) => {
      const target = String(p || "");
      if (!target) return false;
      if (fs.existsSync(target)) {
        shell.showItemInFolder(target);
        return true;
      }
      const dir = path.dirname(target);
      if (dir && dir !== target && fs.existsSync(dir)) {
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
