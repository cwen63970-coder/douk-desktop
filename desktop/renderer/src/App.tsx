import { useEffect } from "react";
import { Sidebar } from "./components/Sidebar";
import { RightRail } from "./components/RightRail";
import { HomePage } from "./pages/HomePage";
import { QueuePage } from "./pages/QueuePage";
import { FavoritesPage } from "./pages/FavoritesPage";
import { TaskCenterPage } from "./pages/TaskCenterPage";
import { ArchivePage } from "./pages/ArchivePage";
import { SettingsPage } from "./pages/SettingsPage";
import { applyTheme, getTheme } from "./lib/uiPrefs";
import { useAppStore, type PageKey } from "./store";

const RAIL_PAGES: PageKey[] = ["home", "queue", "tasks"];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function App() {
  const page = useAppStore((s) => s.page);
  const toast = useAppStore((s) => s.toast);
  const setToast = useAppStore((s) => s.setToast);
  const bootstrap = useAppStore((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme(getTheme());
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onKey = async (event: KeyboardEvent) => {
      if (!(event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v")) return;
      if (event.repeat || isEditableTarget(event.target)) return;
      event.preventDefault();
      try {
        const text = await window.douk?.readClipboard?.();
        if (!text || !text.trim()) return;
        const state = useAppStore.getState();
        state.setPendingLink(text);
        state.setPage("home");
      } catch (err) {
        useAppStore.getState().setToast(err instanceof Error ? err.message : String(err));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const showRail = RAIL_PAGES.includes(page);
  return (
    <div className={`app ${showRail ? "" : "no-rail"}`}>
      <Sidebar />
      <main className="main">
        {page === "home" && <HomePage />}
        {page === "queue" && <QueuePage />}
        {page === "favorites" && <FavoritesPage />}
        {page === "tasks" && <TaskCenterPage />}
        {page === "archive" && <ArchivePage />}
        {page === "settings" && <SettingsPage />}
      </main>
      {showRail && <RightRail />}
      {toast && (
        <div className="toast" onClick={() => setToast(null)}>{toast}</div>
      )}
    </div>
  );
}
