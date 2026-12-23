import { useEffect, useState } from "react";
import { api } from "../api";
import { useAppStore } from "../store";

type TabKey = "likes" | "collection" | "collects" | "music";

const TABS: { key: TabKey; label: string; description: string }[] = [
  { key: "likes", label: "喜欢作品", description: "下载当前登录账号「喜欢」列表里的作品（需要登录 Cookie + 我的主页链接）。" },
  { key: "collection", label: "收藏作品", description: "下载当前登录账号的收藏作品（需要登录 Cookie + 我的主页链接）。" },
  { key: "collects", label: "收藏夹", description: "先拉取收藏夹列表，再选择要下载的收藏夹。" },
  { key: "music", label: "收藏音乐", description: "下载当前登录账号收藏的音乐（保存到 Music 目录）。" },
];

export function FavoritesPage() {
  const settings = useAppStore((s) => s.settings);
  const setToast = useAppStore((s) => s.setToast);
  const refreshJobs = useAppStore((s) => s.refreshJobs);
  const refreshStats = useAppStore((s) => s.refreshStats);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const [tab, setTab] = useState<TabKey>("likes");
  const [collects, setCollects] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [ownerUrl, setOwnerUrl] = useState(settings?.owner_url || "");
  const [savingOwner, setSavingOwner] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setOwnerUrl(settings?.owner_url || ""); }, [settings?.owner_url]);

  const saveOwner = async () => {
    if (savingOwner) return;
    setSavingOwner(true);
    try {
      await api.updateSettings({}, ownerUrl.trim());
      await Promise.allSettled([refreshSettings()]);
      setError("");
      setToast("已保存我的主页链接");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingOwner(false);
    }
  };

  const start = async (fn: () => Promise<unknown>) => {
    setLoading(true);
    setError("");
    try {
      await fn();
      await Promise.allSettled([refreshJobs(), refreshStats()]);
      setToast("已加入任务队列");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setToast(message);
    } finally {
      setLoading(false);
    }
  };

  const loadCollects = async () => {
    setLoading(true);
    setError("");
    try {
      setCollects(await api.listCollects());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCollects([]);
      setError(message);
      setToast(message);
    } finally {
      setLoading(false);
    }
  };

  const current = TABS.find((item) => item.key === tab)!;
  const needsDouyinLogin = settings?._meta?.has_douyin_login === false;
  const settingsError = settings?._meta?.settings_error || "";
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">收藏与喜欢</h2>
          <div className="page-sub">需要登录 Cookie 对应账号；部分功能需要「我的主页链接」</div>
        </div>
      </div>
      <div className="card cookie-box">
        <div className="card-head"><span>我的主页链接（owner_url）</span></div>
        <div className="hero-row">
          <input
            className="link-input"
            style={{ height: 34 }}
            placeholder="https://www.douyin.com/user/…（登录账号自己的主页）"
            value={ownerUrl}
            onChange={(event) => setOwnerUrl(event.target.value)}
          />
          <button className="btn" onClick={saveOwner} disabled={savingOwner}>
            {savingOwner ? "保存中…" : "保存"}
          </button>
        </div>
        <div className="tiny muted">用于「喜欢作品」「收藏作品」；收藏夹和收藏音乐直接使用 Cookie，不需要这个链接。</div>
      </div>
      {settingsError && (
        <div className="parsed-row" role="alert">
          <span className="t-danger">settings.json 已损坏：{settingsError}。请先到设置页修复后再使用收藏与喜欢。</span>
        </div>
      )}
      <div className="tabs" role="tablist" aria-label="收藏与喜欢">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`tab ${tab === item.key ? "active" : ""}`}
            onClick={() => { setTab(item.key); setError(""); }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="card">
        <div className="card-head"><span>{current.label}</span></div>
        <div className="tiny muted">{current.description}</div>
        {error && <div className="parsed-row" style={{ marginTop: 8 }} role="alert"><span className="t-danger">{error}</span></div>}
        {tab === "collects" ? (
          <div style={{ marginTop: 10 }}>
            <div className="hero-row">
              <button className="btn" onClick={loadCollects} disabled={loading}>拉取收藏夹列表</button>
              <span className="tiny muted">已加载 {collects.length} 个收藏夹</span>
            </div>
            {collects.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {collects.map((collect) => (
                  <div className="list-row" key={collect.id}>
                    <span style={{ flex: 1 }}>{collect.name}</span>
                    <span className="tiny muted mono">{collect.id}</span>
                    <button
                      className="btn small primary"
                      disabled={loading}
                      onClick={() => start(() => api.downloadCollect(collect.id, collect.name))}
                    >
                      下载
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="hero-row" style={{ marginTop: 10 }}>
            <button className="btn primary" disabled={loading} onClick={() => start(() => api.favoriteAction(tab))}>
              开始下载{current.label}
            </button>
          </div>
        )}
        {needsDouyinLogin && !settingsError && (
          <div className="tiny muted" style={{ marginTop: 6 }}>需要先在设置页保存抖音登录 Cookie</div>
        )}
      </div>
    </div>
  );
}
