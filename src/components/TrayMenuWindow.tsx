import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppWindow,
  Camera,
  Circle,
  Film,
  FolderOpen,
  Image,
  Pipette,
  Power,
  Radio,
  Settings,
} from "lucide-react";

interface TrayMenuPayload {
  seq: number;
  mode: "idle" | "buffering" | "recording" | string;
  clip_shortcut: string;
  record_shortcut: string;
  screenshot_shortcut: string;
  color_picker_shortcut: string;
  origin: "bottom-left" | "bottom-right" | "top-left" | "top-right" | string;
}

const DEFAULT_PAYLOAD: TrayMenuPayload = {
  seq: 0,
  mode: "idle",
  clip_shortcut: "F9",
  record_shortcut: "F10",
  screenshot_shortcut: "F11",
  color_picker_shortcut: "Alt+F12",
  origin: "bottom-right",
};

function applySyncedTheme(themeName: string) {
  const root = document.documentElement;
  const wpVars = [
    "--bg",
    "--surface",
    "--surface-2",
    "--border",
    "--border-strong",
    "--text",
    "--text-secondary",
    "--muted",
    "--accent",
    "--accent-hover",
    "--accent-fg",
  ];
  if (themeName === "wallpaper") {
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
      // fall through to default theme
    }
  }
  root.style.removeProperty("color-scheme");
  wpVars.forEach((v) => root.style.removeProperty(v));
  if (themeName === "default" || themeName === "wallpaper") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = themeName;
  }
}

function originToCss(origin: string): string {
  switch (origin) {
    case "bottom-left":
      return "bottom left";
    case "bottom-right":
      return "bottom right";
    case "top-right":
      return "top right";
    default:
      return "top left";
  }
}

