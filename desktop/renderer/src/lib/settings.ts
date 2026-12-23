export const EDITABLE_KEYS = [
  "root",
  "folder_name",
  "name_format",
  "desc_length",
  "name_length",
  "date_format",
  "split",
  "folder_mode",
  "music",
  "truncate",
  "storage_format",
  "dynamic_cover",
  "static_cover",
  "proxy",
  "proxy_tiktok",
  "twc_tiktok",
  "download",
  "max_size",
  "chunk",
  "timeout",
  "max_retry",
  "max_pages",
  "original_quality",
  "douyin_platform",
  "tiktok_platform",
  "run_command",
  "ffmpeg",
  "live_qualities",
] as const;

export type EditableKey = (typeof EDITABLE_KEYS)[number];

export const INT_KEYS: ReadonlySet<string> = new Set<string>([
  "timeout",
  "max_retry",
  "max_size",
  "desc_length",
  "name_length",
  "truncate",
  "chunk",
  "max_pages",
]);

// Clearing these fields in the UI must not write an empty string to settings.json,
// because the engine treats empty values as invalid and falls back to defaults anyway.
const STRING_DEFAULTS: Partial<Record<EditableKey, string>> = {
  date_format: "%Y-%m-%d %H:%M:%S",
  name_format: "create_time type nickname desc",
  folder_name: "Download",
};

export function buildSettingsPayload(form: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const key of EDITABLE_KEYS) {
    const value = form[key];
    if (INT_KEYS.has(key)) {
      if (value === null || value === undefined || value === "") continue;
      const num = Number(value);
      if (!Number.isFinite(num)) continue;
      payload[key] = Math.trunc(num);
    } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      const fallback = STRING_DEFAULTS[key];
      if (typeof value === "string" && value.trim() === "" && fallback !== undefined) {
        payload[key] = fallback;
      } else {
        payload[key] = value;
      }
    }
  }
  return payload;
}

const NAME_KEYS = ["id", "desc", "create_time", "nickname", "uid", "mark", "type"] as const;
const NAME_KEY_SET: ReadonlySet<string> = new Set<string>(NAME_KEYS);
const DEFAULT_NAME_FORMAT = ["create_time", "type", "nickname", "desc"];
const DEFAULT_DATE_FORMAT = "%Y-%m-%d %H:%M:%S";

const SAMPLE_CREATE_TIME = { year: 2026, month: 7, day: 10, hour: 1, minute: 52, second: 1 };
const SAMPLE_TYPE = "图集";
const SAMPLE_NICKNAME = "Tsuki";
const SAMPLE_DESC = "婚纱都被你弄脏了 #日系 #温柔穿搭";
const SAMPLE_ID = "7660587505700185576";
const SAMPLE_UID = "98280364053163";
const SAMPLE_MARK = "";

// Exact keys of the engine's Cleaner.rule after set_rule(TEXT_REPLACEMENT, True):
// Windows illegal chars, NUL + \t\n\r\v\f (whitespace[1:]), and NBSP from
// TEXT_REPLACEMENT ({"\u00a0": " "}). Plain space is NOT in the rule.
const ILLEGAL_SPLIT_RE = /[\x00\t\n\x0b\x0c\r"*\/:<>?\\|\u00a0]/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

// Mirrors Python's strftime for the directives the desktop exposes; unknown
// directives are kept verbatim.
function formatSampleDate(dateFormat: string): string {
  const parts = new Map<string, string>([
    ["Y", String(SAMPLE_CREATE_TIME.year)],
    ["y", pad2(SAMPLE_CREATE_TIME.year % 100)],
    ["m", pad2(SAMPLE_CREATE_TIME.month)],
    ["d", pad2(SAMPLE_CREATE_TIME.day)],
    ["H", pad2(SAMPLE_CREATE_TIME.hour)],
    ["M", pad2(SAMPLE_CREATE_TIME.minute)],
    ["S", pad2(SAMPLE_CREATE_TIME.second)],
    ["%", "%"],
  ]);
  let out = "";
  for (let i = 0; i < dateFormat.length; i += 1) {
    const char = dateFormat[i];
    if (char === "%" && i + 1 < dateFormat.length) {
      const code = dateFormat[i + 1];
      const replacement = parts.get(code);
      out += replacement !== undefined ? replacement : `%${code}`;
      i += 1;
    } else {
      out += char;
    }
  }
  return out;
}

// Approximation of upstream tools.truncate.is_chinese_char: CJK ideographs are
// double-width, everything else is single-width.
function charWidth(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  if (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2ebef)
  ) {
    return 2;
  }
  return 1;
}

