import { useState } from "react";
import { api } from "../api";
import { kindLabel } from "../lib/format";
import { useAppStore } from "../store";
import type { Job } from "../types";

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  parsing: "解析中",
  collecting: "采集列表中",
  running: "下载中",
  completed: "已完成",
  partial: "部分需处理",
  failed: "失败",
  cancelled: "已取消",
};

export function JobCard({ job }: { job: Job }) {
  const setToast = useAppStore((s) => s.setToast);
  const refreshJobs = useAppStore((s) => s.refreshJobs);
  const refreshStats = useAppStore((s) => s.refreshStats);
  const refreshWorks = useAppStore((s) => s.refreshWorks);
  const [busy, setBusy] = useState(false);
  const done = job.success + job.skipped + job.failed;
  const pct = job.total > 0 ? Math.min(100, Math.round((done / job.total) * 100)) : job.status === "completed" ? 100 : 0;
  const runAction = async (fn: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      setToast(message);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
      setBusy(false);
      return;
    }
    // Refresh failures must not replace the success toast.
    await Promise.allSettled([refreshJobs(), refreshStats(), refreshWorks()]);
    setBusy(false);
  };
  const active = ["queued", "parsing", "collecting", "running"].includes(job.status);
  const retryable = ["partial", "failed", "cancelled"].includes(job.status);
  return (
    <div className="card job-card">
      <div className="job-head">
        <div className="job-title">
          <span className="badge">{kindLabel(job.kind)}</span>
          <span className="job-source" title={job.source_text}>{job.source_text}</span>
        </div>
        <span className={`badge badge-${job.status}`}>{STATUS_LABEL[job.status] || job.status}</span>
      </div>
      {job.total > 0 && (
        <div className="progress"><i style={{ width: `${pct}%` }} /></div>
      )}
      <div className="job-meta">
        <span>共 {job.total} 个</span>
        <span className="t-ok">成功 {job.success}</span>
        <span className="t-muted">跳过 {job.skipped}</span>
        <span className={job.failed ? "t-danger" : "t-muted"}>需处理 {job.failed}</span>
        {job.error && <span className="t-danger job-error" title={job.error}>· {job.error}</span>}
      </div>
      {(active || retryable) && (
        <div className="job-actions">
          {active && (
            <button className="btn small" disabled={busy} onClick={() => runAction(() => api.cancelJob(job.id), "已请求取消")}>
              取消
            </button>
          )}
          {retryable && (
            <button className="btn small primary" disabled={busy} onClick={() => runAction(() => api.retryJob(job.id), "已重新加入队列")}>
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}