export function TrayMenuWindow() {
  const [menuState, setMenuState] = useState<TrayMenuPayload>(DEFAULT_PAYLOAD);
  const [readyLoaded, setReadyLoaded] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const reportedSizeRef = useRef<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const syncPreferences = () => {
      applySyncedTheme(localStorage.getItem("moment_theme") || "default");
      const reduced = localStorage.getItem("moment_reduced_motion") === "1";
      if (reduced) {
        document.documentElement.dataset.reducedMotion = "1";
      } else {
        delete document.documentElement.dataset.reducedMotion;
      }
    };

    let disposed = false;
    syncPreferences();

    document.documentElement.classList.add("overlay-mode", "tray-menu-mode");
    document.body.classList.add("overlay-mode", "tray-menu-mode");

    window.addEventListener("storage", syncPreferences);

    const unlistenTheme = listen<string>("theme-changed", (event) => {
      if (!disposed) {
        applySyncedTheme(event.payload || "default");
      }
    });

    const unlistenOpen = listen<TrayMenuPayload>("tray-menu-open", (event) => {
      if (disposed) return;
      syncPreferences();
      setMenuState(event.payload);
      setReadyLoaded(true);
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });

    const unlistenHide = listen<number>("tray-menu-hide", () => {
      if (disposed) return;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });

    invoke<TrayMenuPayload>("get_tray_menu_state")
      .then((initial) => {
        if (disposed) return;
        syncPreferences();
        setMenuState(initial);
        setReadyLoaded(true);
      })
      .catch(() => {
        if (!disposed) setReadyLoaded(true);
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        invoke("hide_tray_menu").catch(() => {});
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const root = menuRef.current;
        if (!root) return;
        const buttons = Array.from(
          root.querySelectorAll<HTMLButtonElement>("button.context-item:not(:disabled)")
        );
        if (buttons.length === 0) return;
        e.preventDefault();
        const curIdx = buttons.findIndex((b) => b === document.activeElement);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : buttons.length - 1
            : (curIdx + delta + buttons.length) % buttons.length;
        buttons[nextIdx]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      disposed = true;
      window.removeEventListener("storage", syncPreferences);
      window.removeEventListener("keydown", onKeyDown);
      document.documentElement.classList.remove("overlay-mode", "tray-menu-mode");
      document.body.classList.remove("overlay-mode", "tray-menu-mode");
      unlistenTheme.then((u) => u());
      unlistenOpen.then((u) => u());
      unlistenHide.then((u) => u());
    };
  }, []);

  useLayoutEffect(() => {
    if (!readyLoaded) return;
    const el = menuRef.current;
    if (!el) return;

    const reportSize = () => {
      // Use offset/scroll dimensions instead of getBoundingClientRect() so the
      // CSS enter scale animation never under-reports the real layout height.
      const w = Math.ceil(Math.max(el.offsetWidth, el.scrollWidth));
      const h = Math.ceil(Math.max(el.offsetHeight, el.scrollHeight));
      if (w < 100 || h < 80) return;

      const prev = reportedSizeRef.current;
      if (!prev || prev.w !== w || prev.h !== h) {
        reportedSizeRef.current = { w, h };
        invoke("show_tray_menu_ready", { cardWidth: w, cardHeight: h }).catch(() => {});
      }
    };

    reportSize();
    const ro = new ResizeObserver(reportSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [readyLoaded, menuState.seq]);

  const runAction = (action: string) => {
    invoke("tray_menu_action", { action }).catch(() => {});
  };

  const isRecording = menuState.mode === "recording";
  const isBuffering = menuState.mode === "buffering";

  return (
    <div
      className="tray-menu-shell"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          invoke("hide_tray_menu").catch(() => {});
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        key={menuState.seq}
        ref={menuRef}
        className="context-menu tray-context-menu"
        style={{ transformOrigin: originToCss(menuState.origin) }}
        role="menu"
        aria-label="Moment tray menu"
      >
        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("save-clip")}
        >
          <Film size={14} />
          <span>Save Replay Clip</span>
          {menuState.clip_shortcut && (
            <kbd className="menu-kbd">{menuState.clip_shortcut}</kbd>
          )}
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("take-screenshot")}
        >
          <Camera size={14} />
          <span>Take Screenshot</span>
          {menuState.screenshot_shortcut && (
            <kbd className="menu-kbd">{menuState.screenshot_shortcut}</kbd>
          )}
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("color-picker")}
        >
          <Pipette size={14} />
          <span>Color Picker</span>
          {menuState.color_picker_shortcut && (
            <kbd className="menu-kbd">{menuState.color_picker_shortcut}</kbd>
          )}
        </button>

        <button
          type="button"
          role="menuitem"
          className={`context-item ${isRecording ? "tray-item-recording" : ""}`}
          onClick={() => runAction("toggle-record")}
        >
          {isRecording ? (
            <span className="tray-status-dot is-recording" aria-hidden="true" />
          ) : (
            <Circle size={14} />
          )}
          <span>{isRecording ? "Stop Recording" : "Start Recording"}</span>
          {menuState.record_shortcut && (
            <kbd className="menu-kbd">{menuState.record_shortcut}</kbd>
          )}
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("toggle-buffer")}
        >
          {isBuffering ? (
            <span className="tray-status-dot is-buffering" aria-hidden="true" />
          ) : (
            <Radio size={14} />
          )}
          <span>{isBuffering ? "Stop Clipping" : "Start Clipping"}</span>
        </button>

        <div className="context-divider" role="separator" />

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("open-clips")}
        >
          <FolderOpen size={14} />
          <span>Clip Library</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("open-screenshots")}
        >
          <Image size={14} />
          <span>Screenshots</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("open-settings")}
        >
          <Settings size={14} />
          <span>Settings</span>
        </button>

        <div className="context-divider" role="separator" />

        <button
          type="button"
          role="menuitem"
          className="context-item"
          onClick={() => runAction("show")}
        >
          <AppWindow size={14} />
          <span>Show Moment</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-item context-danger"
          onClick={() => runAction("quit")}
        >
          <Power size={14} />
          <span>Quit</span>
        </button>
      </div>
    </div>
  );
}
