import { describe, expect, it } from "vitest";
import { EDITABLE_KEYS, INT_KEYS, buildNamePreview, buildSettingsPayload } from "./settings";

// Default format "%Y-%m-%d %H:%M:%S" formatted for 2026-07-10 01:52:01, then
// filter_name turns the time colons into dots.
const DEFAULT_NAME = "2026-07-10 01.52.01-图集-Tsuki-婚纱都被你弄脏了";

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

  it("substitutes defaults when required string fields are cleared", () => {
    const payload = buildSettingsPayload({
      date_format: "   ",
      name_format: "",
      folder_name: " ",
      root: "",
      split: "",
      storage_format: "",
      proxy: "",
      proxy_tiktok: "",
      twc_tiktok: "",
      ffmpeg: "",
      run_command: "",
      live_qualities: "",
    });
    expect(payload).toEqual({
      date_format: "%Y-%m-%d %H:%M:%S",
      name_format: "create_time type nickname desc",
      folder_name: "Download",
      root: "",
      split: "",
      storage_format: "",
      proxy: "",
      proxy_tiktok: "",
      twc_tiktok: "",
      ffmpeg: "",
      run_command: "",
      live_qualities: "",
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
      file: `${DEFAULT_NAME}_1.jpeg`,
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
      dirs: ["MyFolder", DEFAULT_NAME],
      file: `${DEFAULT_NAME}/${DEFAULT_NAME}_1.jpeg`,
      folderMode: true,
    });
  });

  it("falls back to Download folder and volume root", () => {
    const preview = buildNamePreview({ folder_name: "  ", root: "   " }, "D:/Volume");
    expect(preview.root).toBe("D:/Volume");
    expect(preview.dirs).toEqual(["Download"]);
    expect(preview.file).toBe(`${DEFAULT_NAME}_1.jpeg`);
  });

  it("sanitizes folder_name and falls back to Download", () => {
    expect(buildNamePreview({ folder_name: "" }, "V").dirs).toEqual(["Download"]);
    expect(buildNamePreview({ folder_name: "   " }, "V").dirs).toEqual(["Download"]);
    expect(buildNamePreview({ folder_name: "/\\:*?" }, "V").dirs).toEqual(["Download"]);
    expect(buildNamePreview({ folder_name: "a:b/c" }, "V").dirs).toEqual(["a.bc"]);
  });

  it("supports custom name_format, split and desc_length", () => {
    const preview = buildNamePreview(
      {
        name_format: "nickname type desc",
        split: "_",
        desc_length: 8,
        folder_mode: false,
      },
      "D:/Volume",
    );
    expect(preview.file).toBe("Tsuki_图集_婚纱...脏了_1.jpeg");
  });

  it("falls back to the default name_format when invalid or empty", () => {
    const expected = `${DEFAULT_NAME}_1.jpeg`;
    expect(buildNamePreview({ name_format: "" }, "V").file).toBe(expected);
    expect(buildNamePreview({ name_format: "   " }, "V").file).toBe(expected);
    // Upstream splits on a single space, so double spaces yield an invalid token.
    expect(buildNamePreview({ name_format: "nickname  desc" }, "V").file).toBe(expected);
    expect(buildNamePreview({ name_format: "nickname custom" }, "V").file).toBe(expected);
  });

  it("formats create_time with date_format and strips illegal characters", () => {
    expect(
      buildNamePreview({ name_format: "create_time", date_format: "%Y%m%d_%H%M%S" }, "V").file,
    ).toBe("20260710_015201_1.jpeg");
    // Unknown directives stay verbatim; "/" is stripped and ":" becomes ".".
    expect(
      buildNamePreview(
        { name_format: "create_time", date_format: "%y/%m/%d %H:%M %% %q" },
        "V",
      ).file,
    ).toBe("260710 01.52 % %q_1.jpeg");
    // Empty or blank date_format falls back to the default format.
    expect(buildNamePreview({ name_format: "create_time", date_format: "" }, "V").file).toBe(
      "2026-07-10 01.52.01_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "create_time", date_format: "   " }, "V").file).toBe(
      "2026-07-10 01.52.01_1.jpeg",
    );
  });

  it("truncates desc by CJK width using beautify_string rules", () => {
    // 8 CJK chars = width 16: fits exactly at 16, truncated at 8 (half = 4).
    expect(buildNamePreview({ name_format: "desc", desc_length: 16 }, "V").file).toBe(
      "婚纱都被你弄脏了_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "desc", desc_length: 8 }, "V").file).toBe(
      "婚纱...脏了_1.jpeg",
    );
    // Odd half rounds down: width 3 keeps only one CJK char on each side.
    expect(buildNamePreview({ name_format: "desc", desc_length: 6 }, "V").file).toBe(
      "婚...了_1.jpeg",
    );
  });

  it("truncates the final name by name_length using beautify_string", () => {
    const preview = buildNamePreview({ name_length: 32 }, "V");
    expect(preview.file).toBe("2026-07-10 01.52...婚纱都被你弄脏了_1.jpeg");
  });

  it("supports id, uid and mark tokens", () => {
    const preview = buildNamePreview({ name_format: "id mark uid type" }, "V");
    expect(preview.file).toBe("7660587505700185576--98280364053163-图集_1.jpeg");
  });

  it("falls back to the work id when the filtered name is empty", () => {
    const preview = buildNamePreview({ name_format: "mark" }, "V");
    expect(preview.file).toBe("7660587505700185576_1.jpeg");
  });

  it("falls back to the default split when the separator is illegal", () => {
    expect(buildNamePreview({ name_format: "nickname type", split: "/" }, "V").file).toBe(
      "Tsuki-图集_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "nickname type", split: ":" }, "V").file).toBe(
      "Tsuki-图集_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "nickname type", split: "\t" }, "V").file).toBe(
      "Tsuki-图集_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "nickname type", split: "_" }, "V").file).toBe(
      "Tsuki_图集_1.jpeg",
    );
    // Explicit empty split stays empty; missing/null split uses "-".
    expect(buildNamePreview({ name_format: "nickname type", split: "" }, "V").file).toBe(
      "Tsuki图集_1.jpeg",
    );
    expect(buildNamePreview({ name_format: "nickname type", split: null }, "V").file).toBe(
      "Tsuki-图集_1.jpeg",
    );
  });
});
