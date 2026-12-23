import { useRef, useState } from "react";
import { api } from "../api";
import { kindLabel } from "../lib/format";
import { useAppStore } from "../store";
import type { ParsedLink } from "../types";

type LineResult = { text: string; parsed?: ParsedLink; error?: string };
type Progress = { done: number; total: number; phase: "parse" | "enqueue" };

const CONCURRENCY = 4;

async function runPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

export function QueuePage() {
  const jobs = useAppStore((s) => s.jobs);
  const setToast = useAppStore((s) => s.setToast);
  const refreshJobs = useAppStore((s) => s.refreshJobs);
  const refreshStats = useAppStore((s) => s.refreshStats);
  const [raw, setRaw] = useState("");
  const [results, setResults] = useState<LineResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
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
    const snapshot = rawRef.current;
    setBusy(true);
    setProgress({ done: 0, total: items.length, phase: "parse" });
    try {
      let done = 0;
      const out = await runPool(items, CONCURRENCY, async (text): Promise<LineResult> => {
        let result: LineResult;
        try {
          result = { text, parsed: await api.parseLink(text) };
        } catch (err) {
          result = { text, error: err instanceof Error ? err.message : String(err) };
        }
        done += 1;
        setProgress({ done, total: items.length, phase: "parse" });
        return result;
      });
      // If the textarea was edited while parsing, discard the stale results.
      if (rawRef.current === snapshot) setResults(out);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const enqueueAll = async () => {
    if (busy) return;
    const baseResults = results;
    const validEntries = baseResults
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.error);
    if (!validEntries.length) return;
    const snapshot = rawRef.current;
    setBusy(true);
    setProgress({ done: 0, total: validEntries.length, phase: "enqueue" });
    try {
      let done = 0;
      let ok = 0;
      let failed = 0;
      let lastError = "";
      const succeeded = new Set<number>();
      const failedByIndex = new Map<number, string>();
      await runPool(validEntries, CONCURRENCY, async ({ item, index }) => {
        try {
          await api.createJob(item.text);
          ok += 1;
          succeeded.add(index);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          failed += 1;
          lastError = message;
          failedByIndex.set(index, message);
        }
        done += 1;
        setProgress({ done, total: validEntries.length, phase: "enqueue" });
      });
      if (ok === 0) {
        setToast(`加入失败：${failed} 条（${lastError}）`);
        return;
      }
      setToast(`已加入 ${ok} 条${failed ? `，${failed} 条失败` : ""}`);
      if (rawRef.current === snapshot) {
        setResults([]);
        rawRef.current = "";
        setRaw("");
      } else {
        // User edited the textarea while jobs were being created: keep their
        // text and only drop the entries that were enqueued successfully.
        const remaining: LineResult[] = [];
        baseResults.forEach((item, index) => {
          if (succeeded.has(index)) return;
          const failure = failedByIndex.get(index);
          remaining.push(failure !== undefined ? { text: item.text, error: failure } : item);
        });
        setResults(remaining);
      }
      // Refresh failures must not hide the success toast or leave busy stuck.
      await Promise.allSettled([refreshJobs(), refreshStats()]);
    } finally {
      setBusy(false);
      setProgress(null);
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
          aria-label="每行一条链接或分享文案"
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
          {progress ? (
            <span className="tiny muted" role="status">
              {progress.phase === "parse" ? "解析中" : "提交中"} {progress.done}/{progress.total}…
            </span>
          ) : (
            <span className="tiny muted">
              共 {lines().length} 行，解析成功 {results.filter((item) => item.parsed).length} 条
            </span>
          )}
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
