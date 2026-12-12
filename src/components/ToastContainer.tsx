import { memo } from "react";
import {
  AlertCircle,
  Check,
  Circle,
  Film,
  FolderOpen,
  Info,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { ToastItem } from "../types";

function renderToastIcon(toast: ToastItem) {
  const kind =
    toast.icon ??
    (toast.variant === "progress"
      ? "progress"
      : toast.variant === "success"
      ? "check"
      : toast.variant === "error"
      ? "alert"
      : "info");

  switch (kind) {
    case "progress":
      return <Loader2 size={16} className="spin" />;
    case "check":
      return <Check size={16} strokeWidth={2.5} />;
    case "alert":
      return <AlertCircle size={16} />;
    case "trash":
      return <Trash2 size={16} />;
    case "film":
      return <Film size={16} />;
    case "record":
      return <Circle size={13} fill="currentColor" />;
    case "folder":
      return <FolderOpen size={16} />;
    case "reset":
      return <RotateCcw size={16} />;
    case "info":
    default:
      return <Info size={16} />;
  }
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastContainer = memo(function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-container" aria-live="polite">
      {toasts.map((toast) => {
        const isProgress = toast.variant === "progress";
        const isError = toast.variant === "error";
        const hasPercent =
          isProgress &&
          typeof toast.progress === "number" &&
          !Number.isNaN(toast.progress);

        return (
          <div
            key={toast.id}
            className={`toast-card ${isError ? "toast-error" : ""} ${
              toast.exiting ? "toast-exit" : ""
            }`}
            role="status"
          >
            <div className="toast-row">
              <div className="toast-icon">{renderToastIcon(toast)}</div>

              <div className="toast-content">
                <div className="toast-title-line">
                  <span className="toast-title">{toast.title}</span>
                  {hasPercent && (
                    <span className="toast-pct">{toast.progress}%</span>
                  )}
                </div>
                {toast.description && (
                  <div className="toast-desc">{toast.description}</div>
                )}
              </div>

              {!toast.persistent && (
                <button
                  type="button"
                  className="toast-close"
                  onClick={() => onDismiss(toast.id)}
                  aria-label="Dismiss notification"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {isProgress && (
              <div className="toast-progress-track">
                <div
                  className={`toast-progress-fill ${
                    hasPercent ? "" : "indeterminate"
                  }`}
                  style={
                    hasPercent ? { width: `${toast.progress}%` } : undefined
                  }
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
