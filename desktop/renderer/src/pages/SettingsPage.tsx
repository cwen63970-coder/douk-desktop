import { useEffect, useId, useRef, useState } from "react";
import { ApiError, api, updateSettingsKeepalive } from "../api";
import { Toggle } from "../components/Toggle";
import {
  getNotifyPrefs,
  getReduceMotion,
  getTheme,
  requestNotifyPermission,
  setNotifyPrefs,
  setReduceMotion,
  setTheme,
  type NotifyPrefs,
  type ThemeMode,
} from "../lib/uiPrefs";
import {
  EDITABLE_KEYS,
  buildNamePreview,
  buildSettingsPayload,
  type EditableKey,
  type NamePreview,
} from "../lib/settings";
import { formatDate } from "../lib/format";
import { useAppStore } from "../store";
import type {
  AccountProfile,
  AppSettings,
  DiagnosticsResult,
  RuntimeInfo,
  SettingsMeta,
} from "../types";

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
const PENDING_KEY = "douk.pendingSettings";

const NAME_VARIABLES: { token: string; desc: string }[] = [
  { token: "create_time", desc: "发布时间（按「日期格式」格式化）" },
  { token: "type", desc: "作品类型（视频 / 图集）" },
  { token: "nickname", desc: "作者昵称" },
  { token: "desc", desc: "作品描述（按「描述最大长度」截断）" },
  { token: "id", desc: "作品 ID（aweme_id）" },
  { token: "uid", desc: "作者 UID" },
  { token: "mark", desc: "作者备注（通常为空）" },
];

type SaveStatus =
  | { kind: "saved" }
  | { kind: "saving" }
  | { kind: "busy" }
  | { kind: "dirty" }
  | { kind: "error"; message: string };

type PendingSettings = { values: Record<string, unknown>; owner_url: string };

function readPending(): PendingSettings | null {
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.values !== "object" || parsed.values === null) {
      return null;
    }
    const values: Record<string, unknown> = {};
    for (const key of EDITABLE_KEYS) {
      if (key in parsed.values) values[key] = parsed.values[key];
    }
    return { values, owner_url: typeof parsed.owner_url === "string" ? parsed.owner_url : "" };
  } catch (err) {
    return null;
  }
}

function writePending(pending: PendingSettings | null): void {
  try {
    if (pending) window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else window.localStorage.removeItem(PENDING_KEY);
  } catch (err) {
    // storage unavailable; keepalive flush still attempted
  }
}

function formFromSettings(settings: AppSettings): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of EDITABLE_KEYS) next[key] = settings[key];
  return next;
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
  children,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  children?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className={children ? "input-with-actions" : undefined}>
        <input
          id={id}
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        {children}
      </div>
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

function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={value === option.value ? "active" : ""}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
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

