import { useEffect, useMemo, useRef, useState } from "react";
import { api, thumbUrl } from "../api";
import { formatBytes, formatDate } from "../lib/format";
import { useAppStore } from "../store";
import type { Work } from "../types";

export function ArchivePage() {
  const works = useAppStore((s) => s.works);
  const refreshWorks = useAppStore((s) => s.refreshWorks);
  const setToast = useAppStore((s) => s.setToast);
  const [query, setQuery] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [author, setAuthor] = useState("");
  const [selected, setSelected] = useState<Work | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedThumbs, setFailedThumbs] = useState<Set<string>>(() => new Set());
  const detailSeqRef = useRef(0);

  const authors = useMemo(() => Array.from(new Set(works.map((w) => w.author).filter(Boolean))), [works]);
  const mediaTypes = useMemo(() => Array.from(new Set(works.map((w) => w.media_type).filter(Boolean))), [works]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return works.filter((work) => {
      if (mediaType && work.media_type !== mediaType) return false;
      if (author && work.author !== author) return false;
      if (q && !`${work.title} ${work.author} ${work.aweme_id}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [works, query, mediaType, author]);

  useEffect(() => {
    if (mediaType && !mediaTypes.includes(mediaType)) setMediaType("");
  }, [mediaTypes, mediaType]);

  useEffect(() => {
    if (author && !authors.includes(author)) setAuthor("");
  }, [authors, author]);

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  const refresh = async () => {
    setBusy(true);
    try {
      await refreshWorks();
      // Give thumbnails that failed earlier (e.g. file was still moving) another chance.
      setFailedThumbs(new Set());
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (awemeId: string) => {
    const seq = ++detailSeqRef.current;
    try {
      const detail = await api.getWork(awemeId);
      if (seq !== detailSeqRef.current) return;
      setSelected(detail);
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  const reveal = async (path?: string | null) => {
    if (!path || !window.douk?.showItemInFolder) return;
    try {
      const result = await window.douk.showItemInFolder(path);
      if (result === false) setToast("文件不存在或不在允许打开的目录内");
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2 className="page-title">作品档案</h2>
          <div className="page-sub">已保存作品 {works.length} 个 · 图片与视频的本地索引</div>
        </div>
        <button type="button" className="btn" onClick={refresh} disabled={busy}>刷新</button>
      </div>
      <div className="card hero-row" style={{ flexWrap: "wrap" }}>
        <input
          className="link-input"
          style={{ minWidth: 220, height: 34 }}
          aria-label="搜索作品"
          placeholder="搜索标题 / 作者 / 作品 ID"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          className="btn"
          aria-label="类型筛选"
          value={mediaType}
          onChange={(event) => setMediaType(event.target.value)}
        >
          <option value="">全部类型</option>
          {mediaTypes.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select
          className="btn"
          aria-label="作者筛选"
          value={author}
          onChange={(event) => setAuthor(event.target.value)}
        >
          <option value="">全部作者</option>
          {authors.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <span className="tiny muted">显示 {filtered.length} 个</span>
      </div>
      {filtered.length === 0 ? (
        <div className="card">
          <div className="empty">没有匹配的作品。先用「链接任务」下载一些作品，或确认 Volume 里已有 DetailData.db。</div>
        </div>
      ) : (
        <div className="works-grid">
          {filtered.map((work) => {
            const thumb = thumbUrl(work.aweme_id);
            return (
              <div
                className="work-card"
                key={work.aweme_id}
                role="button"
                tabIndex={0}
                onClick={() => openDetail(work.aweme_id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  void openDetail(work.aweme_id);
                }}
              >
                <div className="work-thumb">
                  {thumb && !failedThumbs.has(work.aweme_id) && (
                    <img
                      src={thumb}
                      alt=""
                      loading="lazy"
                      onError={() => setFailedThumbs((prev) => {
                        const next = new Set(prev);
                        next.add(work.aweme_id);
                        return next;
                      })}
                    />
                  )}
                </div>
                <div className="work-body">
                  <div className="work-title" title={work.title}>{work.title || work.aweme_id}</div>
                  <div className="work-sub">
                    <span className="badge">{work.media_type || "作品"}</span>
                    <span>{work.author}</span>
                  </div>
                  <div className="work-sub">
                    <span>{formatBytes(work.file_size)}</span>
                    <span>{work.file_format}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {selected && (
        <div className="drawer-backdrop" onClick={() => setSelected(null)}>
          <div
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label="作品详情"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="drawer-head">
              <span>作品详情</span>
              <button type="button" className="btn small" onClick={() => setSelected(null)} autoFocus>关闭</button>
            </div>
            <div className="kv">
              <span className="k">标题</span><span className="v">{selected.title || "-"}</span>
              <span className="k">作者</span><span className="v">{selected.author || "-"}</span>
              <span className="k">类型</span><span className="v">{selected.media_type || "-"}</span>
              <span className="k">作品 ID</span><span className="v mono">{selected.aweme_id}</span>
              <span className="k">发布时间</span><span className="v">{selected.create_time || "-"}</span>
              <span className="k">保存时间</span><span className="v">{formatDate(selected.save_time) || "-"}</span>
              <span className="k">格式 / 大小</span><span className="v">{selected.file_format} · {formatBytes(selected.file_size)}</span>
              <span className="k">文件路径</span><span className="v mono">{selected.file_path}</span>
            </div>
            <div className="hero-row">
              <button type="button" className="btn" onClick={() => reveal(selected.file_path)}>在文件夹中显示</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
