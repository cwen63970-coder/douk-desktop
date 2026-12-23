import { create } from "zustand";
import { api, getRuntimeConfig } from "./api";
import { getProfiles, notifyJob, saveProfile, type ProfileMap } from "./lib/uiPrefs";
import type { AccountProfile, AppSettings, Job, RuntimeConfig, Stats, Work } from "./types";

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
  pendingLink: string | null;
  profiles: ProfileMap;
  setPage: (page: PageKey) => void;
  setToast: (text: string | null) => void;
  setPendingLink: (text: string | null) => void;
  setProfile: (platform: "douyin" | "tiktok", profile: AccountProfile | null) => void;
  bootstrap: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  refreshStats: () => Promise<void>;
  refreshWorks: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  applyEvent: (event: any) => void;
};

const BOOTSTRAP_RETRY_MS = 2000;
const TOAST_DURATION_MS = 4000;
const WS_RETRY_INITIAL_MS = 1500;
const WS_RETRY_MAX_MS = 10000;
const BOOTSTRAP_ERROR_PREFIX = "无法连接后台服务";

let bootstrapping = false;
let bootstrapRetryTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let ws: WebSocket | null = null;
let wsGeneration = 0;
let wsRetryDelay = WS_RETRY_INITIAL_MS;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function upsertJob(jobs: Job[], job: Job): Job[] {
  const index = jobs.findIndex((item) => item.id === job.id);
  if (index < 0) return [job, ...jobs];
  const next = jobs.slice();
  next[index] = { ...jobs[index], ...job };
  return next;
}

function scheduleReconnect(cfg: RuntimeConfig, get: () => AppState, generation: number) {
  if (generation !== wsGeneration || wsReconnectTimer) return;
  const delay = wsRetryDelay;
  wsRetryDelay = Math.min(wsRetryDelay * 2, WS_RETRY_MAX_MS);
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connectEvents(cfg, get);
  }, delay);
}

function connectEvents(cfg: RuntimeConfig, get: () => AppState) {
  wsGeneration += 1;
  const generation = wsGeneration;
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (ws) {
    const previous = ws;
    ws = null;
    previous.onopen = null;
    previous.onmessage = null;
    previous.onclose = null;
    previous.onerror = null;
    try {
      previous.close();
    } catch (err) {
      // ignore close errors on stale socket
    }
  }
  if (typeof WebSocket === "undefined") return;
  let socket: WebSocket;
  try {
    socket = new WebSocket(`ws://127.0.0.1:${cfg.port}/ws?token=${encodeURIComponent(cfg.token)}`);
  } catch (err) {
    scheduleReconnect(cfg, get, generation);
    return;
  }
  ws = socket;
  socket.onopen = () => {
    if (generation !== wsGeneration) return;
    wsRetryDelay = WS_RETRY_INITIAL_MS;
    // Re-sync state to catch events missed while disconnected.
    void get().refreshJobs().catch(() => {});
    void get().refreshStats().catch(() => {});
    void get().refreshWorks().catch(() => {});
  };
  socket.onmessage = (ev) => {
    if (generation !== wsGeneration) return;
    try {
      get().applyEvent(JSON.parse(ev.data));
    } catch (err) {
      // ignore malformed event
    }
  };
  socket.onerror = () => {
    // onclose follows; reconnect handled there
  };
  socket.onclose = () => {
    if (generation !== wsGeneration) return;
    ws = null;
    scheduleReconnect(cfg, get, generation);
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
  pendingLink: null,
  profiles: getProfiles(),
  setPage: (page) => set({ page }),
  setToast: (toast) => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toast });
    if (toast !== null) {
      toastTimer = setTimeout(() => {
        toastTimer = null;
        set({ toast: null });
      }, TOAST_DURATION_MS);
    }
  },
  setPendingLink: (pendingLink) => set({ pendingLink }),
  setProfile: (platform, profile) => {
    saveProfile(platform, profile);
    set({ profiles: getProfiles() });
  },
  bootstrap: async () => {
    if (get().booted || bootstrapping) return;
    bootstrapping = true;
    if (bootstrapRetryTimer) {
      clearTimeout(bootstrapRetryTimer);
      bootstrapRetryTimer = null;
    }
    try {
      const cfg = await getRuntimeConfig();
      set({ cfg });
      // Connect as soon as config is available; refreshes run in parallel.
      connectEvents(cfg, get);
      const results = await Promise.allSettled([
        get().refreshJobs(),
        get().refreshStats(),
        get().refreshWorks(),
        get().refreshSettings(),
      ]);
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed) throw failed.reason;
      bootstrapping = false;
      const currentToast = get().toast;
      if (currentToast && currentToast.startsWith(BOOTSTRAP_ERROR_PREFIX)) {
        if (toastTimer) {
          clearTimeout(toastTimer);
          toastTimer = null;
        }
        set({ booted: true, toast: null });
      } else {
        set({ booted: true });
      }
    } catch (err) {
      bootstrapping = false;
      const message = err instanceof Error ? err.message : String(err);
      set({ booted: false, toast: `${BOOTSTRAP_ERROR_PREFIX}：${message}` });
      if (bootstrapRetryTimer) clearTimeout(bootstrapRetryTimer);
      bootstrapRetryTimer = setTimeout(() => {
        bootstrapRetryTimer = null;
        void get().bootstrap();
      }, BOOTSTRAP_RETRY_MS);
    }
  },
  refreshJobs: async () => set({ jobs: await api.listJobs() }),
  refreshStats: async () => set({ stats: await api.todayStats() }),
  refreshWorks: async () => set({ works: await api.listWorks() }),
  refreshSettings: async () => set({ settings: await api.getSettings() }),
  applyEvent: (event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "job.updated" && event.job) {
      const job = event.job as Job;
      const terminal = ["completed", "partial", "failed", "cancelled"].includes(job.status);
      const previous = get().jobs.find((item) => item.id === job.id);
      set((state) => ({ jobs: upsertJob(state.jobs, job) }));
      if (terminal) {
        if (!previous || !["completed", "partial", "failed", "cancelled"].includes(previous.status)) {
          notifyJob(job);
        }
        void get().refreshStats().catch(() => {});
        void get().refreshWorks().catch(() => {});
      }
    } else if (event.type === "stats.updated" && event.stats) {
      set({ stats: event.stats as Stats });
    } else if (event.type === "archive.updated") {
      void get().refreshWorks().catch(() => {});
    }
  },
}));
