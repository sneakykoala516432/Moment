import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type OverlayMode = "capture" | "picker";

interface LoupePatchPayload {
  r: number;
  g: number;
  b: number;
  hex: string;
  px: number;
  py: number;
  rgba: number[];
}

interface ScreenshotReadyPayload {
  seq: number;
  mode?: OverlayMode;
  path: string;
  width: number;
  height: number;
  highlight_style?: string;
  cursor_rx?: number;
  cursor_ry?: number;
  initial_loupe?: LoupePatchPayload | null;
}

interface PickedColorPreview {
  hex: string;
  r: number;
  g: number;
  b: number;
  x: number;
  y: number;
}

const GRID_CELLS = 15; // 15x15 pixels
const CELL_PX = 10; // 10x zoom => 150x150 loupe
const LOUPE_SIZE = GRID_CELLS * CELL_PX;

export function ScreenshotOverlay() {
  const [shot, setShot] = useState<ScreenshotReadyPayload | null>(null);
  const [mode, setMode] = useState<OverlayMode>("capture");
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [colorPreview, setColorPreview] = useState<PickedColorPreview | null>(null);
  const [drag, setDrag] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const savingRef = useRef(false);
  const lastMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const userMovedMouseRef = useRef(false);
  const shownSeqRef = useRef<number>(0);
  const shiftHeldRef = useRef(false);
  const ctrlHeldRef = useRef(false);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const patchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ipcSamplingRef = useRef<boolean>(false);
  const [imgReadySeq, setImgReadySeq] = useState<number>(0);

  const revealOverlayImmediate = useCallback((seq: number) => {
    if (shownSeqRef.current === seq) return;
    shownSeqRef.current = seq;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      invoke("show_screenshot_overlay_ready", { seq }).catch(() => {});
    };
    const timer = window.setTimeout(finish, 12);
    requestAnimationFrame(() => {
      window.clearTimeout(timer);
      finish();
    });
  }, []);

  const drawLoupeOverlayDecorations = useCallback((lCtx: CanvasRenderingContext2D) => {
    const half = Math.floor(GRID_CELLS / 2);
    // Pixel grid lines
    lCtx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    lCtx.lineWidth = 1;
    lCtx.beginPath();
    for (let i = 1; i < GRID_CELLS; i++) {
      const pos = i * CELL_PX + 0.5;
      lCtx.moveTo(pos, 0);
      lCtx.lineTo(pos, LOUPE_SIZE);
      lCtx.moveTo(0, pos);
      lCtx.lineTo(LOUPE_SIZE, pos);
    }
    lCtx.stroke();

    // Highlight center target pixel (ShareX-style double outline)
    const cPos = half * CELL_PX;
    lCtx.strokeStyle = "#000000";
    lCtx.lineWidth = 2;
    lCtx.strokeRect(cPos + 0.5, cPos + 0.5, CELL_PX - 1, CELL_PX - 1);
    lCtx.strokeStyle = "#ffffff";
    lCtx.lineWidth = 1;
    lCtx.strokeRect(cPos + 1.5, cPos + 1.5, CELL_PX - 3, CELL_PX - 3);
  }, []);

  const drawLoupeFromPatch = useCallback(
    (patch: LoupePatchPayload) => {
      const loupe = loupeCanvasRef.current;
      if (loupe && patch.rgba.length === GRID_CELLS * GRID_CELLS * 4) {
        const lCtx = loupe.getContext("2d");
        if (lCtx) {
          if (!patchCanvasRef.current) {
            const pc = document.createElement("canvas");
            pc.width = GRID_CELLS;
            pc.height = GRID_CELLS;
            patchCanvasRef.current = pc;
          }
          const pCtx = patchCanvasRef.current.getContext("2d");
          if (pCtx) {
            const imgData = new ImageData(
              new Uint8ClampedArray(patch.rgba),
              GRID_CELLS,
              GRID_CELLS
            );
            pCtx.putImageData(imgData, 0, 0);
            lCtx.imageSmoothingEnabled = false;
            lCtx.drawImage(patchCanvasRef.current, 0, 0, LOUPE_SIZE, LOUPE_SIZE);
            drawLoupeOverlayDecorations(lCtx);
          }
        }
      }
      setColorPreview((prev) =>
        prev && prev.x === patch.px && prev.y === patch.py && prev.hex === patch.hex
          ? prev
          : { hex: patch.hex, r: patch.r, g: patch.g, b: patch.b, x: patch.px, y: patch.py }
      );
    },
    [drawLoupeOverlayDecorations]
  );

  const updateLoupeAt = useCallback(
    (clientX: number, clientY: number) => {
      const img = bgImgRef.current;
      const loupe = loupeCanvasRef.current;
      if (!loupe || !shot) return;

      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);

      // Fast fallback before background full-screen <img> finishes decoding: sample 900-byte patch via IPC (<0.3ms).
      if (!img || !img.complete || img.naturalWidth === 0) {
        if (!ipcSamplingRef.current) {
          ipcSamplingRef.current = true;
          invoke<LoupePatchPayload | null>("sample_frozen_loupe", {
            rx: clientX / vw,
            ry: clientY / vh,
          })
            .then((patch) => {
              if (patch) drawLoupeFromPatch(patch);
            })
            .catch(() => {})
            .finally(() => {
              ipcSamplingRef.current = false;
            });
        }
        return;
      }

      const lCtx = loupe.getContext("2d");
      if (!lCtx) return;

      const imgW = img.naturalWidth;
      const imgH = img.naturalHeight;
      const px = Math.max(
        0,
        Math.min(imgW - 1, Math.round((clientX / vw) * (imgW - 1)))
      );
      const py = Math.max(
        0,
        Math.min(imgH - 1, Math.round((clientY / vh) * (imgH - 1)))
      );

      const half = Math.floor(GRID_CELLS / 2);
      lCtx.imageSmoothingEnabled = false;
      lCtx.fillStyle = "#09090b";
      lCtx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);

      const sx0 = px - half;
      const sy0 = py - half;
      const dx0 = sx0 < 0 ? -sx0 * CELL_PX : 0;
      const dy0 = sy0 < 0 ? -sy0 * CELL_PX : 0;
      const clippedSx = Math.max(0, sx0);
      const clippedSy = Math.max(0, sy0);
      const clippedW = Math.min(imgW - clippedSx, GRID_CELLS - Math.max(0, -sx0));
      const clippedH = Math.min(imgH - clippedSy, GRID_CELLS - Math.max(0, -sy0));

      if (clippedW > 0 && clippedH > 0) {
        lCtx.drawImage(
          img,
          clippedSx,
          clippedSy,
          clippedW,
          clippedH,
          dx0,
          dy0,
          clippedW * CELL_PX,
          clippedH * CELL_PX
        );
      }

      drawLoupeOverlayDecorations(lCtx);

      try {
        if (!sampleCanvasRef.current) {
          const c = document.createElement("canvas");
          c.width = 1;
          c.height = 1;
          sampleCanvasRef.current = c;
        }
        const sCtx = sampleCanvasRef.current.getContext("2d", { willReadFrequently: true });
        if (sCtx) {
          sCtx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
          const pixel = sCtx.getImageData(0, 0, 1, 1).data;
          const r = pixel[0];
          const g = pixel[1];
          const b = pixel[2];
          const hex = `#${r.toString(16).padStart(2, "0")}${g
            .toString(16)
            .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
          setColorPreview((prev) =>
            prev && prev.x === px && prev.y === py && prev.hex === hex
              ? prev
              : { hex, r, g, b, x: px, y: py }
          );
        }
      } catch {
        // Ignore if image isn't readable yet
      }
    },
    [shot, drawLoupeFromPatch, drawLoupeOverlayDecorations]
  );

  // Native Win32 backdrop freezes the desktop in <1ms, so reveal the lightweight transparent UI immediately!
  useEffect(() => {
    if (!shot) {
      setColorPreview(null);
      return;
    }
    if (
      !userMovedMouseRef.current &&
      shot.cursor_rx != null &&
      shot.cursor_ry != null &&
      window.innerWidth > 10 &&
      window.innerHeight > 10
    ) {
      const cx = Math.round(shot.cursor_rx * window.innerWidth);
      const cy = Math.round(shot.cursor_ry * window.innerHeight);
      lastMouseRef.current = { x: cx, y: cy };
      setCursor((prev) => (prev && prev.x === cx && prev.y === cy ? prev : { x: cx, y: cy }));
    }
    if (shot.mode === "picker" && shot.initial_loupe && !userMovedMouseRef.current) {
      drawLoupeFromPatch(shot.initial_loupe);
    }
    revealOverlayImmediate(shot.seq);
  }, [shot, drawLoupeFromPatch, revealOverlayImmediate]);

  useEffect(() => {
    if (!shot) return;
    if (mode === "picker" && cursor) {
      if (!userMovedMouseRef.current && shot.initial_loupe && imgReadySeq !== shot.seq) {
        drawLoupeFromPatch(shot.initial_loupe);
      } else {
        updateLoupeAt(cursor.x, cursor.y);
      }
    }
  }, [shot, mode, cursor, imgReadySeq, drawLoupeFromPatch, updateLoupeAt]);

  const applyDragUpdate = (clientX: number, clientY: number, shift: boolean, ctrl: boolean) => {
    const prevX = lastMouseRef.current.x;
    const prevY = lastMouseRef.current.y;
    lastMouseRef.current = { x: clientX, y: clientY };

    setDrag((prev) => {
      if (!prev) return null;
      if (ctrl) {
        let dx = clientX - prevX;
        let dy = clientY - prevY;
        const minX = Math.min(prev.startX, prev.curX);
        const maxX = Math.max(prev.startX, prev.curX);
        const minY = Math.min(prev.startY, prev.curY);
        const maxY = Math.max(prev.startY, prev.curY);
        dx = Math.max(-minX, Math.min(window.innerWidth - maxX, dx));
        dy = Math.max(-minY, Math.min(window.innerHeight - maxY, dy));
        return {
          startX: prev.startX + dx,
          startY: prev.startY + dy,
          curX: prev.curX + dx,
          curY: prev.curY + dy,
        };
      }

      let nextX = clientX;
      let nextY = clientY;
      if (shift) {
        const dx = nextX - prev.startX;
        const dy = nextY - prev.startY;
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        nextX = prev.startX + (dx < 0 ? -side : side);
        nextY = prev.startY + (dy < 0 ? -side : side);
      }
      return { ...prev, curX: nextX, curY: nextY };
    });
  };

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
    syncTheme();
    window.addEventListener("storage", syncTheme);
    let disposed = false;
    const unlistenTheme = listen<string>("theme-changed", (event) => {
      if (!disposed) applyTheme(event.payload || "default");
    });

    document.documentElement.classList.add("screenshot-mode");
    document.body.classList.add("screenshot-mode");

    const acceptPayload = (incoming: ScreenshotReadyPayload) => {
      setShot((prev) => {
        if (prev?.seq === incoming.seq) return prev;
        setDrag(null);
        savingRef.current = false;
        userMovedMouseRef.current = false;
        setMode(incoming.mode === "picker" ? "picker" : "capture");
        if (incoming.cursor_rx != null && incoming.cursor_ry != null) {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const cx = vw > 10 ? Math.round(incoming.cursor_rx * vw) : 0;
          const cy = vh > 10 ? Math.round(incoming.cursor_ry * vh) : 0;
          lastMouseRef.current = { x: cx, y: cy };
          setCursor({ x: cx, y: cy });
        }
        return incoming;
      });
    };

    const fetchFrozen = () => {
      syncTheme();
      invoke<ScreenshotReadyPayload | null>("get_frozen_screenshot")
        .then((initial) => {
          if (!initial) return;
          acceptPayload(initial);
        })
        .catch(() => {});
    };

    fetchFrozen();

    const unlisten = listen<ScreenshotReadyPayload>("screenshot-ready", (event) => {
      if (disposed) return;
      syncTheme();
      acceptPayload(event.payload);
    });

    const unlistenClear = listen("screenshot-clear", () => {
      if (disposed) return;
      shownSeqRef.current = 0;
      userMovedMouseRef.current = false;
      setDrag(null);
      setShot(null);
      setCursor(null);
      setColorPreview(null);
    });

    const onFocusOrVis = () => {
      if (!document.hidden) fetchFrozen();
    };
    window.addEventListener("focus", onFocusOrVis);
    document.addEventListener("visibilitychange", onFocusOrVis);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        shiftHeldRef.current = true;
        applyDragUpdate(lastMouseRef.current.x, lastMouseRef.current.y, true, ctrlHeldRef.current);
      } else if (e.key === "Control") {
        ctrlHeldRef.current = true;
      } else if (e.key.toLowerCase() === "c" && !e.ctrlKey && !e.metaKey) {
        setDrag(null);
        setMode((prev) => (prev === "picker" ? "capture" : "picker"));
      } else if (e.key === "Escape") {
        e.preventDefault();
        setDrag(null);
        setShot(null);
        invoke("cancel_screenshot_overlay").catch(() => {});
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        shiftHeldRef.current = false;
        applyDragUpdate(lastMouseRef.current.x, lastMouseRef.current.y, false, ctrlHeldRef.current);
      } else if (e.key === "Control") {
        ctrlHeldRef.current = false;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    return () => {
      disposed = true;
      document.documentElement.classList.remove("screenshot-mode");
      document.body.classList.remove("screenshot-mode");
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("focus", onFocusOrVis);
      document.removeEventListener("visibilitychange", onFocusOrVis);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      unlisten.then((u) => u());
      unlistenTheme.then((u) => u());
      unlistenClear.then((u) => u());
    };
  }, []);

  const left = drag ? Math.min(drag.startX, drag.curX) : 0;
  const top = drag ? Math.min(drag.startY, drag.curY) : 0;
  const width = drag ? Math.abs(drag.curX - drag.startX) : 0;
  const height = drag ? Math.abs(drag.curY - drag.startY) : 0;
  const hasSelection =
    mode === "capture" && drag !== null && (width >= 2 || height >= 2);
  const highlightStyle = shot?.highlight_style || "accent_rounded";

  const pxW = shot ? Math.round((width / window.innerWidth) * shot.width) : Math.round(width);
  const pxH = shot ? Math.round((height / window.innerHeight) * shot.height) : Math.round(height);

  const commitCrop = (l: number, t: number, w: number, h: number) => {
    if (savingRef.current) return;
    savingRef.current = true;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    invoke("save_screenshot_crop", {
      rx: l / vw,
      ry: t / vh,
      rw: w / vw,
      rh: h / vh,
    })
      .catch(() => {
        invoke("cancel_screenshot_overlay").catch(() => {});
      })
      .finally(() => {
        setDrag(null);
        setShot(null);
        savingRef.current = false;
      });
  };

  const commitColorPick = (clientX: number, clientY: number) => {
    if (savingRef.current) return;
    savingRef.current = true;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    invoke("pick_color_from_frozen", {
      rx: clientX / vw,
      ry: clientY / vh,
    })
      .catch(() => {
        invoke("cancel_screenshot_overlay").catch(() => {});
      })
      .finally(() => {
        setDrag(null);
        setShot(null);
        savingRef.current = false;
      });
  };

  // Position the ShareX-style loupe near the cursor, flipping at screen edges
  const loupeBoxW = LOUPE_SIZE + 12;
  const loupeBoxH = LOUPE_SIZE + 58;
  const loupeLeft = cursor
    ? cursor.x + 22 + loupeBoxW > window.innerWidth
      ? Math.max(8, cursor.x - loupeBoxW - 20)
      : cursor.x + 22
    : 0;
  const loupeTop = cursor
    ? cursor.y + 22 + loupeBoxH > window.innerHeight
      ? Math.max(8, cursor.y - loupeBoxH - 20)
      : cursor.y + 22
    : 0;

  return (
    <div
      className={`screenshot-overlay-root ${mode === "picker" ? "is-picker" : ""}`}
      onContextMenu={(e) => {
        e.preventDefault();
        setDrag(null);
        setShot(null);
        invoke("cancel_screenshot_overlay").catch(() => {});
      }}
      onMouseDown={(e) => {
        if (e.button !== 0 || savingRef.current) return;
        if (mode === "picker") {
          commitColorPick(e.clientX, e.clientY);
          return;
        }
        lastMouseRef.current = { x: e.clientX, y: e.clientY };
        shiftHeldRef.current = e.shiftKey;
        ctrlHeldRef.current = e.ctrlKey;
        setDrag({
          startX: e.clientX,
          startY: e.clientY,
          curX: e.clientX,
          curY: e.clientY,
        });
      }}
      onMouseMove={(e) => {
        userMovedMouseRef.current = true;
        setCursor({ x: e.clientX, y: e.clientY });
        if (mode === "picker") {
          lastMouseRef.current = { x: e.clientX, y: e.clientY };
          updateLoupeAt(e.clientX, e.clientY);
          return;
        }
        if (mode !== "capture" || !drag) {
          lastMouseRef.current = { x: e.clientX, y: e.clientY };
          return;
        }
        shiftHeldRef.current = e.shiftKey;
        ctrlHeldRef.current = e.ctrlKey;
        applyDragUpdate(e.clientX, e.clientY, e.shiftKey, e.ctrlKey);
      }}
      onMouseUp={() => {
        if (mode !== "capture" || !drag) return;
        const l = Math.min(drag.startX, drag.curX);
        const t = Math.min(drag.startY, drag.curY);
        const w = Math.abs(drag.curX - drag.startX);
        const h = Math.abs(drag.curY - drag.startY);
        if (w >= 6 && h >= 6) {
          commitCrop(l, t, w, h);
        } else {
          setDrag(null);
        }
      }}
    >
      {/* Native Win32 backdrop renders the frozen desktop in <1ms; in picker mode we load the
          frozen BMP invisibly in the background only for zero-IPC 144Hz loupe tracking. */}
      {shot && mode === "picker" && (
        <img
          key={shot.seq}
          ref={bgImgRef}
          crossOrigin="anonymous"
          decoding="async"
          loading="eager"
          src={convertFileSrc(shot.path, "frozen")}
          alt=""
          style={{
            position: "fixed",
            left: -9999,
            top: -9999,
            width: 1,
            height: 1,
            opacity: 0,
            pointerEvents: "none",
          }}
          draggable={false}
          onLoad={() => {
            setImgReadySeq(shot.seq);
            updateLoupeAt(lastMouseRef.current.x, lastMouseRef.current.y);
          }}
        />
      )}

      {shot && mode === "capture" && !hasSelection && <div className="screenshot-dim-full" />}

      {hasSelection && (
        <div
          className={`screenshot-selection style-${highlightStyle}`}
          style={{ left, top, width, height }}
        >
          {highlightStyle === "default" && (
            <>
              <span className="screenshot-corner tl" />
              <span className="screenshot-corner tr" />
              <span className="screenshot-corner bl" />
              <span className="screenshot-corner br" />
            </>
          )}
          {highlightStyle === "corners_only" && (
            <>
              <span className="screenshot-bracket tl" />
              <span className="screenshot-bracket tr" />
              <span className="screenshot-bracket bl" />
              <span className="screenshot-bracket br" />
            </>
          )}
          <div
            className="screenshot-size-badge"
            style={{
              top: top > 30 ? -28 : 8,
            }}
          >
            {pxW} × {pxH}
          </div>
        </div>
      )}

      {mode === "picker" && cursor && (
        <div
          className="color-loupe"
          style={{ left: loupeLeft, top: loupeTop }}
        >
          <canvas
            ref={loupeCanvasRef}
            width={LOUPE_SIZE}
            height={LOUPE_SIZE}
            className="color-loupe-canvas"
          />
          <div className="color-loupe-info">
            <span
              className="color-loupe-swatch"
              style={{ backgroundColor: colorPreview?.hex ?? "#000000" }}
            />
            <div className="color-loupe-text">
              <strong>{colorPreview?.hex ?? "#------"}</strong>
              <span>
                {colorPreview
                  ? `${colorPreview.r}, ${colorPreview.g}, ${colorPreview.b} • (${colorPreview.x}, ${colorPreview.y})`
                  : "Sampling..."}
              </span>
            </div>
          </div>
        </div>
      )}

      {shot && !drag && (
        <div className="screenshot-hint-pill">
          {mode === "picker" ? (
            <>
              Click to copy hex • <strong>C</strong> capture mode • <strong>Esc</strong> cancel
            </>
          ) : (
            <>
              Drag to capture • <strong>Shift</strong> square • <strong>Ctrl</strong> move •{" "}
              <strong>C</strong> color picker • <strong>Esc</strong> cancel
            </>
          )}
        </div>
      )}
    </div>
  );
}