function AccountCard({
  platform,
  meta,
  profile,
  busy,
  onLogin,
  onLogout,
  cookieDraft,
  onCookieDraft,
  onSaveCookie,
  onClearCookie,
  manualOpen,
  onToggleManual,
}: {
  platform: Platform;
  meta: SettingsMeta | undefined;
  profile: AccountProfile | undefined;
  busy: boolean;
  onLogin: () => void;
  onLogout: () => void;
  cookieDraft: string;
  onCookieDraft: (value: string) => void;
  onSaveCookie: () => void;
  onClearCookie: () => void;
  manualOpen: boolean;
  onToggleManual: () => void;
}) {
  const label = PLATFORM_LABEL[platform];
  const loggedIn = platform === "douyin" ? meta?.has_douyin_login : meta?.has_tiktok_login;
  const hasCookie = platform === "douyin" ? meta?.has_douyin_cookie : meta?.has_tiktok_cookie;
  const statusText = loggedIn ? "已登录" : hasCookie ? "Cookie 待检查" : "未登录";
  const displayName = profile?.nickname || (platform === "douyin" ? "抖音账号" : "TikTok 账号");
  const sub = profile?.sec_uid
    ? `sec_uid: ${profile.sec_uid}`
    : hasCookie
      ? "Cookie 已保存，可点击「重新登录」刷新账号资料"
      : "尚未登录，点击右侧按钮打开官方登录页";
  return (
    <div className="settings-card span-2">
      <h3>账号</h3>
      <div className="account-panel">
        <div className="account-avatar-lg">
          {profile?.avatar ? (
            <img
              src={profile.avatar}
              alt=""
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <span>{platform === "douyin" ? "抖" : "T"}</span>
          )}
        </div>
        <div className="account-info">
          <div className="account-title-row">
            <span className="account-title">{displayName}</span>
            <span className={`status-pill ${loggedIn ? "" : "off"}`}>{statusText}</span>
          </div>
          <div className="tiny muted mono">{sub}</div>
        </div>
        <div className="account-actions">
          <button type="button" className="btn primary" onClick={onLogin} disabled={busy}>
            {busy ? "等待登录…" : hasCookie ? "重新登录" : "登录"}
          </button>
          <button type="button" className="btn danger" onClick={onLogout} disabled={busy || !hasCookie}>
            退出登录
          </button>
        </div>
      </div>
      <div className="tiny muted">
        登录会打开{label}官方登录页（扫码或验证码）；登录成功后自动保存 Cookie 并读取账号资料。Cookie
        只保存在本机数据目录的 settings.json，不会上传。
      </div>
      <div className="manual-cookie">
        <button type="button" className="link-btn" onClick={onToggleManual}>
          {manualOpen ? "收起手动粘贴 Cookie" : "手动粘贴 Cookie（备用）"}
        </button>
        {manualOpen && (
          <div className="cookie-box" style={{ marginTop: 8 }}>
            <textarea
              className="textarea"
              style={{ minHeight: 70 }}
              placeholder={`粘贴${label} Cookie：sessionid_ss=...; ttwid=...; 或 JSON 对象`}
              value={cookieDraft}
              onChange={(e) => onCookieDraft(e.target.value)}
            />
            <div className="hero-row">
              <button type="button" className="btn primary" onClick={onSaveCookie} disabled={busy}>
                保存 Cookie
              </button>
              <button type="button" className="btn danger" onClick={onClearCookie} disabled={busy}>
                清除 Cookie
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const settings = useAppStore((s) => s.settings);
  const profiles = useAppStore((s) => s.profiles);
  const setProfile = useAppStore((s) => s.setProfile);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const setToast = useAppStore((s) => s.setToast);

  const [tab, setTab] = useState<TabKey>("general");
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [ownerUrl, setOwnerUrl] = useState("");
  const [cookieText, setCookieText] = useState<Record<Platform, string>>({ douyin: "", tiktok: "" });
  const [manualOpen, setManualOpen] = useState<Record<Platform, boolean>>({ douyin: false, tiktok: false });
  const [cookieBusy, setCookieBusy] = useState(false);
  const [loginBusy, setLoginBusy] = useState<Platform | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const [status, setStatus] = useState<SaveStatus>({ kind: "saved" });
  const [showVars, setShowVars] = useState(false);

  const [theme, setThemeState] = useState<ThemeMode>(getTheme());
  const [reduceMotion, setReduceMotionState] = useState(getReduceMotion());
  const [notifyPrefs, setNotifyPrefsState] = useState<NotifyPrefs>(getNotifyPrefs());

  const [diag, setDiag] = useState<DiagnosticsResult | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [restarting, setRestarting] = useState(false);

  const formRef = useRef<Record<string, unknown>>({});
  const ownerUrlRef = useRef("");
  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const savingRef = useRef(false);
  const pendingRef = useRef(false);
  const flushingPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDebounce = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  };
  const clearRetry = () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  };
  const clearPendingRetry = () => {
    if (pendingRetryTimerRef.current) {
      clearTimeout(pendingRetryTimerRef.current);
      pendingRetryTimerRef.current = null;
    }
  };

  const scheduleDebounce = () => {
    clearDebounce();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runSave();
    }, DEBOUNCE_MS);
  };
  const scheduleRetry = () => {
    clearRetry();
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      void runSave();
    }, BUSY_RETRY_MS);
  };

  const syncFrom = (updated: AppSettings) => {
    const next = formFromSettings(updated);
    formRef.current = next;
    setForm(next);
    const nextOwner = updated.owner_url || "";
    ownerUrlRef.current = nextOwner;
    setOwnerUrl(nextOwner);
  };

  async function flushPending(): Promise<boolean> {
    if (flushingPendingRef.current || savingRef.current) return false;
    const pending = readPending();
    if (!pending) return false;
    flushingPendingRef.current = true;
    try {
      const updated = await api.updateSettings(pending.values, pending.owner_url.trim());
      writePending(null);
      if (mountedRef.current) {
        if (!dirtyRef.current) {
          syncFrom(updated);
          setStatus({ kind: "saved" });
        }
        void refreshSettings().catch(() => {});
      } else {
        void useAppStore.getState().refreshSettings().catch(() => {});
      }
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (mountedRef.current) {
          setStatus({ kind: "busy" });
          clearPendingRetry();
          pendingRetryTimerRef.current = setTimeout(() => {
            pendingRetryTimerRef.current = null;
            void flushPending();
          }, BUSY_RETRY_MS);
        }
        return false;
      }
      writePending(null);
      if (mountedRef.current) {
        const message = err instanceof Error ? err.message : String(err);
        setToast(`之前未保存的设置保存失败：${message}`);
      }
      return false;
    } finally {
      flushingPendingRef.current = false;
    }
  }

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
        writePending(null);
        clearPendingRetry();
        syncFrom(updated);
        setStatus({ kind: "saved" });
      } else {
        setStatus({ kind: "dirty" });
        scheduleDebounce();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setStatus({ kind: "busy" });
        scheduleRetry();
      } else {
        const message = err instanceof Error ? err.message : String(err);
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
  const boolField = (key: EditableKey, fallback = false) => {
    const value = form[key];
    if (value === null || value === undefined) return fallback;
    return Boolean(value);
  };

  const flushOnLeave = () => {
    if (!dirtyRef.current) return;
    clearDebounce();
    clearRetry();
    clearPendingRetry();
    const pending: PendingSettings = {
      values: buildSettingsPayload(formRef.current),
      owner_url: ownerUrlRef.current.trim(),
    };
    writePending(pending);
    void updateSettingsKeepalive(pending.values, pending.owner_url).then((ok) => {
      if (ok) {
        writePending(null);
        if (mountedRef.current) void refreshSettings().catch(() => {});
        else void useAppStore.getState().refreshSettings().catch(() => {});
      }
    });
  };

  useEffect(() => {
    mountedRef.current = true;
    const onUnload = () => flushOnLeave();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("beforeunload", onUnload);
      clearDebounce();
      clearRetry();
      clearPendingRetry();
      flushOnLeave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void flushPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!settings || dirtyRef.current) return;
    let next = formFromSettings(settings);
    let nextOwner = settings.owner_url || "";
    const pending = readPending();
    if (pending) {
      next = { ...next, ...pending.values };
      if (pending.owner_url) nextOwner = pending.owner_url;
    }
    formRef.current = next;
    setForm(next);
    ownerUrlRef.current = nextOwner;
    setOwnerUrl(nextOwner);
  }, [settings]);

  const meta = settings?._meta;
  const volume = meta?.volume || "";
  const busy = cookieBusy || inFlight || loginBusy !== null;

  const runDiag = async () => {
    if (!window.douk?.diagnostics) return;
    setDiagLoading(true);
    try {
      const result = await window.douk.diagnostics({
        proxy: String(formRef.current.proxy ?? ""),
        proxy_tiktok: String(formRef.current.proxy_tiktok ?? ""),
      });
      setDiag(result);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagLoading(false);
    }
  };

  useEffect(() => {
    if (tab !== "about") return;
    void window.douk?.runtimeInfo?.().then(setRuntime).catch(() => {});
    void runDiag();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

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
      setProfile(platform, null);
      await refreshSettings().catch(() => {});
      setToast("Cookie 已清除");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCookieBusy(false);
    }
  };

  const handleLogin = async (platform: Platform) => {
    if (loginBusy) return;
    if (!window.douk?.login) {
      setToast("当前环境不支持登录窗口");
      return;
    }
    setLoginBusy(platform);
    try {
      const result = await window.douk.login(platform);
      if (result.cancelled) {
        if (result.error) setToast(result.error);
        return;
      }
      if (!result.ok || !result.cookies || Object.keys(result.cookies).length === 0) {
        setToast(result.error || "登录失败，未获取到 Cookie");
        return;
      }
      await api.setCookie(platform, JSON.stringify(result.cookies));
      setProfile(platform, {
        nickname: result.nickname || "",
        avatar: result.avatar || "",
        sec_uid: result.sec_uid || "",
      });
      if (platform === "douyin" && result.sec_uid) {
        const url = `https://www.douyin.com/user/${result.sec_uid}`;
        try {
          const updated = await api.updateSettings({}, url);
          ownerUrlRef.current = updated.owner_url || url;
          setOwnerUrl(ownerUrlRef.current);
          if (!dirtyRef.current) {
            const next = formFromSettings(updated);
            formRef.current = next;
            setForm(next);
          }
        } catch (err) {
          // owner_url auto-fill failure should not fail login
        }
      }
      await refreshSettings().catch(() => {});
      setToast(`${PLATFORM_LABEL[platform]}登录成功，Cookie 已保存`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLoginBusy(null);
    }
  };

  const handleLogout = async (platform: Platform) => {
    if (loginBusy) return;
    if (!window.confirm(`确定退出${PLATFORM_LABEL[platform]}登录并清除本机保存的 Cookie 吗？`)) return;
    setLoginBusy(platform);
    try {
      await api.clearCookie(platform);
      setProfile(platform, null);
      setCookieText((prev) => ({ ...prev, [platform]: "" }));
      await refreshSettings().catch(() => {});
      setToast(`已退出${PLATFORM_LABEL[platform]}登录`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setLoginBusy(null);
    }
  };

  const chooseDirectory = async () => {
    if (!window.douk?.chooseDirectory) return;
    try {
      const result = await window.douk.chooseDirectory();
      if (!result.canceled && result.path) setField("root", result.path);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  const restartSidecar = async () => {
    if (!window.douk?.restartSidecar || restarting) return;
    if (!window.confirm("重启后台服务会中断正在运行的任务，确定继续吗？")) return;
    setRestarting(true);
    try {
      const result = await window.douk.restartSidecar();
      if (!result.ok) {
        setToast(result.error || "重启后台服务失败");
        setRestarting(false);
        return;
      }
      setToast("后台服务已重启，正在重新连接…");
      setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
      setRestarting(false);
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

  const changeTheme = (mode: ThemeMode) => {
    setTheme(mode);
    setThemeState(mode);
  };
  const changeReduceMotion = (value: boolean) => {
    setReduceMotion(value);
    setReduceMotionState(value);
  };
  const toggleNotify = async (key: "success" | "failure", value: boolean) => {
    const next = { ...notifyPrefs, [key]: value };
    setNotifyPrefsState(next);
    setNotifyPrefs(next);
    if (value) {
      const granted = await requestNotifyPermission();
      if (!granted) setToast("系统未授予通知权限，任务完成时不会弹出通知");
    }
  };

  const previewText = previewLines(buildNamePreview(form, volume));
  const openSettingsFile = () => {
    if (meta?.volume) void openPath(`${meta.volume}/settings.json`);
  };
  const diagOk = diag ? diag.items.filter((item) => item.ok).length : 0;
  const diagTotal = diag ? diag.items.length : 0;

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
                <span className="option-title">外观</span>
                <span className="option-desc">浅色 / 深色 / 跟随系统，立即生效</span>
              </span>
              <Segmented
                ariaLabel="外观"
                value={theme}
                onChange={changeTheme}
                options={[
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                  { value: "system", label: "跟随系统" },
                ]}
              />
            </div>
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">界面语言</span>
                <span className="option-desc">桌面版目前仅提供简体中文</span>
              </span>
              <span className="option-value">简体中文</span>
            </div>
            <Toggle
              checked={reduceMotion}
              onChange={changeReduceMotion}
              label="减少动效"
              description="关闭界面过渡与动画效果"
            />
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">全局快捷键</span>
                <span className="option-desc">Ctrl + Shift + V 贴剪贴板链接（任何页面可用）</span>
              </span>
            </div>
          </div>

          <div className="settings-card">
            <h3>任务完成通知</h3>
            <Toggle
              checked={notifyPrefs.success}
              onChange={(value) => void toggleNotify("success", value)}
              label="任务成功时通知"
              description="任务全部下载完成时弹出系统通知"
            />
            <Toggle
              checked={notifyPrefs.failure}
              onChange={(value) => void toggleNotify("failure", value)}
              label="任务失败时通知"
              description="任务部分需处理或失败时弹出系统通知"
            />
            <div className="tiny muted">
              通知使用系统通知中心；首次开启时系统会请求通知权限。桌面版不提供 Douzy 的 Webhook / 邮件等外部通知渠道。
            </div>
          </div>

          <div className="settings-card span-2">
            <h3>数据</h3>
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
                <span className="option-desc mono">
                  settings.json（Cookie、下载记录、DetailData.db 与桌面任务库都在数据目录）
                </span>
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
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">桌面状态</span>
                <span className="option-desc mono">
                  {volume ? `${volume}/desktop` : "<volume>/desktop"}（jobs.db 任务记录、thumbs 缩略图）
                </span>
              </span>
            </div>
          </div>
        </div>
      )}

      {tab === "network" && (
        <div className="settings-grid">
          <div className="settings-card span-2">
            <h3>保存位置</h3>
            <TextField
              label="保存目录"
              value={String(form.root ?? "")}
              onChange={(v) => setField("root", v)}
              placeholder={volume}
              hint="留空 = 数据目录 Volume；可填绝对路径如 D:\Downloads，或相对 Volume 的子目录名"
            >
              <button type="button" className="btn small" onClick={() => void chooseDirectory()}>
                选择...
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => void openPath(String(form.root ?? "").trim() || volume)}
                disabled={!volume}
              >
                打开
              </button>
            </TextField>
          </div>

          <div className="settings-card">
            <h3>保存内容</h3>
            <Toggle
              checked={boolField("download", true)}
              onChange={(v) => setField("download", v)}
              label="保存视频 / 图片"
              description="关闭后只采集数据、不下载文件"
            />
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">视频画质</span>
                <span className="option-desc">
                  原画会额外尝试抖音源版本，体积更大；源版本不可用时自动回退到最高播放画质
                </span>
              </span>
              <select
                className="inline-select"
                aria-label="视频画质"
                value={boolField("original_quality") ? "original" : "highest"}
                onChange={(e) => setField("original_quality", e.target.value === "original")}
              >
                <option value="highest">最高播放画质（默认）</option>
                <option value="original">原画（尝试获取源版本）</option>
              </select>
            </div>
            <Toggle
              checked={boolField("static_cover")}
              onChange={(v) => setField("static_cover", v)}
              label="保存封面"
              description="保存作品静态封面图"
            />
            <Toggle
              checked={boolField("dynamic_cover")}
              onChange={(v) => setField("dynamic_cover", v)}
              label="保存动态封面"
              description="保存动态封面（动图 / 视频封面）"
            />
            <Toggle
              checked={boolField("music")}
              onChange={(v) => setField("music", v)}
              label="保存音乐"
              description="同时下载作品使用的背景音乐"
            />
            <div className="option-row">
              <span className="option-text">
                <span className="option-title">保存作品数据</span>
                <span className="option-desc">把采集到的作品信息写入数据文件（DouK 对应 storage_format）</span>
              </span>
              <select
                className="inline-select"
                aria-label="保存作品数据"
                value={String(form.storage_format ?? "")}
                onChange={(e) => setField("storage_format", e.target.value)}
              >
                <option value="">不保存</option>
                <option value="sql">SQLite（DetailData.db）</option>
                <option value="xlsx">XLSX</option>
                <option value="csv">CSV</option>
              </select>
            </div>
          </div>

          <div className="settings-card">
            <h3>文件名</h3>
            <div className="field">
              <div className="field-label-row">
                <label htmlFor="name-format-input">命名模板</label>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setShowVars((value) => !value)}
                  aria-expanded={showVars}
                >
                  {"{}"} 变量
                </button>
              </div>
              <input
                id="name-format-input"
                type="text"
                value={String(form.name_format ?? "")}
                placeholder="create_time type nickname desc"
                onChange={(e) => setField("name_format", e.target.value)}
              />
              <span className="hint">用空格分隔变量，最终用「分隔符」连接；填错会自动回退到默认模板</span>
            </div>
            {showVars && (
              <div className="var-panel" role="note">
                {NAME_VARIABLES.map((item) => (
                  <div className="var-row" key={item.token}>
                    <code>{`{${item.token}}`}</code>
                    <span>{item.desc}</span>
                  </div>
                ))}
                <div className="tiny muted">DouK 实际写法不带花括号，例如：create_time type nickname desc</div>
              </div>
            )}
            <div className="field-grid">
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
                hint="最小 16，默认 64"
              />
              <NumberField
                label="文件名最大长度"
                value={numberOf(form.name_length, 128)}
                min={32}
                onChange={(v) => setField("name_length", v)}
                hint="最小 32，默认 128"
              />
              <NumberField
                label="描述截断长度"
                value={numberOf(form.truncate, 50)}
                min={25}
                onChange={(v) => setField("truncate", v)}
                hint="控制台 / 日志显示作品描述时的截断长度，默认 50"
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
            <TextField
              label="单作品文件夹名"
              value={String(form.folder_name ?? "")}
              onChange={(v) => setField("folder_name", v)}
              placeholder="Download"
              hint="未开启「每作品一个文件夹」时的默认子目录，默认 Download"
            />
            <div className="tree-preview" aria-label="保存目录预览">
              {previewText}
            </div>
            <div className="tiny muted">
              预览按 DouK 的命名与过滤规则模拟（示例：Tsuki 的图集《婚纱都被你弄脏了》）。作者主页批量下载时，DouK
              会按「UID作者_昵称_发布作品」等固定目录归档，不在本页配置。
            </div>
          </div>

          <div className="settings-card">
            <h3>速度与重试</h3>
            <div className="field-grid">
              <NumberField
                label="请求超时（秒）"
                value={numberOf(form.timeout, 10)}
                min={2}
                onChange={(v) => setField("timeout", v)}
                hint="最小 2，默认 10"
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
            <div className="tiny muted">DouK 按任务串行下载，不提供 Douzy 的多任务并发数 / 每秒请求数选项。</div>
          </div>

          <div className="settings-card span-2">
            <h3>网络</h3>
            <div className="field-grid">
              <TextField
                label="代理地址"
                value={String(form.proxy ?? "")}
                onChange={(v) => setField("proxy", v)}
                placeholder="http://127.0.0.1:7890"
                hint="抖音请求使用的代理，如 http://127.0.0.1:7890；留空跟随系统代理"
              />
              <TextField
                label="TikTok 代理"
                value={String(form.proxy_tiktok ?? "")}
                onChange={(v) => setField("proxy_tiktok", v)}
                placeholder="http://127.0.0.1:7890"
                hint="TikTok 请求使用的代理；留空跟随系统代理"
              />
            </div>
          </div>
        </div>
      )}

      {tab === "douyin" && (
        <div className="settings-grid">
          <AccountCard
            platform="douyin"
            meta={meta}
            profile={profiles.douyin}
            busy={loginBusy !== null || cookieBusy}
            onLogin={() => void handleLogin("douyin")}
            onLogout={() => void handleLogout("douyin")}
            cookieDraft={cookieText.douyin}
            onCookieDraft={(value) => setCookieText((prev) => ({ ...prev, douyin: value }))}
            onSaveCookie={() => void saveCookie("douyin")}
            onClearCookie={() => void clearCookie("douyin")}
            manualOpen={manualOpen.douyin}
            onToggleManual={() => setManualOpen((prev) => ({ ...prev, douyin: !prev.douyin }))}
          />
          <div className="settings-card">
            <h3>我的主页链接</h3>
            <div className="field">
              <label htmlFor="owner-url-input">我的主页链接</label>
              <input
                id="owner-url-input"
                type="text"
                value={ownerUrl}
                onChange={(e) => changeOwnerUrl(e.target.value)}
                placeholder="https://www.douyin.com/user/…"
              />
              <span className="hint">
                用于「喜欢作品」「收藏作品」；登录成功后会自动填写当前账号的主页链接。
              </span>
            </div>
          </div>
          <div className="settings-card">
            <h3>平台与高级选项</h3>
            <Toggle
              checked={boolField("douyin_platform", true)}
              onChange={(v) => setField("douyin_platform", v)}
              label="启用抖音平台"
              description="关闭后引擎不初始化抖音参数（一般保持开启）"
            />
            <TextField
              label="ffmpeg 路径"
              value={String(form.ffmpeg ?? "")}
              onChange={(v) => setField("ffmpeg", v)}
              hint="留空自动查找；用于视频封面抽取"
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
        </div>
      )}

      {tab === "tiktok" && (
        <div className="settings-grid">
          <AccountCard
            platform="tiktok"
            meta={meta}
            profile={profiles.tiktok}
            busy={loginBusy !== null || cookieBusy}
            onLogin={() => void handleLogin("tiktok")}
            onLogout={() => void handleLogout("tiktok")}
            cookieDraft={cookieText.tiktok}
            onCookieDraft={(value) => setCookieText((prev) => ({ ...prev, tiktok: value }))}
            onSaveCookie={() => void saveCookie("tiktok")}
            onClearCookie={() => void clearCookie("tiktok")}
            manualOpen={manualOpen.tiktok}
            onToggleManual={() => setManualOpen((prev) => ({ ...prev, tiktok: !prev.tiktok }))}
          />
          <div className="settings-card">
            <h3>平台</h3>
            <Toggle
              checked={boolField("tiktok_platform", true)}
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
              桌面版未实现 Douzy 的 YouTube / Telegram / X 平台。
            </p>
          </div>
        </div>
      )}

      {tab === "about" && (
        <div className="settings-grid">
          <div className="settings-card span-2">
            <div className="card-head">
              <h3>连通性自检</h3>
              <div className="hero-row">
                {diag && (
                  <span className={`status-pill ${diagOk === diagTotal ? "" : "off"}`}>
                    {diagOk}/{diagTotal} 项正常
                  </span>
                )}
                <button type="button" className="btn small" onClick={() => void runDiag()} disabled={diagLoading}>
                  {diagLoading ? "检测中…" : "重新检测"}
                </button>
              </div>
            </div>
            <div className="tiny muted">逐项检测本机后台服务、代理配置与抖音 / TikTok 的网络连通性。</div>
            {diag && (
              <div className="diag-list">
                {diag.items.map((item) => (
                  <div className="diag-row" key={item.key}>
                    <span className={`diag-dot ${item.ok ? "ok" : "bad"}`}>{item.ok ? "✓" : "✕"}</span>
                    <span className="diag-label">{item.label}</span>
                    <span className="diag-detail">{item.detail}</span>
                    <span className="diag-ms">{item.ms ? `${item.ms} ms` : ""}</span>
                  </div>
                ))}
                <div className="tiny muted">检测时间：{formatDate(diag.checkedAt) || diag.checkedAt}</div>
              </div>
            )}
          </div>

          <div className="settings-card">
            <h3>后台服务</h3>
            <div className="kv">
              <span className="k">状态</span>
              <span className="v">
                <span className="status-pill">运行中</span>
              </span>
              <span className="k">端口</span>
              <span className="v mono">{runtime?.port ?? "-"}</span>
              <span className="k">PID</span>
              <span className="v mono">{runtime?.pid ?? "-"}</span>
              <span className="k">模式</span>
              <span className="v">{runtime ? (runtime.packaged ? "安装版" : "开发模式") : "-"}</span>
              <span className="k">启动时间</span>
              <span className="v">{runtime?.startedAt ? formatDate(runtime.startedAt) : "-"}</span>
              <span className="k">鉴权令牌</span>
              <span className="v">{runtime?.tokenConfigured ? "已配置" : "-"}</span>
            </div>
            <div className="hero-row">
              <button type="button" className="btn" onClick={() => void restartSidecar()} disabled={restarting}>
                {restarting ? "重启中…" : "重启后台服务"}
              </button>
              <span className="tiny muted">任务一直卡住不动时可以试试，会中断正在运行的任务</span>
            </div>
          </div>

          <div className="settings-card">
            <h3>关于</h3>
            <div className="kv">
              <span className="k">桌面版版本</span>
              <span className="v">DouK Desktop {runtime?.version || "0.1.0"}</span>
              <span className="k">内置引擎</span>
              <span className="v">DouK-Downloader V5.8（fork 自 JoeanAmier/TikTokDownloader）</span>
              <span className="k">开源许可</span>
              <span className="v">GNU GPL-3.0</span>
              <span className="k">上游仓库</span>
              <span className="v mono">https://github.com/JoeanAmier/TikTokDownloader</span>
            </div>
            <p className="settings-note">
              DouK Desktop 是基于开源 DouK-Downloader 的独立桌面端，与抖音、TikTok 及其关联公司无隶属或合作关系。
              请仅下载你有权利保存的内容，并自行承担使用责任。
            </p>
          </div>

          <div className="settings-card span-2">
            <h3>功能范围与帮助</h3>
            <p className="settings-note">
              DouK 引擎支持：抖音 / TikTok 单作品、博主主页、合集、收藏夹、喜欢 / 收藏作品与收藏音乐下载；不包含 Douzy
              的关注列表、订阅自动检查、评论采集、直播录制、语音转录等扩展功能，本页也不会显示这些无效开关。
            </p>
            <div className="hero-row">
              <button
                type="button"
                className="btn"
                onClick={() => void openPath(meta?.volume)}
                disabled={!meta?.volume}
              >
                打开数据目录
              </button>
              <button type="button" className="btn" onClick={openSettingsFile} disabled={!meta?.volume}>
                打开配置文件
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
