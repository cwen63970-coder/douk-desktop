import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Toggle } from "../components/Toggle";
import { useAppStore } from "../store";
import type { AppSettings } from "../types";

type TabKey = "general" | "network" | "douyin" | "tiktok" | "about";
type Platform = "douyin" | "tiktok";

const TABS: { key: TabKey; label: string }[] = [
  { key: "general", label: "通用" },
  { key: "network", label: "下载与网络" },
  { key: "douyin", label: "抖音" },
  { key: "tiktok", label: "TikTok" },
  { key: "about", label: "帮助与诊断" },
];

const EDITABLE_KEYS = [
  "root", "folder_name", "proxy", "proxy_tiktok", "twc_tiktok", "timeout", "max_retry", "max_size",
  "original_quality", "music", "static_cover", "dynamic_cover", "folder_mode", "storage_format",
  "name_format", "desc_length", "name_length", "date_format", "split",
] as const;

type EditableKey = (typeof EDITABLE_KEYS)[number];

const INT_KEYS: ReadonlySet<EditableKey> = new Set<EditableKey>([
  "timeout", "max_retry", "max_size", "desc_length", "name_length",
]);

const PLATFORM_LABEL: Record<Platform, string> = { douyin: "抖音", tiktok: "TikTok" };

function formFromSettings(settings: AppSettings): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of EDITABLE_KEYS) next[key] = settings[key];
  return next;
}

