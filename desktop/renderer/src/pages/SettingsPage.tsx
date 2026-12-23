import { useEffect, useId, useRef, useState } from "react";
import { ApiError, api, updateSettingsKeepalive } from "../api";
import { Toggle } from "../components/Toggle";
import { useAppStore } from "../store";
import type { AppSettings, SettingsMeta } from "../types";
import {
  EDITABLE_KEYS,
  buildNamePreview,
  buildSettingsPayload,
  type EditableKey,
  type NamePreview,
} from "../lib/settings";

type TabKey = "general" | "network" | "douyin" | "tiktok" | "about";
type Platform = "douyin" | "tiktok";

const TABS: { key: TabKey; label: string }[] = [
  { key: "general", label: "通用" },
  { key: "network", label: "下载与网络" },
  { key: "douyin", label: "抖音" },
  { key: "tiktok", label: "TikTok" },
  { key: "about", label: "帮助与诊断" },
];

const PLATFORM_LABEL: Record<Platform, string> = { douyin: "抖音", tiktok: "TikTok" };

const DEBOUNCE_MS = 700;
const BUSY_RETRY_MS = 3000;

// Upstream defaults for booleans that are true when settings.json omits them.
const BOOL_DEFAULTS: Partial<Record<EditableKey, boolean>> = {
  download: true,
  douyin_platform: true,
  tiktok_platform: true,
};

type SaveStatus =
  | { kind: "saved" }
  | { kind: "saving" }
  | { kind: "busy" }
  | { kind: "dirty" }
  | { kind: "error"; message: string };

function formFromSettings(settings: AppSettings): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of EDITABLE_KEYS) next[key] = settings[key];
  return next;
}

const PENDING_STORAGE_KEY = "douk.pendingSettings";

interface PendingSettings {
  values: Record<string, unknown>;
  owner_url: string | null;
}

function readPendingSettings(): PendingSettings | null {
  try {
    const raw = window.localStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const rawValues = (data as { values?: unknown }).values;
    const values: Record<string, unknown> = {};
    if (rawValues && typeof rawValues === "object" && !Array.isArray(rawValues)) {
      for (const key of EDITABLE_KEYS) {
        const value = (rawValues as Record<string, unknown>)[key];
        if (value !== undefined) values[key] = value;
      }
    }
    const rawOwner = (data as { owner_url?: unknown }).owner_url;
    return { values, owner_url: typeof rawOwner === "string" ? rawOwner : null };
  } catch (err) {
    return null;
  }
}

function writePendingSettings(values: Record<string, unknown>, ownerUrl: string): void {
  try {
    window.localStorage.setItem(
      PENDING_STORAGE_KEY,
      JSON.stringify({ values, owner_url: ownerUrl }),
    );
  } catch (err) {
    // Storage may be unavailable; the keepalive request is still attempted.
  }
}

function clearPendingSettings(): void {
  try {
    window.localStorage.removeItem(PENDING_STORAGE_KEY);
  } catch (err) {
    // ignore storage errors
  }
}

