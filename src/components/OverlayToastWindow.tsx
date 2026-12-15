import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, Circle, AlertCircle } from "lucide-react";

interface OverlayPayload {
  seq: number;
  title: string;
  detail: string | null;
  variant: string;
  preview_path?: string | null;
}

export function OverlayToastWindow() {
  const [toast, setToast] = useState<OverlayPayload | null>(null);
  const [exiting, setExiting] = useState(false);
  const latestSeqRef = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const applyTheme = (t: string) => {
      const root = document.documentElement;
      const wpVars = [
        "--bg", "--surface", "--surface-2", "--border", "--border-strong",
        "--text", "--text-secondary", "--muted", "--accent", "--accent-hover", "--accent-fg",
      ];
      if (t === "wallpaper") {
        delete root.dataset.theme;
        try {
          const raw = localStorage.getItem("moment_wallpaper_palette");
          if (raw) {
            const p = JSON.parse(raw);
            root.style.colorScheme = p.color_scheme === "light" ? "light" : "dark";
            root.style.setProperty("--bg", p.bg);
            root.style.setProperty("--surface", p.surface);
            root.style.setProperty("--surface-2", p.surface_2);
            root.style.setProperty("--border", p.border);
            root.style.setProperty("--border-strong", p.border_strong);
            root.style.setProperty("--text", p.text);
            root.style.setProperty("--text-secondary", p.text_secondary);
            root.style.setProperty("--muted", p.muted);
            root.style.setProperty("--accent", p.accent);
            root.style.setProperty("--accent-hover", p.accent_hover);
            root.style.setProperty("--accent-fg", p.accent_fg);
            return;
          }
        } catch {
          // ignore
        }
      }
      root.style.removeProperty("color-scheme");
      wpVars.forEach((v) => root.style.removeProperty(v));
      if (t === "default" || t === "wallpaper") {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = t;
      }
    };
    const syncTheme = () => {
      applyTheme(localStorage.getItem("moment_theme") || "default");
    };
    let disposed = false;
    syncTheme();
    window.addEventListener("storage", syncTheme);
    const unlistenTheme = listen<string>("theme-changed", (event) => {
      if (!disposed) applyTheme(event.payload || "default");
    });

    document.documentElement.classList.add("overlay-mode");
    document.body.classList.add("overlay-mode");

    invoke<OverlayPayload | null>("get_latest_overlay_toast")
      .then((initial) => {
        if (initial) {
          syncTheme();
          latestSeqRef.current = initial.seq;
          setExiting(false);
          setToast(initial);
        }
      })
      .catch(() => {});

    const unlistenShow = listen<OverlayPayload>("overlay-toast", (event) => {
      if (disposed) return;
      syncTheme();
      latestSeqRef.current = event.payload.seq;
      setExiting(false);
      setToast(event.payload);
    });

    let clearTimer: number | null = null;
    const unlistenHide = listen<number>("overlay-toast-hide", (event) => {
      if (disposed) return;
      if (latestSeqRef.current === event.payload) {
        setExiting(true);
        if (clearTimer) window.clearTimeout(clearTimer);
        clearTimer = window.setTimeout(() => {
          if (!disposed && latestSeqRef.current === event.payload) {
            setToast(null);
          }
        }, 280);
      }
    });

    return () => {
      disposed = true;
      if (clearTimer) window.clearTimeout(clearTimer);
      window.removeEventListener("storage", syncTheme);
      unlistenTheme.then((u) => u());
      document.documentElement.classList.remove("overlay-mode");
      document.body.classList.remove("overlay-mode");
      unlistenShow.then((u) => u());
      unlistenHide.then((u) => u());
    };
  }, []);

  const syncHeight = useCallback(() => {
    const el = cardRef.current;
    const seq = latestSeqRef.current;
    if (!el || seq === null) return;
    // Use untransformed layout height (offsetHeight/scrollHeight) rather than
    // getBoundingClientRect(), which returns a 0.88x shrunken height during overlay-enter.
    const naturalHeight = Math.max(el.offsetHeight, el.scrollHeight);
    if (naturalHeight > 0) {
      invoke("resize_overlay_window", {
        height: Math.ceil(naturalHeight + 12),
        seq,
      }).catch(() => {});
    }
  }, []);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!toast || !el || exiting) return;

    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [toast, exiting, syncHeight]);

  if (!toast) return null;

  return (
    <div className="overlay-toast-root">
      <div
        ref={cardRef}
        key={toast.seq}
        className={`toast-card overlay-toast-card ${
          toast.variant === "error" ? "toast-error" : ""
        } ${exiting ? "overlay-exit" : "overlay-enter"}`}
      >
        <div className="toast-row">
          <div className="toast-icon">
            {toast.variant === "success" && <Check size={20} strokeWidth={2.5} />}
            {toast.variant === "error" && <AlertCircle size={20} />}
            {toast.variant !== "success" && toast.variant !== "error" && (
              <Circle size={16} fill="currentColor" />
            )}
          </div>
          <div className="toast-content">
            <div className="toast-title">{toast.title}</div>
            {toast.detail && <div className="toast-desc">{toast.detail}</div>}
          </div>
        </div>
        {toast.preview_path && (
          <div className="overlay-toast-preview">
            <img
              src={convertFileSrc(toast.preview_path)}
              alt=""
              draggable={false}
              onLoad={syncHeight}
            />
          </div>
        )}
      </div>
    </div>
  );
}