export function SettingsPage() {
  const settings = useAppStore((s) => s.settings);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const setToast = useAppStore((s) => s.setToast);
  const [tab, setTab] = useState<TabKey>("general");
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [ownerUrl, setOwnerUrl] = useState("");
  const [cookieText, setCookieText] = useState<Record<Platform, string>>({ douyin: "", tiktok: "" });
  const [saving, setSaving] = useState(false);
  const [cookieBusy, setCookieBusy] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    // Never wipe unsaved edits (e.g. when a cookie save refreshes settings meta).
    if (!settings || dirtyRef.current) return;
    setForm(formFromSettings(settings));
    setOwnerUrl(settings.owner_url || "");
  }, [settings]);

  const meta = settings?._meta;
  const busy = saving || cookieBusy;
  const setField = (key: EditableKey, value: unknown) => {
    dirtyRef.current = true;
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  const changeOwnerUrl = (value: string) => {
    dirtyRef.current = true;
    setOwnerUrl(value);
  };
  const boolField = (key: EditableKey) => Boolean(form[key]);

  const save = async () => {
    if (busy) return;
    setSaving(true);
    try {
      const values: Record<string, unknown> = {};
      for (const key of EDITABLE_KEYS) {
        const value = form[key];
        if (INT_KEYS.has(key)) {
          if (value === null || value === undefined || value === "") continue;
          const num = Number(value);
          if (Number.isFinite(num)) values[key] = Math.trunc(num);
        } else if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
          values[key] = value;
        }
      }
      const updated = await api.updateSettings(values, ownerUrl.trim());
      dirtyRef.current = false;
      setForm(formFromSettings(updated));
      setOwnerUrl(updated.owner_url || "");
      await refreshSettings().catch(() => {});
      setToast("设置已保存");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const saveCookie = async (platform: Platform) => {
    if (busy) return;
    const draft = cookieText[platform].trim();
    if (!draft) { setToast("请先粘贴 Cookie"); return; }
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
    if (busy) return;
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

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">设置</h2>
          <div className="page-sub">修改后点击底部「保存设置」；有任务进行中时暂不能修改</div>
        </div>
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
        <div className="settings-card">
          <h3>通用</h3>
          <div className="kv">
            <span className="k">界面语言</span><span className="v">简体中文</span>
            <span className="k">数据目录</span><span className="v mono">{meta?.volume || "-"}</span>
            <span className="k">说明</span><span className="v">首次启动自动复用现有 DouK Volume（Cookie、settings.json、下载记录、DetailData.db）</span>
          </div>
          <div className="hero-row">
            <button className="btn" onClick={() => openPath(meta?.volume)}>打开数据目录</button>
          </div>
        </div>
      )}

      {tab === "network" && (
        <div className="settings-card">
          <h3>下载与网络</h3>
          <div className="field-grid">
            <div className="field">
              <label>保存根目录（root，留空=Volume）</label>
              <input type="text" value={String(form.root ?? "")} onChange={(e) => setField("root", e.target.value)} />
            </div>
            <div className="field">
              <label>单作品文件夹名（folder_name）</label>
              <input type="text" value={String(form.folder_name ?? "")} onChange={(e) => setField("folder_name", e.target.value)} />
            </div>
            <div className="field">
              <label>抖音代理（proxy）</label>
              <input type="text" value={String(form.proxy ?? "")} onChange={(e) => setField("proxy", e.target.value)} />
            </div>
            <div className="field">
              <label>TikTok 代理（proxy_tiktok）</label>
              <input type="text" value={String(form.proxy_tiktok ?? "")} onChange={(e) => setField("proxy_tiktok", e.target.value)} />
            </div>
            <div className="field">
              <label>超时（秒，timeout）</label>
              <input type="number" min={1} value={Number(form.timeout ?? 10)} onChange={(e) => setField("timeout", Math.max(1, Number(e.target.value) || 1))} />
            </div>
            <div className="field">
              <label>重试次数（max_retry）</label>
              <input type="number" min={0} value={Number(form.max_retry ?? 5)} onChange={(e) => setField("max_retry", Math.max(0, Number(e.target.value) || 0))} />
            </div>
            <div className="field">
              <label>文件大小上限（字节，0=不限）</label>
              <input type="number" min={0} value={Number(form.max_size ?? 0)} onChange={(e) => setField("max_size", Math.max(0, Number(e.target.value) || 0))} />
            </div>
          </div>
        </div>
      )}

      {tab === "douyin" && (
        <>
          <div className="settings-card">
            <h3>抖音 Cookie</h3>
            <div className="cookie-box">
              <div className="hero-row">
                <span className={`status-pill ${meta?.has_douyin_login ? "" : "off"}`}>
                  {meta?.has_douyin_login ? "已登录" : meta?.has_douyin_cookie ? "Cookie 待检查" : "未登录"}
                </span>
                <span className="tiny muted">从浏览器复制 Cookie（含 sessionid_ss）粘贴到下方</span>
              </div>
              <textarea
                className="textarea"
                style={{ minHeight: 70 }}
                placeholder="粘贴 Cookie：sessionid_ss=...; ttwid=...; 或 JSON 对象"
                value={cookieText.douyin}
                onChange={(e) => setCookieText((prev) => ({ ...prev, douyin: e.target.value }))}
              />
              <div className="hero-row">
                <button className="btn primary" onClick={() => saveCookie("douyin")} disabled={busy}>保存 Cookie</button>
                <button className="btn danger" onClick={() => clearCookie("douyin")} disabled={busy}>清除 Cookie</button>
              </div>
            </div>
          </div>
          <div className="settings-card">
            <h3>下载选项</h3>
            <Toggle checked={boolField("original_quality")} onChange={(v) => setField("original_quality", v)} label="视频原画（original_quality：尝试获取抖音源版本）" />
            <Toggle checked={boolField("music")} onChange={(v) => setField("music", v)} label="保存作品音乐（music）" />
            <Toggle checked={boolField("static_cover")} onChange={(v) => setField("static_cover", v)} label="保存静态封面（static_cover）" />
            <Toggle checked={boolField("dynamic_cover")} onChange={(v) => setField("dynamic_cover", v)} label="保存动态封面（dynamic_cover）" />
            <Toggle checked={boolField("folder_mode")} onChange={(v) => setField("folder_mode", v)} label="每作品一个文件夹（folder_mode）" />
            <div className="field-grid">
              <div className="field">
                <label>采集数据格式（storage_format）</label>
                <select value={String(form.storage_format ?? "")} onChange={(e) => setField("storage_format", e.target.value)}>
                  <option value="">不保存</option>
                  <option value="sql">SQLite（Data/DetailData.db）</option>
                  <option value="xlsx">XLSX</option>
                  <option value="csv">CSV</option>
                </select>
              </div>
              <div className="field">
                <label>命名模板（name_format）</label>
                <input type="text" value={String(form.name_format ?? "")} onChange={(e) => setField("name_format", e.target.value)} />
              </div>
              <div className="field">
                <label>描述最大长度（desc_length）</label>
                <input type="number" min={1} value={Number(form.desc_length ?? 64)} onChange={(e) => setField("desc_length", Math.max(1, Number(e.target.value) || 1))} />
              </div>
              <div className="field">
                <label>文件名最大长度（name_length）</label>
                <input type="number" min={1} value={Number(form.name_length ?? 128)} onChange={(e) => setField("name_length", Math.max(1, Number(e.target.value) || 1))} />
              </div>
              <div className="field">
                <label>日期格式（date_format）</label>
                <input type="text" value={String(form.date_format ?? "")} onChange={(e) => setField("date_format", e.target.value)} />
              </div>
              <div className="field">
                <label>分隔符（split）</label>
                <input type="text" value={String(form.split ?? "")} onChange={(e) => setField("split", e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label>我的主页链接（owner_url，用于「收藏与喜欢」）</label>
              <input
                type="text"
                value={ownerUrl}
                onChange={(e) => changeOwnerUrl(e.target.value)}
                placeholder="https://www.douyin.com/user/…"
              />
            </div>
          </div>
        </>
      )}

      {tab === "tiktok" && (
        <div className="settings-card">
          <h3>TikTok</h3>
          <div className="cookie-box">
            <div className="hero-row">
              <span className={`status-pill ${meta?.has_tiktok_login ? "" : "off"}`}>
                {meta?.has_tiktok_login ? "已登录" : meta?.has_tiktok_cookie ? "Cookie 待检查" : "未登录"}
              </span>
              <span className="tiny muted">粘贴 TikTok Cookie 后保存</span>
            </div>
            <textarea
              className="textarea"
              style={{ minHeight: 70 }}
              placeholder="粘贴 TikTok Cookie"
              value={cookieText.tiktok}
              onChange={(e) => setCookieText((prev) => ({ ...prev, tiktok: e.target.value }))}
            />
            <div className="hero-row">
              <button className="btn primary" onClick={() => saveCookie("tiktok")} disabled={busy}>保存 Cookie</button>
              <button className="btn danger" onClick={() => clearCookie("tiktok")} disabled={busy}>清除 Cookie</button>
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label>twc_tiktok（一般无需填写）</label>
              <input type="text" value={String(form.twc_tiktok ?? "")} onChange={(e) => setField("twc_tiktok", e.target.value)} />
            </div>
          </div>
          <div className="tiny muted">TikTok 的画质 / 音乐 / 封面 / 命名等选项与抖音共用「抖音」页的设置。</div>
        </div>
      )}

      {tab === "about" && (
        <div className="settings-card">
          <h3>帮助与诊断</h3>
          <div className="kv">
            <span className="k">桌面版版本</span><span className="v">DouK Desktop 0.1.0</span>
            <span className="k">内置引擎</span><span className="v">DouK-Downloader V5.8（fork 自 JoeanAmier/TikTokDownloader）</span>
            <span className="k">开源许可</span><span className="v">GNU General Public License v3.0</span>
            <span className="k">上游仓库</span><span className="v">https://github.com/JoeanAmier/TikTokDownloader</span>
            <span className="k">数据目录</span><span className="v mono">{meta?.volume || "-"}</span>
          </div>
          <div className="hero-row">
            <button className="btn" onClick={() => openPath(meta?.volume)}>打开数据目录</button>
            <button
              className="btn"
              onClick={() => { if (meta?.volume) openPath(`${meta.volume}/settings.json`); }}
              disabled={!meta?.volume}
            >
              打开配置文件
            </button>
          </div>
        </div>
      )}

      {(tab === "network" || tab === "douyin" || tab === "tiktok") && (
        <div className="save-bar">
          <button className="btn primary" onClick={save} disabled={busy}>
            {saving ? "保存中…" : "保存设置"}
          </button>
        </div>
      )}
    </div>
  );
}
