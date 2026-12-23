import { useEffect, useMemo, useState } from "react";
import { api, thumbUrl } from "../api";
import { JobCard } from "../components/JobCard";
import { formatBytes, kindLabel } from "../lib/format";
import { useAppStore } from "../store";
import type { ParsedLink } from "../types";

type Options = {
  tab: "post" | "favorite";
  quality: "default" | "original" | "highest";
  music: "default" | "on" | "off";
  static_cover: "default" | "on" | "off";
  dynamic_cover: "default" | "on" | "off";
};

const DEFAULT_OPTIONS: Options = {
  tab: "post",
  quality: "default",
  music: "default",
  static_cover: "default",
  dynamic_cover: "default",
};

function buildOptions(parsed: ParsedLink | null, options: Options): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (parsed?.kind === "account") out.tab = options.tab;
  if (options.quality !== "default") out.quality = options.quality;
  if (options.music !== "default") out.music = options.music === "on";
  if (options.static_cover !== "default") out.static_cover = options.static_cover === "on";
  if (options.dynamic_cover !== "default") out.dynamic_cover = options.dynamic_cover === "on";
  return out;
}

export function HomePage() {
  const jobs = useAppStore((s) => s.jobs);
  const works = useAppStore((s) => s.works);
  const setToast = useAppStore((s) => s.setToast);
  const refreshJobs = useAppStore((s) => s.refreshJobs);
  const refreshStats = useAppStore((s) => s.refreshStats);
  const refreshWorks = useAppStore((s) => s.refreshWorks);
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<ParsedLink | null>(null);
  const [parseError, setParseError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail || "";
      setText(detail);
      setParsed(null);
      setParseError("");
    };
    window.addEventListener("douk:paste-link", handler);
    return () => window.removeEventListener("douk:paste-link", handler);
  }, []);

  const recentJobs = useMemo(() => jobs.slice(0, 4), [jobs]);
  const recentWorks = useMemo(() => works.slice(0, 8), [works]);

  const detect = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setParseError("");
    try {
      const result = await api.parseLink(text.trim());
      setParsed(result);
    } catch (err) {
      setParsed(null);
      setParseError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api.createJob(text.trim(), "auto", buildOptions(parsed, options));
      setToast("已加入任务队列");
      setText("");
      setParsed(null);
      setParseError("");
      await Promise.all([refreshJobs(), refreshStats(), refreshWorks()]);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <section className="hero">
        <h1 className="hero-title">粘贴抖音链接，马上开始。</h1>
        <div className="hero-row">
          <input
            className="link-input"
            placeholder="https://www.douyin.com/video/… 或 https://v.douyin.com/… 或分享文案"
            value={text}
            onChange={(event) => { setText(event.target.value); setParsed(null); setParseError(""); }}
            onKeyDown={(event) => { if (event.key === "Enter") void detect(); }}
          />
          <button className="btn" onClick={detect} disabled={busy || !text.trim()}>检测链接</button>
          <button className="btn primary" onClick={submit} disabled={busy || !text.trim()}>开始下载</button>
          <button className="btn ghost" onClick={() => setShowOptions((value) => !value)}>⚙ 本次选项</button>
        </div>
        <div className="chips">
          <span className="tiny muted">支持：</span>
          <span className="chip">单作品 / 图集</span>
          <span className="chip">博主主页</span>
          <span className="chip">合集</span>
          <span className="chip">TikTok 链接</span>
        </div>
        {parseError && (
          <div className="parsed-row"><span className="t-danger">解析失败：{parseError}</span></div>
        )}
        {parsed && (
          <div className="parsed-row">
            <span className="badge">{kindLabel(parsed.kind)}</span>
            <span className="badge">{parsed.platform}</span>
            <span className="text mono">
              {parsed.kind === "account" && `sec_uid: ${parsed.sec_uid || ""}`}
              {parsed.kind === "detail" && `作品 ID：${(parsed.ids || []).join("、")}`}
              {parsed.kind === "mix" && `合集：${parsed.mix_title || parsed.mix_ref || ""}`}
            </span>
          </div>
        )}
        {showOptions && (
          <div className="card options-panel">
            <div className="card-head">
              <span>本次选项（只影响这一个任务）</span>
              <button className="btn small" onClick={() => setOptions(DEFAULT_OPTIONS)}>恢复默认</button>
            </div>
            <div className="field-grid">
              {parsed?.kind === "account" && (
                <div className="field">
                  <label>主页范围</label>
                  <select value={options.tab} onChange={(e) => setOptions({ ...options, tab: e.target.value as Options["tab"] })}>
                    <option value="post">发布作品</option>
                    <option value="favorite">喜欢作品</option>
                  </select>
                </div>
              )}
              <div className="field">
                <label>视频画质</label>
                <select value={options.quality} onChange={(e) => setOptions({ ...options, quality: e.target.value as Options["quality"] })}>
                  <option value="default">跟随设置</option>
                  <option value="original">原画（尝试源版本）</option>
                  <option value="highest">最高播放档</option>
                </select>
              </div>
              <div className="field">
                <label>保存音乐</label>
                <select value={options.music} onChange={(e) => setOptions({ ...options, music: e.target.value as Options["music"] })}>
                  <option value="default">跟随设置</option>
                  <option value="on">保存</option>
                  <option value="off">不保存</option>
                </select>
              </div>
              <div className="field">
                <label>静态封面</label>
                <select value={options.static_cover} onChange={(e) => setOptions({ ...options, static_cover: e.target.value as Options["static_cover"] })}>
                  <option value="default">跟随设置</option>
                  <option value="on">保存</option>
                  <option value="off">不保存</option>
                </select>
              </div>
              <div className="field">
                <label>动态封面</label>
                <select value={options.dynamic_cover} onChange={(e) => setOptions({ ...options, dynamic_cover: e.target.value as Options["dynamic_cover"] })}>
                  <option value="default">跟随设置</option>
                  <option value="on">保存</option>
                  <option value="off">不保存</option>
                </select>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <span>任务</span>
          <span className="tiny muted">
            {jobs.filter((job) => ["queued", "parsing", "collecting", "running"].includes(job.status)).length} 个进行中
          </span>
        </div>
        <div className="job-list">
          {recentJobs.length === 0 && <div className="empty">提交链接后，任务会出现在这里。</div>}
          {recentJobs.map((job) => <JobCard key={job.id} job={job} />)}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <span>最近保存</span>
          <span className="tiny muted">{works.length} 个作品在档案中</span>
        </div>
        {recentWorks.length === 0 ? (
          <div className="empty">还没有已保存的作品。</div>
        ) : (
          <div className="works-grid">
            {recentWorks.map((work) => (
              <div className="work-card" key={work.aweme_id}>
                <div className="work-thumb">
                  <img
                    src={thumbUrl(work.aweme_id)}
                    alt=""
                    onError={(event) => { (event.currentTarget as HTMLImageElement).style.display = "none"; }}
                  />
                </div>
                <div className="work-body">
                  <div className="work-title" title={work.title}>{work.title || work.aweme_id}</div>
                  <div className="work-sub"><span>{work.author}</span><span>{formatBytes(work.file_size)}</span></div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
