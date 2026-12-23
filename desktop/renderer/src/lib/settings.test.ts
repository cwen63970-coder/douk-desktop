import { describe, expect, it } from "vitest";
import { EDITABLE_KEYS, INT_KEYS, buildNamePreview, buildSettingsPayload } from "./settings";

const SAMPLE_NAME = "2026-07-10 01.52.01-图集-Tsuki-婚纱都被你弄脏了";

describe("settings helpers", () => {
  it("lists all 28 editable keys", () => {
    expect(EDITABLE_KEYS).toHaveLength(28);
    for (const key of ["run_command", "ffmpeg", "live_qualities", "chunk", "max_pages"]) {
      expect(EDITABLE_KEYS).toContain(key);
    }
    expect(INT_KEYS.has("timeout")).toBe(true);
    expect(INT_KEYS.has("root")).toBe(false);
  });

  it("builds a payload, truncating ints and skipping untouched nulls", () => {
    const payload = buildSettingsPayload({
      root: "",
      folder_name: "Download",
      timeout: 10.9,
      max_retry: "3",
      max_size: null,
      desc_length: "",
      name_length: undefined,
      truncate: Number.NaN,
      chunk: Number.POSITIVE_INFINITY,
      max_pages: 0,
      folder_mode: true,
      music: null,
      storage_format: "sql",
      ffmpeg: "C:/ffmpeg.exe",
      run_command: "",
      live_qualities: "原画",
      douyin_platform: false,
      not_a_key: "ignored",
    });
    expect(payload).toEqual({
      root: "",
      folder_name: "Download",
      timeout: 10,
      max_retry: 3,
      max_pages: 0,
      folder_mode: true,
      storage_format: "sql",
      ffmpeg: "C:/ffmpeg.exe",
      run_command: "",
      live_qualities: "原画",
      douyin_platform: false,
    });
    expect("max_size" in payload).toBe(false);
    expect("desc_length" in payload).toBe(false);
    expect("name_length" in payload).toBe(false);
    expect("truncate" in payload).toBe(false);
    expect("chunk" in payload).toBe(false);
    expect("music" in payload).toBe(false);
    expect("not_a_key" in payload).toBe(false);
  });

  it("truncates floats and negative zero-ish string ints", () => {
    expect(buildSettingsPayload({ desc_length: "64.8", name_length: 128.2 })).toEqual({
      desc_length: 64,
      name_length: 128,
    });
  });

  it("previews the default name with folder_mode off", () => {
    const preview = buildNamePreview(
      { folder_name: "Download", folder_mode: false, root: "" },
      "D:/Volume",
    );
    expect(preview).toEqual({
      root: "D:/Volume",
      dirs: ["Download"],
      file: `${SAMPLE_NAME}_1.jpeg`,
      folderMode: false,
    });
  });

  it("previews folder_mode on with root and name dir", () => {
    const preview = buildNamePreview(
      { folder_name: "MyFolder", folder_mode: true, root: "  D:\\Downloads  " },
      "D:/Volume",
    );
    expect(preview).toEqual({
      root: "D:\\Downloads",
      dirs: ["MyFolder", SAMPLE_NAME],
      file: `${SAMPLE_NAME}/${SAMPLE_NAME}_1.jpeg`,
      folderMode: true,
    });
  });

  it("falls back to Download folder and volume root", () => {
    const preview = buildNamePreview({ folder_name: "  ", root: "   " }, "D:/Volume");
    expect(preview.root).toBe("D:/Volume");
    expect(preview.dirs).toEqual(["Download"]);
    expect(preview.file).toBe(`${SAMPLE_NAME}_1.jpeg`);
  });

  it("supports custom name_format, split and desc_length", () => {
    const preview = buildNamePreview(
      {
        name_format: "nickname type desc custom",
        split: "_",
        desc_length: 4,
        folder_mode: false,
      },
      "D:/Volume",
    );
    expect(preview.file).toBe("Tsuki_图集_婚纱都被_custom_1.jpeg");
  });

  it("falls back to the default name_format when empty", () => {
    const preview = buildNamePreview({ name_format: "   ", split: " " }, "D:/Volume");
    expect(preview.file).toBe("2026-07-10 01.52.01 图集 Tsuki 婚纱都被你弄脏了_1.jpeg");
  });

  it("keeps default split when null and supports empty split", () => {
    expect(buildNamePreview({ name_format: "nickname desc", split: null }, "V").file).toBe(
      "Tsuki-婚纱都被你弄脏了_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "nickname desc", split: "" }, "V").file).toBe(
      "Tsuki婚纱都被你弄脏了_1.jpeg",
    );
  });
});