function numberOf(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function previewLines(preview: NamePreview): string {
  const lines = [preview.root];
  preview.dirs.forEach((dir, index) => {
    lines.push(`${"  ".repeat(index + 1)}${dir}/`);
  });
  const fileName = preview.file.split("/").pop() || preview.file;
  lines.push(`${"  ".repeat(preview.dirs.length + 1)}${fileName}`);
  return lines.join("\n");
}

function NumberInput({
  id,
  value,
  min,
  onChange,
}: {
  id?: string;
  value: number;
  min: number;
  onChange: (value: number) => void;
}) {
  // Keep the raw text while focused so partial input (e.g. "2" on the way to "20")
  // is not immediately overwritten by the clamped value.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      id={id}
      type="number"
      min={min}
      value={draft ?? String(value)}
      onFocus={() => setDraft(String(value))}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        if (text.trim() === "") return;
        const num = Number(text);
        if (!Number.isFinite(num)) return;
        onChange(Math.max(min, Math.trunc(num)));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function TextField({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

function NumberField({
  label,
  hint,
  value,
  min,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <NumberInput id={id} value={value} min={min} onChange={onChange} />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

function CookieCard({
  platform,
  meta,
  draft,
  onDraftChange,
  onSave,
  onClear,
  busy,
}: {
  platform: Platform;
  meta: SettingsMeta | undefined;
  draft: string;
  onDraftChange: (value: string) => void;
  onSave: () => void;
  onClear: () => void;
  busy: boolean;
}) {
  const label = PLATFORM_LABEL[platform];
  const loggedIn = platform === "douyin" ? meta?.has_douyin_login : meta?.has_tiktok_login;
  const hasCookie = platform === "douyin" ? meta?.has_douyin_cookie : meta?.has_tiktok_cookie;
  const statusText = loggedIn ? "已登录" : hasCookie ? "Cookie 待检查" : "未登录";
  return (
    <div className="settings-card span-2">
      <h3>账号</h3>
      <div className="cookie-box">
        <div className="hero-row">
          <span className={`status-pill ${loggedIn ? "" : "off"}`}>{statusText}</span>
          <span className="tiny muted">Cookie 只保存在本机数据目录的 settings.json，不会上传</span>
        </div>
        <textarea
          className="textarea"
          style={{ minHeight: 70 }}
          placeholder={`粘贴${label} Cookie：sessionid_ss=...; ttwid=...; 或 JSON 对象`}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
        />
        <div className="hero-row">
          <button type="button" className="btn primary" onClick={onSave} disabled={busy}>
            保存 Cookie
          </button>
          <button type="button" className="btn danger" onClick={onClear} disabled={busy}>
            清除 Cookie
          </button>
        </div>
      </div>
    </div>
  );
}

function SaveStatusChip({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  switch (status.kind) {
    case "saved":
      return <span className="save-status ok">✓ 已保存</span>;
    case "saving":
      return <span className="save-status warn">保存中…</span>;
    case "busy":
      return <span className="save-status warn">任务进行中，稍后自动保存</span>;
    case "dirty":
      return <span className="save-status muted">未保存</span>;
    case "error":
      return (
        <span className="save-status err">
          保存失败：{status.message}
          <button type="button" className="btn small" onClick={onRetry}>
            重试
          </button>
        </span>
      );
  }
}

export function SettingsPage() {
  const settings = useAppStore((s) => s.settings);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const setToast = useAppStore((s) => s.setToast);
  const [tab, setTab] = useState<TabKey>("general");
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [ownerUrl, setOwnerUrl] = useState("");
  const [cookieText, setCookieText] = useState<Record<Platform, string>>({ douyin: "", tiktok: "" });
  const [cookieBusy, setCookieBusy] = useState(false);
  const [inFlight, setInFlight] = useState(false);
  const [status, setStatus] = useState<SaveStatus>({ kind: "saved" });
  const storageFormatId = useId();
  const ownerUrlId = useId();

  const formRef = useRef<Record<string, unknown>>({});
  const ownerUrlRef = useRef("");
  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const savingRef = useRef(false);
  const flushingPendingRef = useRef(false);
  const pendingRef = useRef(false);
  const pendingAppliedRef = useRef(false);
  const mountedRef = useRef(true);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearDebounce() {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }
  function clearRetry() {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }
  function clearPendingRetry() {
    if (pendingRetryTimerRef.current) {
      clearTimeout(pendingRetryTimerRef.current);
      pendingRetryTimerRef.current = null;
    }
  }
  function clearAllTimers() {
    clearDebounce();
    clearRetry();
    clearPendingRetry();
  }
  function scheduleDebounce() {
    clearDebounce();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runSave();
    }, DEBOUNCE_MS);
  }
  function scheduleRetry() {
    clearRetry();
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      void runSave();
    }, BUSY_RETRY_MS);
  }
  function schedulePendingRetry() {
    clearPendingRetry();
    pendingRetryTimerRef.current = setTimeout(() => {
      pendingRetryTimerRef.current = null;
      void flushPending();
    }, BUSY_RETRY_MS);
  }

  function flushOnLeave() {
    if (!dirtyRef.current) return;
    clearAllTimers();
    const values = buildSettingsPayload(formRef.current);
    const owner = ownerUrlRef.current.trim();
    // Persist before sending so a rejected/blocked keepalive (e.g. 409 while a
    // job is running) is retried the next time the settings page is opened.
    writePendingSettings(values, owner);
    void updateSettingsKeepalive(values, owner).then((ok) => {
      if (!ok) return;
      clearPendingSettings();
      if (mountedRef.current) {
        void refreshSettings().catch(() => {});
      } else {
        // Store action is safe after unmount and keeps the next visit fresh.
        void useAppStore.getState().refreshSettings().catch(() => {});
      }
    });
  }

  async function flushPending() {
    // Run the pending flush first; skip if a normal save is in flight.
    if (flushingPendingRef.current || savingRef.current) return;
    const pending = readPendingSettings();
    if (!pending) return;
    flushingPendingRef.current = true;
    clearPendingRetry();
    setInFlight(true);
    try {
      const updated = await api.updateSettings(pending.values, pending.owner_url);
      clearPendingSettings();
      if (!mountedRef.current) return;
      if (!dirtyRef.current) {
        const next = formFromSettings(updated);
        formRef.current = next;
        setForm(next);
        const nextOwner = updated.owner_url || "";
        ownerUrlRef.current = nextOwner;
        setOwnerUrl(nextOwner);
        setStatus({ kind: "saved" });
      }
      void refreshSettings().catch(() => {});
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // A job is running: keep the pending item and retry later.
        if (!mountedRef.current) return;
        setStatus({ kind: "busy" });
        schedulePendingRetry();
      } else {
        clearPendingSettings();
        if (!mountedRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        setToast(`之前未保存的设置保存失败：${message}`);
      }
    } finally {
      flushingPendingRef.current = false;
      if (mountedRef.current) setInFlight(false);
      if (mountedRef.current && pendingRef.current) {
        pendingRef.current = false;
        void runSave();
      }
    }
  }

  useEffect(() => {
    // Never wipe unsaved edits (e.g. when a cookie save refreshes settings meta).
    if (!settings || dirtyRef.current) return;
    let next = formFromSettings(settings);
    let nextOwner = settings.owner_url || "";
    if (!pendingAppliedRef.current) {
      pendingAppliedRef.current = true;
      // Edits flushed while leaving the previous visit may still be waiting in
      // localStorage (e.g. a job was running); surface them so later saves keep them.
      const pending = readPendingSettings();
      if (pending) {
        next = { ...next, ...pending.values };
        if (pending.owner_url !== null) nextOwner = pending.owner_url;
      }
    }
    formRef.current = next;
    setForm(next);
    ownerUrlRef.current = nextOwner;
    setOwnerUrl(nextOwner);
  }, [settings]);

  useEffect(() => {
    mountedRef.current = true;
    const onBeforeUnload = () => {
      flushOnLeave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    void flushPending();
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      mountedRef.current = false;
      clearAllTimers();
      flushOnLeave();
    };
  }, []);

  const meta = settings?._meta;
  const volume = meta?.volume || "";
  const busy = cookieBusy || inFlight;

  async function runSave() {
    clearDebounce();
    clearRetry();
    if (!dirtyRef.current) return;
    if (savingRef.current || flushingPendingRef.current) {
      pendingRef.current = true;
      return;
    }
    savingRef.current = true;
    pendingRef.current = false;
    setInFlight(true);
    const seqAtStart = editSeqRef.current;
    setStatus({ kind: "saving" });
    try {
      const values = buildSettingsPayload(formRef.current);
      const updated = await api.updateSettings(values, ownerUrlRef.current.trim());
      void refreshSettings().catch(() => {});
      if (!mountedRef.current) return;
      if (editSeqRef.current === seqAtStart) {
        dirtyRef.current = false;
        // A successful normal save supersedes any pending leftover.
        clearPendingSettings();
        clearPendingRetry();
        const next = formFromSettings(updated);
        formRef.current = next;
        setForm(next);
        const nextOwner = updated.owner_url || "";
        ownerUrlRef.current = nextOwner;
        setOwnerUrl(nextOwner);
        setStatus({ kind: "saved" });
      } else {
        // New edits arrived while saving: stay dirty and save again shortly.
        setStatus({ kind: "dirty" });
        scheduleDebounce();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ApiError && err.status === 409) {
        setStatus({ kind: "busy" });
        scheduleRetry();
      } else {
        setStatus({ kind: "error", message });
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setInFlight(false);
      if (mountedRef.current && pendingRef.current) {
        pendingRef.current = false;
        void runSave();
      }
    }
  }

  const markEdited = () => {
    dirtyRef.current = true;
    editSeqRef.current += 1;
    clearRetry();
    clearPendingRetry();
    setStatus({ kind: "dirty" });
    scheduleDebounce();
  };

  const setField = (key: EditableKey, value: unknown) => {
    const next = { ...formRef.current, [key]: value };
    formRef.current = next;
    setForm(next);
    markEdited();
  };
  const changeOwnerUrl = (value: string) => {
    ownerUrlRef.current = value;
    setOwnerUrl(value);
    markEdited();
  };
  const boolField = (key: EditableKey) => {
    const value = form[key];
    if (value === null || value === undefined) return BOOL_DEFAULTS[key] ?? false;
    return Boolean(value);
  };

  const saveCookie = async (platform: Platform) => {
    if (cookieBusy) return;
    const draft = cookieText[platform].trim();
    if (!draft) {
      setToast("请先粘贴 Cookie");
      return;
    }
    setCookieBusy(true);
    try {
      await api.setCookie(platform, draft);
      setCookieText((prev) => ({ ...prev, [platform]: "" }));
      await refreshSettings().catch(() => {});
      setToast("Cookie 已保存");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCookieBusy(false);
    }
  };

  const clearCookie = async (platform: Platform) => {
    if (cookieBusy) return;
    if (!window.confirm(`确定清除${PLATFORM_LABEL[platform]}的 Cookie 吗？`)) return;
    setCookieBusy(true);
    try {
      await api.clearCookie(platform);
      setCookieText((prev) => ({ ...prev, [platform]: "" }));
      await refreshSettings().catch(() => {});
      setToast("Cookie 已清除");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCookieBusy(false);
    }
  };

  const openPath = async (target?: string) => {
    if (!target || !window.douk?.openPath) return;
    try {
      const result = await window.douk.openPath(target);
      if (result) setToast(result);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  const previewText = previewLines(buildNamePreview(form, volume));
  const openSettingsFile = () => {
    if (meta?.volume) void openPath(`${meta.volume}/settings.json`);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">设置</h2>
          <div className="page-sub">所有修改自动保存；有任务进行中时会在任务结束后自动保存</div>
        </div>
        {settings && <SaveStatusChip status={status} onRetry={() => void runSave()} />}
      </div>
      {meta?.settings_error && (
        <div className="parsed-row" role="alert">
          <span className="t-danger">
            配置文件 settings.json 已损坏：{meta.settings_error}。请先修复或删除该文件后再保存设置。
          </span>
        </div>
      )}
      <div className="tabs" role="tablist" aria-label="设置">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`tab ${tab === item.key ? "active" : ""}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "general" && (
        <div className="settings-grid">
          <div className="settings-card">
            <h3>界面</h3>
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">界面语言</span>
              </span>
              <span className="option-value">简体中文</span>
            </div>
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">全局快捷键</span>
                <span className="option-desc">Ctrl + Shift + V 贴剪贴板链接（任何页面可用）</span>
              </span>
            </div>
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">数据目录</span>
                <span className="option-desc mono">{meta?.volume || "-"}</span>
              </span>
              <button
                type="button"
                className="btn small"
                onClick={() => void openPath(meta?.volume)}
                disabled={!meta?.volume}
              >
                打开
              </button>
            </div>
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">配置文件</span>
                <span className="option-desc mono">settings.json</span>
              </span>
              <button
                type="button"
                className="btn small"
                onClick={openSettingsFile}
                disabled={!meta?.volume}
              >
                打开配置文件
              </button>
            </div>
          </div>
          <div className="settings-card">
            <h3>关于</h3>
            <div className="kv">
              <span className="k">桌面版版本</span>
              <span className="v">DouK Desktop 0.1.0</span>
              <span className="k">内置引擎</span>
              <span className="v">DouK-Downloader V5.8（fork 自 JoeanAmier/TikTokDownloader）</span>
              <span className="k">开源许可</span>
              <span className="v">GNU GPL-3.0</span>
              <span className="k">上游仓库</span>
              <span className="v mono">https://github.com/JoeanAmier/TikTokDownloader</span>
            </div>
          </div>
          <div className="settings-card span-2">
            <h3>桌面数据</h3>
            <p className="settings-note">
              任务记录 jobs.db 与缩略图 thumbs 保存在{" "}
              <span className="mono">{volume ? `${volume}/desktop` : "<volume>/desktop"}</span>
              ；下载目录为 root 或 Volume；作品档案来自下载记录与 DetailData.db；关注/订阅不在桌面版范围，批量链接请用「多链接队列」。
            </p>
          </div>
        </div>
      )}

      {tab === "network" && (
        <div className="settings-grid">
          <div className="settings-card span-2">
            <h3>保存位置</h3>
            <div className="field-grid">
              <TextField
                label="保存根目录"
                value={String(form.root ?? "")}
                onChange={(v) => setField("root", v)}
                placeholder={volume}
                hint="留空 = 数据目录 Volume；可填绝对路径如 D:\Downloads 或相对 Volume 的子目录名"
              />
              <TextField
                label="单作品文件夹名"
                value={String(form.folder_name ?? "")}
                onChange={(v) => setField("folder_name", v)}
                placeholder="Download"
                hint="未开启「每作品一个文件夹」时的默认子目录，默认 Download"
              />
            </div>
            <div className="tree-preview" aria-label="保存目录预览">
              {previewText}
            </div>
          </div>

          <div className="settings-card">
            <h3>保存内容</h3>
            <Toggle
              checked={boolField("download")}
              onChange={(v) => setField("download", v)}
              label="保存作品文件"
              description="关闭后只采集数据、不下载文件"
            />
            <Toggle
              checked={boolField("original_quality")}
              onChange={(v) => setField("original_quality", v)}
              label="视频原画"
              description="尝试获取抖音源版本；体积更大，源版本不可用时自动回退"
            />
            <Toggle
              checked={boolField("music")}
              onChange={(v) => setField("music", v)}
              label="保存作品音乐"
              description="同时下载作品使用的背景音乐"
            />
            <Toggle
              checked={boolField("static_cover")}
              onChange={(v) => setField("static_cover", v)}
              label="保存静态封面"
              description="保存作品封面图"
            />
            <Toggle
              checked={boolField("dynamic_cover")}
              onChange={(v) => setField("dynamic_cover", v)}
              label="保存动态封面"
              description="保存动态封面（动图/视频封面）"
            />
            <div className="field">
              <label htmlFor={storageFormatId}>采集数据</label>
              <select
                id={storageFormatId}
                value={String(form.storage_format ?? "")}
                onChange={(e) => setField("storage_format", e.target.value)}
              >
                <option value="">不保存</option>
                <option value="sql">SQLite（Data/DetailData.db）</option>
                <option value="xlsx">XLSX</option>
                <option value="csv">CSV</option>
              </select>
              <span className="hint">把采集到的作品信息写入数据文件</span>
            </div>
          </div>

          <div className="settings-card">
            <h3>文件名</h3>
            <div className="field-grid">
              <div className="span-2">
                <TextField
                  label="命名格式"
                  value={String(form.name_format ?? "")}
                  onChange={(v) => setField("name_format", v)}
                  placeholder="create_time type nickname desc"
                  hint="可用变量：create_time 发布时间、type 作品类型、nickname 作者昵称、desc 作品描述，用空格分隔，最终用「分隔符」连接"
                />
              </div>
              <TextField
                label="分隔符"
                value={String(form.split ?? "")}
                onChange={(v) => setField("split", v)}
                placeholder="-"
                hint='默认 "-"'
              />
              <TextField
                label="日期格式"
                value={String(form.date_format ?? "")}
                onChange={(v) => setField("date_format", v)}
                placeholder="%Y-%m-%d %H:%M:%S"
                hint="如 %Y-%m-%d %H:%M:%S"
              />
              <NumberField
                label="描述最大长度"
                value={numberOf(form.desc_length, 64)}
                min={16}
                onChange={(v) => setField("desc_length", v)}
                hint="默认 64"
              />
              <NumberField
                label="文件名最大长度"
                value={numberOf(form.name_length, 128)}
                min={32}
                onChange={(v) => setField("name_length", v)}
                hint="默认 128"
              />
              <NumberField
                label="描述截断长度"
                value={numberOf(form.truncate, 50)}
                min={25}
                onChange={(v) => setField("truncate", v)}
                hint="控制台/日志显示作品描述时的截断长度，默认 50"
              />
            </div>
          </div>

          <div className="settings-card">
            <h3>文件夹结构</h3>
            <Toggle
              checked={boolField("folder_mode")}
              onChange={(v) => setField("folder_mode", v)}
              label="每作品一个文件夹"
              description="开启后每个作品单独一个子目录，存放该作品的文件、封面与音乐"
            />
          </div>

          <div className="settings-card">
            <h3>速度与重试</h3>
            <div className="field-grid">
              <NumberField
                label="请求超时（秒）"
                value={numberOf(form.timeout, 10)}
                min={2}
                onChange={(v) => setField("timeout", v)}
                hint="默认 10"
              />
              <NumberField
                label="失败重试次数"
                value={numberOf(form.max_retry, 5)}
                min={0}
                onChange={(v) => setField("max_retry", v)}
                hint="默认 5"
              />
              <NumberField
                label="最大翻页数"
                value={numberOf(form.max_pages, 0)}
                min={0}
                onChange={(v) => setField("max_pages", v)}
                hint="0 = 不限"
              />
              <NumberField
                label="下载分块大小（字节）"
                value={numberOf(form.chunk, 2097152)}
                min={131072}
                onChange={(v) => setField("chunk", v)}
                hint="最小 131072，默认 2097152"
              />
              <NumberField
                label="单文件大小上限（字节）"
                value={numberOf(form.max_size, 0)}
                min={0}
                onChange={(v) => setField("max_size", v)}
                hint="0 = 不限"
              />
            </div>
          </div>

          <div className="settings-card span-2">
            <h3>网络</h3>
            <div className="field-grid">
              <TextField
                label="抖音代理"
                value={String(form.proxy ?? "")}
                onChange={(v) => setField("proxy", v)}
                placeholder="http://127.0.0.1:7890"
                hint="如 http://127.0.0.1:7890，留空跟随系统代理"
              />
              <TextField
                label="TikTok 代理"
                value={String(form.proxy_tiktok ?? "")}
                onChange={(v) => setField("proxy_tiktok", v)}
                placeholder="http://127.0.0.1:7890"
                hint="留空跟随系统代理"
              />
            </div>
          </div>
        </div>
      )}

      {tab === "douyin" && (
        <div className="settings-grid">
          <CookieCard
            platform="douyin"
            meta={meta}
            draft={cookieText.douyin}
            onDraftChange={(value) => setCookieText((prev) => ({ ...prev, douyin: value }))}
            onSave={() => void saveCookie("douyin")}
            onClear={() => void clearCookie("douyin")}
            busy={busy}
          />
          <div className="settings-card">
            <h3>平台与高级选项</h3>
            <Toggle
              checked={boolField("douyin_platform")}
              onChange={(v) => setField("douyin_platform", v)}
              label="启用抖音平台"
              description="关闭后引擎不初始化抖音参数（一般保持开启）"
            />
            <TextField
              label="ffmpeg 路径"
              value={String(form.ffmpeg ?? "")}
              onChange={(v) => setField("ffmpeg", v)}
              hint="留空自动查找；用于视频封面抽取与直播录制"
            />
            <TextField
              label="直播录制画质"
              value={String(form.live_qualities ?? "")}
              onChange={(v) => setField("live_qualities", v)}
              hint="仅命令行兼容用途，桌面版暂不录制直播"
            />
            <TextField
              label="命令行自动菜单命令"
              value={String(form.run_command ?? "")}
              onChange={(v) => setField("run_command", v)}
              hint="仅命令行兼容用途，桌面版一般留空"
            />
          </div>
          <div className="settings-card">
            <h3>我的主页链接</h3>
            <div className="field">
              <label htmlFor={ownerUrlId}>我的主页链接</label>
              <input
                id={ownerUrlId}
                type="text"
                value={ownerUrl}
                onChange={(e) => changeOwnerUrl(e.target.value)}
                placeholder="https://www.douyin.com/user/…"
              />
              <span className="hint">
                用于「喜欢作品」「收藏作品」，填写当前登录账号自己的抖音主页链接，如 https://www.douyin.com/user/…
              </span>
            </div>
          </div>
        </div>
      )}

      {tab === "tiktok" && (
        <div className="settings-grid">
          <CookieCard
            platform="tiktok"
            meta={meta}
            draft={cookieText.tiktok}
            onDraftChange={(value) => setCookieText((prev) => ({ ...prev, tiktok: value }))}
            onSave={() => void saveCookie("tiktok")}
            onClear={() => void clearCookie("tiktok")}
            busy={busy}
          />
          <div className="settings-card">
            <h3>平台</h3>
            <Toggle
              checked={boolField("tiktok_platform")}
              onChange={(v) => setField("tiktok_platform", v)}
              label="启用 TikTok 平台"
              description="关闭后引擎不初始化 TikTok 参数（一般保持开启）"
            />
            <TextField
              label="twc_tiktok"
              value={String(form.twc_tiktok ?? "")}
              onChange={(v) => setField("twc_tiktok", v)}
              hint="一般无需填写"
            />
          </div>
          <div className="settings-card">
            <h3>说明</h3>
            <p className="settings-note">
              TikTok 的画质、音乐、封面、命名、目录、代理等选项与抖音共用「下载与网络」中的设置。
            </p>
          </div>
        </div>
      )}

      {tab === "about" && (
        <div className="settings-grid">
          <div className="settings-card">
            <h3>数据与配置</h3>
            <div className="kv">
              <span className="k">数据目录</span>
              <span className="v mono">{meta?.volume || "-"}</span>
              <span className="k">配置文件</span>
              <span className="v mono">settings.json</span>
            </div>
            <div className="hero-row">
              <button
                type="button"
                className="btn"
                onClick={() => void openPath(meta?.volume)}
                disabled={!meta?.volume}
              >
                打开数据目录
              </button>
              <button
                type="button"
                className="btn"
                onClick={openSettingsFile}
                disabled={!meta?.volume}
              >
                打开配置文件
              </button>
            </div>
            {meta?.settings_error && (
              <div className="parsed-row" role="alert">
                <span className="t-danger">
                  配置文件 settings.json 已损坏：{meta.settings_error}。请先修复或删除该文件后再保存设置。
                </span>
              </div>
            )}
          </div>
          <div className="settings-card">
            <h3>说明</h3>
            <p className="settings-note">
              关注/订阅未实现；批量链接请用「多链接队列」；「收藏与喜欢」需要保存 Cookie
              并填写「我的主页链接」；配置修改自动保存，任务进行中时会在任务结束后保存。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
