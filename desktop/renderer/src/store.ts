import { create } from "zustand";
import { api, getRuntimeConfig } from "./api";
import type { AppSettings, Job, RuntimeConfig, Stats, Work } from "./types";

export type PageKey = "home" | "queue" | "favorites" | "tasks" | "archive" | "settings";

type AppState = {
  booted: boolean;
  page: PageKey;
  cfg: RuntimeConfig | null;
  jobs: Job[];
  stats: Stats;
  works: Work[];
  settings: AppSettings | null;
  toast: string | null;
  setPage: (page: PageKey) => void;
  setToast: (text: string | null) => void;
  bootstrap: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  refreshStats: () => Promise<void>;
  refreshWorks: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  applyEvent: (event: any) => void;
};

function upsertJob(jobs: Job[], job: Job): Job[] {
  const index = jobs.findIndex((item) => item.id === job.id);
  if (index < 0) return [job, ...jobs];
  const next = jobs.slice();
  next[index] = { ...jobs[index], ...job };
  return next;
}

function connectEvents(cfg: RuntimeConfig, get: () => AppState) {
  const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}/ws?token=${encodeURIComponent(cfg.token)}`);
  ws.onmessage = (ev) => {
    try {
      get().applyEvent(JSON.parse(ev.data));
    } catch (err) {
      // ignore malformed event
    }
  };
  ws.onclose = () => {
    setTimeout(() => connectEvents(cfg, get), 1500);
  };
}

export const useAppStore = create<AppState>((set, get) => ({
  booted: false,
  page: "home",
  cfg: null,
  jobs: [],
  stats: { saved: 0, in_progress: 0, needs_attention: 0 },
  works: [],
  settings: null,
  toast: null,
  setPage: (page) => set({ page }),
  setToast: (toast) => set({ toast }),
  bootstrap: async () => {
    if (get().booted) return;
    set({ booted: true });
    const cfg = await getRuntimeConfig();
    set({ cfg });
    await Promise.all([
      get().refreshJobs(),
      get().refreshStats(),
      get().refreshWorks(),
      get().refreshSettings(),
    ]);
    connectEvents(cfg, get);
  },
  refreshJobs: async () => set({ jobs: await api.listJobs() }),
  refreshStats: async () => set({ stats: await api.todayStats() }),
  refreshWorks: async () => set({ works: await api.listWorks() }),
  refreshSettings: async () => set({ settings: await api.getSettings() }),
  applyEvent: (event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "job.updated" && event.job) {
      set((state) => ({ jobs: upsertJob(state.jobs, event.job as Job) }));
      if (["completed", "partial", "failed", "cancelled"].includes(event.job.status)) {
        void get().refreshStats();
        void get().refreshWorks();
      }
    } else if (event.type === "stats.updated" && event.stats) {
      set({ stats: event.stats as Stats });
    } else if (event.type === "archive.updated") {
      void get().refreshWorks();
    }
  },
}));
