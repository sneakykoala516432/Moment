import { useEffect, useRef, useState } from "react";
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

  useEffect(() => {
    const applyTheme = (t: string) => {
      if (t === "default") {
        delete document.documentElement.dataset.theme;
      } else {
        document.documentElement.dataset.theme = t;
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

  if (!toast) return null;

  return (
    <div className="overlay-toast-root">
      <div
        key={toast.seq}
        className={`toast-card overlay-toast-card ${
          exiting ? "overlay-exit" : "overlay-enter"
        }`}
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
            />
          </div>
        )}
      </div>
    </div>
  );
}
