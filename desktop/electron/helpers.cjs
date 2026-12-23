const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const LEGACY_VOLUME = "E:\\DouK-Downloader_V5.8_Windows_X64\\Volume";

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function resolveVolume(env, userData, options = {}) {
  if (env && env.DOUK_VOLUME) return env.DOUK_VOLUME;
  const legacy = options.legacyPath || LEGACY_VOLUME;
  if (fs.existsSync(path.join(legacy, "settings.json"))) return legacy;
  const own = path.join(userData, "Volume");
  fs.mkdirSync(own, { recursive: true });
  return own;
}

function resolveSidecarPath({ isPackaged, resourcesPath, appPath, env }) {
  if (env && env.DOUK_SIDECAR) return env.DOUK_SIDECAR;
  if (isPackaged) return path.join(resourcesPath, "sidecar", "DouK-Sidecar.exe");
  return path.resolve(appPath, "..", "..", "build", "sidecar", "DouK-Sidecar.exe");
}

function buildSidecarArgs(volume, port, token) {
  return ["--volume", volume, "--port", String(port), "--token", token];
}

function newToken() {
  return crypto.randomBytes(24).toString("hex");
}

module.exports = {
  findFreePort,
  resolveVolume,
  resolveSidecarPath,
  buildSidecarArgs,
  newToken,
};
