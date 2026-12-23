import { useAppStore, type PageKey } from "../store";

const NAV: { key: PageKey; label: string; icon: string; group: string }[] = [
  { key: "home", label: "链接任务", icon: "🔗", group: "下载" },
  { key: "queue", label: "多链接队列", icon: "☰", group: "下载" },
  { key: "favorites", label: "收藏与喜欢", icon: "♡", group: "账号内容" },
  { key: "tasks", label: "任务中心", icon: "▤", group: "管理" },
  { key: "archive", label: "作品档案", icon: "▦", group: "管理" },
];

const GROUPS = ["下载", "账号内容", "管理"];

export function Sidebar() {
  const page = useAppStore((s) => s.page);
  const setPage = useAppStore((s) => s.setPage);
  const meta = useAppStore((s) => s.settings?._meta);
  const profiles = useAppStore((s) => s.profiles);
  const douyinText = meta?.has_douyin_login ? "已登录" : meta?.has_douyin_cookie ? "Cookie 待检查" : "未登录";
  const tiktokText = meta?.has_tiktok_login ? "已登录" : meta?.has_tiktok_cookie ? "Cookie 待检查" : "未登录";
  const douyinName = profiles.douyin?.nickname || "抖音账号";
  const tiktokName = profiles.tiktok?.nickname || "TikTok 账号";
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">◆</span>
        <span>DouK Desktop</span>
        <span className="brand-badge">V5.8</span>
      </div>
      <div className="account-card" onClick={() => setPage("settings")}>
        <div className="account-row">
          {profiles.douyin?.avatar ? (
            <img className="account-avatar" src={profiles.douyin.avatar} alt="" />
          ) : (
            <span className="account-dot" data-on={meta?.has_douyin_login ? "1" : "0"} />
          )}
          <span className="account-name">{douyinName}</span>
          <span className="account-status">{douyinText}</span>
        </div>
        <div className="account-row">
          {profiles.tiktok?.avatar ? (
            <img className="account-avatar" src={profiles.tiktok.avatar} alt="" />
          ) : (
            <span className="account-dot" data-on={meta?.has_tiktok_login ? "1" : "0"} />
          )}
          <span className="account-name">{tiktokName}</span>
          <span className="account-status">{tiktokText}</span>
        </div>
        <div className="account-manage">管理 →</div>
      </div>
      {GROUPS.map((group) => (
        <div className="nav-group" key={group}>
          <div className="nav-title">{group}</div>
          {NAV.filter((item) => item.group === group).map((item) => (
            <button
              key={item.key}
              className={`nav-item ${page === item.key ? "active" : ""}`}
              onClick={() => setPage(item.key)}
            >
              <span>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="sidebar-footer">
        <button
          className={`nav-item ${page === "settings" ? "active" : ""}`}
          onClick={() => setPage("settings")}
        >
          <span>⚙</span>
          <span>设置</span>
        </button>
      </div>
    </aside>
  );
}
