export function formatBytes(n?: number | null): string {
  if (n == null || !Number.isFinite(n)) return "-";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

export function formatDate(input?: string | null): string {
  if (!input) return "";
  const normalized = input.replace("T", " ");
  return normalized.slice(0, 16);
}

const KIND_LABELS: Record<string, string> = {
  detail: "单作品",
  account: "博主主页",
  mix: "合集",
  collects: "收藏夹",
  collection: "收藏作品",
  collect_music: "收藏音乐",
};

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] || kind;
}
