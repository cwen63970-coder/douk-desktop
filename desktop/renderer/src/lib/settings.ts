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
      payload[key] = value;
    }
  }
  return payload;
}

const SAMPLE_CREATE_TIME = "2026-07-10 01.52.01";
const SAMPLE_TYPE = "图集";
const SAMPLE_NICKNAME = "Tsuki";
const SAMPLE_DESC = "婚纱都被你弄脏了";
const DEFAULT_NAME_FORMAT = "create_time type nickname desc";

function parseDescLength(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "") return 64;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 64;
  return Math.max(0, Math.trunc(num));
}

export interface NamePreview {
  root: string;
  dirs: string[];
  file: string;
  folderMode: boolean;
}

export function buildNamePreview(form: Record<string, unknown>, volume: string): NamePreview {
  const descLength = parseDescLength(form.desc_length);
  const desc = SAMPLE_DESC.slice(0, descLength);
  const rawFormat = typeof form.name_format === "string" ? form.name_format.trim() : "";
  const format = rawFormat || DEFAULT_NAME_FORMAT;
  const separator =
    form.split === null || form.split === undefined ? "-" : String(form.split);
  const tokens = format
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      switch (token) {
        case "create_time":
          return SAMPLE_CREATE_TIME;
        case "type":
          return SAMPLE_TYPE;
        case "nickname":
          return SAMPLE_NICKNAME;
        case "desc":
          return desc;
        default:
          return token;
      }
    });
  const name = tokens.join(separator);
  const folderMode = Boolean(form.folder_mode);
  const rootRaw = typeof form.root === "string" ? form.root.trim() : "";
  const root = rootRaw || volume;
  const folderName =
    (typeof form.folder_name === "string" ? form.folder_name.trim() : "") || "Download";
  const dirs = folderMode ? [folderName, name] : [folderName];
  const file = folderMode ? `${name}/${name}_1.jpeg` : `${name}_1.jpeg`;
  return { root, dirs, file, folderMode };
}
