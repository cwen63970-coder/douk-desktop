export type JobStatus =
  | "queued" | "parsing" | "collecting" | "running"
  | "completed" | "partial" | "failed" | "cancelled";

export interface Job {
  id: string;
  source_text: string;
  kind: string;
  platform: string;
  status: JobStatus;
  total: number;
  success: number;
  skipped: number;
  failed: number;
  error?: string | null;
  options?: Record<string, unknown>;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  items?: JobItem[];
}

export interface JobItem {
  job_id: string;
  aweme_id: string;
  title?: string;
  type?: string;
  status: string;
  reason?: string | null;
  file_path?: string | null;
}

export interface Work {
  aweme_id: string;
  title: string;
  author: string;
  author_id: string;
  media_type: string;
  create_time: string;
  save_time: string;
  file_path: string;
  file_format: string;
  file_size: number;
  is_original: number;
  source_job_id: string;
}

export interface Stats {
  saved: number;
  in_progress: number;
  needs_attention: number;
}

export interface ParsedLink {
  platform: "douyin" | "tiktok";
  kind: "detail" | "account" | "mix";
  ids?: string[];
  sec_uid?: string;
  mix_ref?: string;
  mix_title?: string;
  is_mix?: boolean;
  url?: string;
}

export interface SettingsMeta {
  volume: string;
  has_douyin_cookie: boolean;
  has_douyin_login: boolean;
  has_tiktok_cookie: boolean;
  has_tiktok_login: boolean;
  settings_error?: string;
}

export interface AppSettings {
  root?: string | null;
  folder_name?: string | null;
  name_format?: string | null;
  desc_length?: number | null;
  name_length?: number | null;
  date_format?: string | null;
  split?: string | null;
  folder_mode?: boolean | null;
  music?: boolean | null;
  truncate?: number | null;
  storage_format?: string | null;
  dynamic_cover?: boolean | null;
  static_cover?: boolean | null;
  proxy?: string | null;
  proxy_tiktok?: string | null;
  twc_tiktok?: string | null;
  download?: boolean | null;
  max_size?: number | null;
  chunk?: number | null;
  timeout?: number | null;
  max_retry?: number | null;
  max_pages?: number | null;
  original_quality?: boolean | null;
  douyin_platform?: boolean | null;
  tiktok_platform?: boolean | null;
  run_command?: string | null;
  ffmpeg?: string | null;
  live_qualities?: string | null;
  owner_url?: string;
  _meta: SettingsMeta;
  [key: string]: unknown;
}

export interface RuntimeConfig {
  port: number;
  token: string;
  volume: string;
}

export interface LoginResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  cookies?: Record<string, string>;
  sec_uid?: string;
  nickname?: string;
  avatar?: string;
}

export interface DiagnosticItem {
  key: string;
  label: string;
  ok: boolean;
  ms: number;
  detail: string;
}

export interface DiagnosticsResult {
  checkedAt: string;
  items: DiagnosticItem[];
}

export interface RuntimeInfo {
  port: number | null;
  volume: string | null;
  pid: number | null;
  startedAt: string | null;
  tokenConfigured: boolean;
  packaged: boolean;
  version: string;
}

export interface AccountProfile {
  nickname?: string;
  avatar?: string;
  sec_uid?: string;
}

declare global {
  interface Window {
    douk: {
      getConfig: () => Promise<RuntimeConfig>;
      openPath: (p: string) => Promise<string>;
      showItemInFolder: (p: string) => Promise<boolean | void>;
      copyText: (text: string) => Promise<boolean>;
      readClipboard: () => Promise<string>;
      login: (platform: "douyin" | "tiktok") => Promise<LoginResult>;
      chooseDirectory: () => Promise<{ canceled: boolean; path: string }>;
      diagnostics: (options: { proxy?: string; proxy_tiktok?: string }) => Promise<DiagnosticsResult>;
      runtimeInfo: () => Promise<RuntimeInfo>;
      restartSidecar: () => Promise<{ ok: boolean; error?: string }>;
    };
  }
}
