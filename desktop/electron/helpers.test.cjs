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
  newToken,
  isInsideVolume,
  resolveCandidatePath,
} = require("./helpers.cjs");

test("findFreePort returns a usable port", async () => {
  const port = await findFreePort();
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
});

test("resolveVolume prefers env, then legacy, then userData", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "douk-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assert.equal(
    resolveVolume({ DOUK_VOLUME: "X:/custom" }, tmp, { legacyPath: "Z:/nope" }),
    path.resolve("X:/custom"),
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

test("newToken returns 48 hex chars and is unique", () => {
  const a = newToken();
  const b = newToken();
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.match(b, /^[0-9a-f]{48}$/);
  assert.notEqual(a, b);
});

test("isInsideVolume validates paths against the volume", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "douk-vol-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const volume = path.join(tmp, "Volume");
  const sibling = path.join(tmp, "Volume2");
  fs.mkdirSync(path.join(volume, "downloads"), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });

  // Inside (including the volume root itself)
  assert.equal(isInsideVolume(volume, volume), true);
  assert.equal(isInsideVolume(path.join(volume, "downloads", "a.mp4"), volume), true);
  assert.equal(isInsideVolume(path.join(volume, "a", "..", "b.mp4"), volume), true);
  // Case-insensitive on win32
  if (process.platform === "win32") {
    assert.equal(isInsideVolume(path.join(volume.toUpperCase(), "downloads"), volume), true);
  }

  // Traversal escape (raw unnormalized strings, not path.join which pre-normalizes)
  assert.equal(isInsideVolume(volume + "/../outside.txt", volume), false);
  assert.equal(isInsideVolume(volume + "\\..\\outside.txt", volume), false);
  assert.equal(isInsideVolume(volume + "/downloads/../../Volume2/x", volume), false);
  // Sibling prefix must not match
  assert.equal(isInsideVolume(path.join(sibling, "x.mp4"), volume), false);
  assert.equal(isInsideVolume(path.join(tmp, "Volumex"), volume), false);
  // Relative paths rejected
  assert.equal(isInsideVolume("downloads/a.mp4", volume), false);
  assert.equal(isInsideVolume("..\\outside", volume), false);
  // UNC paths rejected
  assert.equal(isInsideVolume("\\\\server\\share\\Volume\\a.mp4", volume), false);
  assert.equal(isInsideVolume("//server/share/Volume/a.mp4", volume), false);
  // Non-strings / empty rejected
  assert.equal(isInsideVolume("", volume), false);
  assert.equal(isInsideVolume(null, volume), false);
  assert.equal(isInsideVolume(undefined, volume), false);
});

test("resolveCandidatePath resolves relative paths against the volume", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "douk-cand-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const volume = path.join(tmp, "Volume");
  const absolute = path.join(volume, "downloads", "a.mp4");
  // Absolute candidates pass through unchanged
  assert.equal(resolveCandidatePath(absolute, volume), absolute);
  // Relative candidates resolve against the volume and stay inside it
  const relative = resolveCandidatePath("downloads", volume);
  assert.equal(relative, path.join(volume, "downloads"));
  assert.equal(isInsideVolume(relative, volume), true);
  // Traversal still resolves and is then rejected by isInsideVolume
  const escaped = resolveCandidatePath("../outside", volume);
  assert.equal(isInsideVolume(escaped, volume), false);
  // Empty / nullish / NUL candidates rejected
  assert.equal(resolveCandidatePath("", volume), "");
  assert.equal(resolveCandidatePath(null, volume), "");
  assert.equal(resolveCandidatePath("downloads\0x", volume), "");
});