function truncateWidth(text: string, length: number): string {
  let count = 0;
  let result = "";
  for (const char of text) {
    count += charWidth(char);
    if (count > length) break;
    result += char;
  }
  return result;
}

// Port of upstream tools.truncate.beautify_string.
function beautifyString(text: string, length: number): string {
  let count = 0;
  let exceeded = false;
  for (const char of text) {
    count += charWidth(char);
    if (count > length) {
      exceeded = true;
      break;
    }
  }
  if (!exceeded) return text;
  const half = Math.floor(length / 2);
  const start = truncateWidth(text, half);
  const reversedEnd = truncateWidth(Array.from(text).reverse().join(""), half);
  const end = Array.from(reversedEnd).reverse().join("");
  return `${start}...${end}`;
}

// Approximation of upstream tools.cleaner.Cleaner.filter_name (including the
// engine's TEXT_REPLACEMENT mapping NBSP -> space).
function filterName(text: string): string {
  return text
    .replace(/:/g, ".")
    .replace(/[\x00-\x1F\x7F]/g, "")
    .replace(/[/\\|<>"?*]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
}

function parseNameFormat(raw: unknown): string[] {
  const text = typeof raw === "string" ? raw : "";
  const tokens = text.trim().split(" ");
  if (tokens.every((token) => NAME_KEY_SET.has(token))) return tokens;
  return [...DEFAULT_NAME_FORMAT];
}

function parseSplit(raw: unknown): string {
  if (raw === null || raw === undefined) return "-";
  const separator = String(raw);
  return ILLEGAL_SPLIT_RE.test(separator) ? "-" : separator;
}

// Mirrors upstream Parameter.__check_number_value: non-integers and values
// below the minimum fall back to the default.
function parseWidth(raw: unknown, minimum: number, fallback: number): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < minimum) return fallback;
  return num;
}

export interface NamePreview {
  root: string;
  dirs: string[];
  file: string;
  folderMode: boolean;
}

export function buildNamePreview(form: Record<string, unknown>, volume: string): NamePreview {
  const descLength = parseWidth(form.desc_length, 16, 64);
  const nameLength = parseWidth(form.name_length, 32, 128);

  const rawDateFormat = typeof form.date_format === "string" ? form.date_format : "";
  const dateFormat = rawDateFormat.trim() ? rawDateFormat : DEFAULT_DATE_FORMAT;

  const data: Record<string, string> = {
    id: SAMPLE_ID,
    desc: beautifyString(SAMPLE_DESC, descLength),
    create_time: formatSampleDate(dateFormat),
    nickname: SAMPLE_NICKNAME,
    uid: SAMPLE_UID,
    mark: SAMPLE_MARK,
    type: SAMPLE_TYPE,
  };

  const nameKeys = parseNameFormat(form.name_format);
  const separator = parseSplit(form.split);
  const joined = nameKeys.map((key) => data[key] ?? "").join(separator);
  // Upstream generate_detail_name falls back to the work id when the filtered name is empty.
  const cleanedName = filterName(joined) || SAMPLE_ID;
  const name = beautifyString(cleanedName, nameLength);

  const rawFolderName = typeof form.folder_name === "string" ? form.folder_name : "";
  const folderName = filterName(rawFolderName) || "Download";
  const folderMode = Boolean(form.folder_mode);
  const rootRaw = typeof form.root === "string" ? form.root.trim() : "";
  const root = rootRaw || volume;
  const dirs = folderMode ? [folderName, name] : [folderName];
  const file = folderMode ? `${name}/${name}_1.jpeg` : `${name}_1.jpeg`;
  return { root, dirs, file, folderMode };
}
