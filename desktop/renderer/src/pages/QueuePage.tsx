import { useRef, useState } from "react";
import { api } from "../api";
import { kindLabel } from "../lib/format";
import { useAppStore } from "../store";
import type { ParsedLink } from "../types";

type LineResult = { text: string; parsed?: ParsedLink; error?: string };

export function QueuePage() {
  const jobs = useAppStore((s) => s.jobs);
  const setToast = useAppStore((s) => s.setToast);
  const refreshJobs = useAppStore((s) => s.refreshJobs);
  const refreshStats = useAppStore((s) => s.refreshStats);
  const [raw, setRaw] = useState("");
  const [results, setResults] = useState<LineResult[]>([]);
  const [busy, setBusy] = useState(false);
  const rawRef = useRef("");

  const lines = () => raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  const onRawChange = (value: string) => {
    rawRef.current = value;
    setRaw(value);
    // Editing after parsing invalidates the parsed results; clear them so
    // "加入队列" can never submit results that no longer match the input.
    if (results.length > 0) setResults([]);
  };

  const parseAll = async () => {
    if (busy) return;
    const items = lines();
    if (!items.length) return;
    const snapshot = raw;
    setBusy(true);
    try {
      const out: LineResult[] = [];
      for (const text of items) {
        try {
          out.push({ text, parsed: await api.parseLink(text) });
        } catch (err) {
          out.push({ text, error: err instanceof Error ? err.message : String(err) });
        }
      }
      // If the textarea was edited while parsing, discard the stale results.
      if (rawRef.current === snapshot) setResults(out);
    } finally {
      setBusy(false);
    }
  };

  const enqueueAll = async () => {
    if (busy) return;
    const valid = results.filter((item) => !item.error);
    if (!valid.length) return;
    setBusy(true);
    try {
      let ok = 0;
      let failed = 0;
      for (const item of valid) {
        try {
          await api.createJob(item.text);
          ok += 1;
        } catch (err) {
          failed += 1;
          setToast(err instanceof Error ? err.message : String(err));
        }
      }
      if (ok > 0) {
        setToast(failed > 0 ? `已加入 ${ok} 条链接到队列，${failed} 条失败` : `已加入 ${ok} 条链接到队列`);
        setResults([]);
        rawRef.current = "";
        setRaw("");
        // Refresh failures must not hide the success toast or leave busy stuck.
        await Promise.allSettled([refreshJobs(), refreshStats()]);
      }
    } finally {
      setBusy(false);
    }
  };

  const queued = jobs.filter((job) => job.status === "queued");
  const validCount = results.filter((item) => !item.error).length;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">多链接队列</h2>
          <div className="page-sub">每行一条：作品链接、主页链接、合集链接或整段分享文案</div>
        </div>
      </div>
      <div className="card">
        <textarea
          className="textarea"
          placeholder="每行粘贴一条链接或分享文案…"
          value={raw}
          onChange={(event) => onRawChange(event.target.value)}
        />
        <div className="hero-row" style={{ marginTop: 10 }}>
          <button className="btn" onClick={parseAll} disabled={busy || !raw.trim()}>解析全部</button>
          <button
            className="btn primary"
            onClick={enqueueAll}
            disabled={busy || validCount === 0}
          >
            加入队列
          </button>
          <span className="tiny muted">
            共 {lines().length} 行，解析成功 {results.filter((item) => item.parsed).length} 条
          </span>
        </div>
        {results.length > 0 && (
          <div className="parsed-list" style={{ marginTop: 10 }}>
            {results.map((result, index) => (
              <div className="parsed-row" key={index}>
                <span className="text" title={result.text}>{result.text}</span>
                {result.parsed ? (
                  <>
                    <span className="badge">{kindLabel(result.parsed.kind)}</span>
                    <span className="badge">{result.parsed.platform}</span>
                  </>
                ) : (
                  <span className="t-danger tiny">{result.error}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="card">
        <div className="card-head"><span>排队中</span><span className="tiny muted">{queued.length} 个任务</span></div>
        {queued.length === 0 ? (
          <div className="empty">队列里没有等待中的任务。</div>
        ) : (
          queued.map((job) => (
            <div className="list-row" key={job.id}>
              <span className="badge">{kindLabel(job.kind)}</span>
              <span className="text mono" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {job.source_text}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
