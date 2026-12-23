import type { AccountProfile, Job } from "../types";

export type ThemeMode = "light" | "dark" | "system";

const THEME_KEY = "douk.theme";
const MOTION_KEY = "douk.reduceMotion";
const NOTIFY_KEY = "douk.notify";
const PROFILE_KEY = "douk.profiles";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch (err) {
    // storage unavailable: keep in-memory behavior only
  }
}

export function getTheme(): ThemeMode {
  const value = read(THEME_KEY);
  return value === "dark" || value === "system" ? value : "light";
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode !== "system") return mode;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch (err) {
    return "light";
  }
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = resolveTheme(mode);
}

export function setTheme(mode: ThemeMode): void {
  write(THEME_KEY, mode);
  applyTheme(mode);
}

export function getReduceMotion(): boolean {
  return read(MOTION_KEY) === "1";
}

export function applyReduceMotion(enabled: boolean): void {
  document.documentElement.classList.toggle("reduce-motion", enabled);
}

export function setReduceMotion(enabled: boolean): void {
  write(MOTION_KEY, enabled ? "1" : "0");
  applyReduceMotion(enabled);
}

export interface NotifyPrefs {
  success: boolean;
  failure: boolean;
}

export function getNotifyPrefs(): NotifyPrefs {
  const raw = read(NOTIFY_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return { success: parsed.success !== false, failure: parsed.failure !== false };
      }
    } catch (err) {
      // fall through to defaults
    }
  }
  return { success: true, failure: true };
}

export function setNotifyPrefs(prefs: NotifyPrefs): void {
  write(NOTIFY_KEY, JSON.stringify(prefs));
}

export async function requestNotifyPermission(): Promise<boolean> {
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    const result = await Notification.requestPermission();
    return result === "granted";
  } catch (err) {
    return false;
  }
}

export function notifyJob(job: Job): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const prefs = getNotifyPrefs();
  const source = job.source_text ? (job.source_text.length > 36 ? `${job.source_text.slice(0, 36)}…` : job.source_text) : job.id;
  try {
    if (job.status === "completed" && prefs.success) {
      new Notification("DouK Desktop · 下载完成", {
        body: `${source}\n成功 ${job.success} 个${job.skipped ? `，跳过 ${job.skipped} 个` : ""}`,
      });
    } else if (job.status === "partial" && prefs.failure) {
      new Notification("DouK Desktop · 部分作品需处理", {
        body: `${source}\n成功 ${job.success} 个，需处理 ${job.failed} 个`,
      });
    } else if (job.status === "failed" && prefs.failure) {
      new Notification("DouK Desktop · 任务失败", {
        body: `${source}${job.error ? `\n${job.error}` : ""}`,
      });
    }
  } catch (err) {
    // notification failures are non-fatal
  }
}

export type ProfileMap = { douyin?: AccountProfile; tiktok?: AccountProfile };

export function getProfiles(): ProfileMap {
  const raw = read(PROFILE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (err) {
    return {};
  }
}

export function saveProfile(platform: "douyin" | "tiktok", profile: AccountProfile | null): void {
  const all = getProfiles();
  if (profile && (profile.nickname || profile.avatar || profile.sec_uid)) {
    all[platform] = profile;
  } else {
    delete all[platform];
  }
  write(PROFILE_KEY, JSON.stringify(all));
}
