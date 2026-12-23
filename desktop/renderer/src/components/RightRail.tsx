import { useAppStore } from "../store";

async function pasteClipboardLink(setToast: (text: string | null) => void) {
  if (!window.douk?.readClipboard) return;
  try {
    const text = await window.douk.readClipboard();
    if (!text || !text.trim()) return;
    const state = useAppStore.getState();
    state.setPendingLink(text);
    state.setPage("home");
  } catch (err) {
    setToast(err instanceof Error ? err.message : String(err));
  }
}

export function RightRail() {
  const stats = useAppStore((s) => s.stats);
  const settings = useAppStore((s) => s.settings);
  const setPage = useAppStore((s) => s.setPage);
  const setToast = useAppStore((s) => s.setToast);
  const volume = settings?._meta?.volume || "";
  const target = (settings?.root as string | null) || volume;
  const openTarget = async () => {
    if (!target || !window.douk?.openPath) return;
    try {
      const result = await window.douk.openPath(target);
      if (result) setToast(result);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };
  const paste = async () => {
    await pasteClipboardLink(setToast);
  };
  return (
    <aside className="right-rail">
      <div className="rail-card">
        <div className="card-head">
          <span>今天</span>
          <span className="tiny muted">{new Date().toLocaleDateString("zh-CN")}</span>
        </div>
        <div className="stats-grid">
          <div className="stat-card green">
            <div className="stat-num">{stats.saved}</div>
            <div className="stat-label">已保存</div>
          </div>
          <div className="stat-card amber">
            <div className="stat-num">{stats.in_progress}</div>
            <div className="stat-label">进行中</div>
          </div>
          <div className="stat-card red">
            <div className="stat-num">{stats.needs_attention}</div>
            <div className="stat-label">需处理</div>
          </div>
        </div>
        <div className="path-box">
          <div className="tiny muted">保存到</div>
          <div className="path-text" title={target}>{target}</div>
          <button className="btn small" onClick={openTarget}>打开</button>
        </div>
        <button className="kbd-hint" onClick={paste}>
          <span>Ctrl + Shift + V</span> 贴剪贴板链接
        </button>
      </div>
      <div className="rail-card">
        <div className="card-head"><span>账号内容</span></div>
        <button className="rail-link pink" onClick={() => setPage("favorites")}>
          <span>♡ 收藏与喜欢</span><span>→</span>
        </button>
        <button className="rail-link cream" onClick={() => setPage("tasks")}>
          <span>▤ 任务中心</span><span>→</span>
        </button>
        <button className="rail-link mint" onClick={() => setPage("archive")}>
          <span>▦ 作品档案</span><span>→</span>
        </button>
      </div>
    </aside>
  );
}
