const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  findFreePort,
  resolveVolume,
  resolveSidecarPath,
  buildSidecarArgs,
} = require("./helpers.cjs");

test("findFreePort returns a usable port", async () => {
  const port = await findFreePort();
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
});

test("resolveVolume prefers env, then legacy, then userData", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "douk-"));
  assert.equal(
    resolveVolume({ DOUK_VOLUME: "X:/custom" }, tmp, { legacyPath: "Z:/nope" }),
    "X:/custom",
  );
  const legacy = path.join(tmp, "legacy");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "settings.json"), "{}");
  assert.equal(resolveVolume({}, tmp, { legacyPath: legacy }), legacy);
  const own = resolveVolume({}, tmp, { legacyPath: path.join(tmp, "missing") });
  assert.equal(own, path.join(tmp, "Volume"));
  assert.ok(fs.existsSync(own));
});

test("buildSidecarArgs and resolveSidecarPath", () => {
  assert.deepEqual(buildSidecarArgs("V", 1234, "tok"), [
    "--volume", "V", "--port", "1234", "--token", "tok",
  ]);
  const dev = resolveSidecarPath({
    isPackaged: false, resourcesPath: "", appPath: "A:/repo/desktop", env: {},
  });
  assert.ok(dev.endsWith(path.join("build", "sidecar", "DouK-Sidecar.exe")));
  const prod = resolveSidecarPath({
    isPackaged: true, resourcesPath: "A:/res", appPath: "x", env: {},
  });
  assert.equal(prod, path.join("A:/res", "sidecar", "DouK-Sidecar.exe"));
  const override = resolveSidecarPath({
    isPackaged: true, resourcesPath: "A:/res", appPath: "x", env: { DOUK_SIDECAR: "B:/s.exe" },
  });
  assert.equal(override, "B:/s.exe");
});
