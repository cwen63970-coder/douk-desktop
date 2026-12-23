import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { JobCard } from "../components/JobCard";
import { formatDate } from "../lib/format";
import { useAppStore } from "../store";
import type { JobItem } from "../types";

const FILTERS = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "attention", label: "需处理" },
  { key: "completed", label: "已完成" },
  { key: "cancelled", label: "已取消" },
];

const ACTIVE_STATUSES = ["queued", "parsing", "collecting", "running"];

function matchFilter(status: string, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "active") return ACTIVE_STATUSES.includes(status);
  if (filter === "attention") return ["partial", "failed"].includes(status);
  return status === filter;
}

export function TaskCenterPage() {
  const jobs = useAppStore((s) => s.jobs);
  const setToast = useAppStore((s) => s.setToast);
  const [filter, setFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [items, setItems] = useState<JobItem[]>([]);
  const [loading, setLoading] = useState(false);
  const prevSelectedRef = useRef<string | null>(null);

  const selectedJob = selectedId ? jobs.find((job) => job.id === selectedId) ?? null : null;
  // While the selected job is active, re-fetch its items whenever the store
  // reports a status or counter change so the detail table updates live.
  const liveKey = selectedJob && ACTIVE_STATUSES.includes(selectedJob.status)
    ? `${selectedJob.status}:${selectedJob.total}:${selectedJob.success}:${selectedJob.skipped}:${selectedJob.failed}`
    : "";

  useEffect(() => {
    if (!selectedId) {
      prevSelectedRef.current = null;
      setItems([]);
      setLoading(false);
      return;
    }
    const selectionChanged = prevSelectedRef.current !== selectedId;
    prevSelectedRef.current = selectedId;
    let cancelled = false;
    if (selectionChanged) {
      setItems([]);
      setLoading(true);
    }
    api.getJob(selectedId)
      .then((job) => {
        if (cancelled) return;
        setItems(job.items || []);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        // Only surface errors for an explicit selection, not background refreshes.
        if (selectionChanged) setToast(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [selectedId, liveKey, setToast]);

  const toggleSelect = (id: string) => {
    if (selectedId === id) {
      setSelectedId(null);
      setItems([]);
      setLoading(false);
      return;
    }
    // Clear synchronously so the previous job's items never render under the new one.
    setItems([]);
    setLoading(true);
    setSelectedId(id);
  };

  const reveal = async (path?: string | null) => {
    if (!path || !window.douk?.showItemInFolder) return;
    try {
      await window.douk.showItemInFolder(path);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  const visible = jobs.filter((job) => matchFilter(job.status, filter));
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">任务中心</h2>
          <div className="page-sub">全部历史任务与逐作品明细</div>
        </div>
      </div>
      <div className="tabs">
        {FILTERS.map((item) => (
          <button key={item.key} className={`tab ${filter === item.key ? "active" : ""}`} onClick={() => setFilter(item.key)}>
            {item.label}
          </button>
        ))}
      </div>
      {visible.length === 0 && <div className="card"><div className="empty">没有符合条件的任务。</div></div>}
      {visible.map((job) => (
        <div key={job.id}>
          <div
            onClick={(event) => {
              // Buttons inside JobCard (取消 / 重试) must not toggle the detail panel.
              if ((event.target as HTMLElement).closest("button")) return;
              toggleSelect(job.id);
            }}
            style={{ cursor: "pointer" }}
          >
            <JobCard job={job} />
            <div className="tiny muted" style={{ padding: "4px 6px" }}>
              {formatDate(job.created_at)} · {selectedId === job.id ? "点击收起明细" : "点击查看明细"}
            </div>
          </div>
          {selectedId === job.id && (
            <div className="card" style={{ marginTop: 6 }}>
              {loading ? (
                <div className="empty">加载中…</div>
              ) : items.length === 0 ? (
                <div className="empty">暂无作品明细（任务尚未采集到列表，或数据为空）。</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr><th>标题</th><th>类型</th><th>状态</th><th>原因 / 文件</th></tr>
                  </thead>
                  <tbody>
                    {items.map((item, index) => (
                      <tr key={`${item.aweme_id}-${index}`}>
                        <td title={item.title}>{item.title || item.aweme_id}</td>
                        <td>{item.type}</td>
                        <td>{item.status}</td>
                        <td>
                          {item.reason && <span className="t-danger">{item.reason}</span>}
                          {item.file_path && (
                            <button className="btn small" style={{ marginLeft: 6 }} onClick={() => reveal(item.file_path)}>
                              打开位置
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
