import type { AppSettings, Job, JobItem, ParsedLink, RuntimeConfig, Stats, Work } from "./types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

let configPromise: Promise<RuntimeConfig> | null = null;
let cachedConfig: RuntimeConfig | null = null;

export function getRuntimeConfig(): Promise<RuntimeConfig> {
  if (!configPromise) {
    configPromise = window.douk.getConfig().then(
      (cfg) => {
        cachedConfig = cfg;
        return cfg;
      },
      (err) => {
        configPromise = null;
        throw err;
      },
    );
  }
  return configPromise;
}

export function thumbUrl(awemeId: string): string {
  if (!cachedConfig) return "";
  return `http://127.0.0.1:${cachedConfig.port}/api/archive/thumb/${awemeId}?token=${encodeURIComponent(cachedConfig.token)}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getRuntimeConfig();
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
      ...init,
      headers: {
        ...(init.body != null ? { "Content-Type": "application/json" } : {}),
        "X-Desktop-Token": cfg.token,
        ...(init.headers || {}),
      },
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error("无法连接后台服务，请确认程序仍在运行");
    }
    throw err;
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const data = await res.json();
      if (data && data.detail) detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
    } catch (err) {
      // ignore parse error
    }
    throw new ApiError(detail, res.status);
  }
  return res.json() as Promise<T>;
}

/**
 * Best-effort settings flush for page unload / unmount. Uses keepalive so the
 * browser can finish the request after the page goes away. Resolves to true
 * only when the server accepted the request; never rejects.
 */
export function updateSettingsKeepalive(
  values: Record<string, unknown>,
  ownerUrl?: string | null,
): Promise<boolean> {
  if (!cachedConfig) return Promise.resolve(false);
  const { port, token } = cachedConfig;
  try {
    return fetch(`http://127.0.0.1:${port}/api/settings`, {
      method: "PUT",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "X-Desktop-Token": token,
      },
      body: JSON.stringify({ values, owner_url: ownerUrl ?? null }),
    }).then(
      (res) => res.ok,
      () => false,
    );
  } catch (err) {
    return Promise.resolve(false);
  }
}

export const api = {
  parseLink: (text: string, platform = "auto") =>
    request<ParsedLink>("/api/links/parse", { method: "POST", body: JSON.stringify({ text, platform }) }),
  createJob: (text: string, platform = "auto", options: Record<string, unknown> = {}) =>
    request<Job>("/api/jobs", { method: "POST", body: JSON.stringify({ text, platform, options }) }),
  listJobs: () => request<Job[]>("/api/jobs"),
  getJob: (id: string) => request<Job & { items: JobItem[] }>(`/api/jobs/${id}`),
  cancelJob: (id: string) => request<Job>(`/api/jobs/${id}/cancel`, { method: "POST" }),
  retryJob: (id: string) => request<Job>(`/api/jobs/${id}/retry`, { method: "POST" }),
  getSettings: () => request<AppSettings>("/api/settings"),
  updateSettings: (values: Record<string, unknown>, ownerUrl?: string | null) =>
    request<AppSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ values, owner_url: ownerUrl ?? null }),
    }),
  setCookie: (platform: "douyin" | "tiktok", cookie: string) =>
    request<AppSettings>(`/api/accounts/${platform}/cookie`, { method: "POST", body: JSON.stringify({ cookie }) }),
  clearCookie: (platform: "douyin" | "tiktok") =>
    request<AppSettings>(`/api/accounts/${platform}/cookie`, { method: "DELETE" }),
  listCollects: () => request<{ id: string; name: string }[]>("/api/favorites/collects"),
  favoriteAction: (kind: "likes" | "collection" | "music") =>
    request<Job>(`/api/favorites/${kind}`, { method: "POST" }),
  downloadCollect: (collectId: string, collectName: string) =>
    request<Job>("/api/favorites/collects", {
      method: "POST",
      body: JSON.stringify({ collect_id: collectId, collect_name: collectName }),
    }),
  todayStats: () => request<Stats>("/api/stats/today"),
  listWorks: (params: { author?: string; media_type?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value) qs.set(key, value);
    });
    const suffix = qs.toString();
    return request<Work[]>(`/api/archive/works${suffix ? `?${suffix}` : ""}`);
  },
  getWork: (id: string) => request<Work>(`/api/archive/works/${id}`),
};
