import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type OverlayMode = "capture" | "picker";

interface ScreenshotReadyPayload {
  seq: number;
  mode?: OverlayMode;
  path: string;
  width: number;
  height: number;
  highlight_style?: string;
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
  const shiftHeldRef = useRef(false);
  const ctrlHeldRef = useRef(false);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const updateLoupeAt = useCallback(
    (clientX: number, clientY: number) => {
      const src = sourceCanvasRef.current;
      const loupe = loupeCanvasRef.current;
      if (!src || !loupe || !shot) return;

      const srcCtx = src.getContext("2d", { willReadFrequently: true });
      const lCtx = loupe.getContext("2d");
      if (!srcCtx || !lCtx) return;

      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const px = Math.max(
        0,
        Math.min(shot.width - 1, Math.round((clientX / vw) * (shot.width - 1)))
      );
      const py = Math.max(
        0,
        Math.min(shot.height - 1, Math.round((clientY / vh) * (shot.height - 1)))
      );

      const half = Math.floor(GRID_CELLS / 2);
      lCtx.imageSmoothingEnabled = false;
      lCtx.fillStyle = "#09090b";
      lCtx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);

      // Draw sampled pixels clipped to image bounds
      const sx0 = px - half;
      const sy0 = py - half;
      const dx0 = sx0 < 0 ? -sx0 * CELL_PX : 0;
      const dy0 = sy0 < 0 ? -sy0 * CELL_PX : 0;
      const clippedSx = Math.max(0, sx0);
      const clippedSy = Math.max(0, sy0);
      const clippedW = Math.min(shot.width - clippedSx, GRID_CELLS - Math.max(0, -sx0));
      const clippedH = Math.min(shot.height - clippedSy, GRID_CELLS - Math.max(0, -sy0));

      if (clippedW > 0 && clippedH > 0) {
        lCtx.drawImage(
          src,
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

      // Draw pixel grid lines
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

      const pixel = srcCtx.getImageData(px, py, 1, 1).data;
      const r = pixel[0];
      const g = pixel[1];
      const b = pixel[2];
      const hex = `#${r.toString(16).padStart(2, "0")}${g
        .toString(16)
        .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
      setColorPreview({ hex, r, g, b, x: px, y: py });
    },
    [shot]
  );

  // Decode frozen screenshot into an offscreen canvas only when picker mode is active
  useEffect(() => {
    const releaseSourceCanvas = () => {
      if (sourceCanvasRef.current) {
        sourceCanvasRef.current.width = 0;
        sourceCanvasRef.current.height = 0;
        sourceCanvasRef.current = null;
      }
    };
    if (!shot || mode !== "picker") {
      releaseSourceCanvas();
      if (!shot) setColorPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(convertFileSrc(shot.path));
        const blob = await resp.blob();
        const bmp = await createImageBitmap(blob);
        if (cancelled) {
          bmp.close();
          return;
        }
        releaseSourceCanvas();
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bmp, 0, 0);
          sourceCanvasRef.current = canvas;
          if (cursor) {
            updateLoupeAt(cursor.x, cursor.y);
          }
        }
        bmp.close();
      } catch {
        // Fallback: backend still handles pick_color_from_frozen directly from BGRA buffer
      }
    })();
    return () => {
      cancelled = true;
      releaseSourceCanvas();
    };
  }, [shot?.seq, shot?.path, mode]);

  useEffect(() => {
    if (mode === "picker" && cursor) {
      updateLoupeAt(cursor.x, cursor.y);
    }
  }, [mode, cursor, updateLoupeAt]);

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
      if (t === "default") {
        delete document.documentElement.dataset.theme;
      } else {
        document.documentElement.dataset.theme = t;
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

    const fetchFrozen = () => {
      syncTheme();
      invoke<ScreenshotReadyPayload | null>("get_frozen_screenshot")
        .then((initial) => {
          if (!initial) return;
          setShot((prev) => {
            if (prev?.seq === initial.seq) return prev;
            setDrag(null);
            savingRef.current = false;
            setMode(initial.mode === "picker" ? "picker" : "capture");
            return initial;
          });
        })
        .catch(() => {});
    };

    fetchFrozen();

    const unlisten = listen<ScreenshotReadyPayload>("screenshot-ready", (event) => {
      if (disposed) return;
      syncTheme();
      setShot((prev) => {
        if (prev?.seq === event.payload.seq) return prev;
        setDrag(null);
        savingRef.current = false;
        setMode(event.payload.mode === "picker" ? "picker" : "capture");
        return event.payload;
      });
    });

    const unlistenClear = listen("screenshot-clear", () => {
      if (disposed) return;
      setDrag(null);
      setShot(null);
      setColorPreview(null);
      if (sourceCanvasRef.current) {
        sourceCanvasRef.current.width = 0;
        sourceCanvasRef.current.height = 0;
        sourceCanvasRef.current = null;
      }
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
        setCursor({ x: e.clientX, y: e.clientY });
        if (mode !== "capture" || !drag) return;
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
      {shot && (
        <img
          src={convertFileSrc(shot.path)}
          alt=""
          className="screenshot-frozen-img"
          draggable={false}
        />
      )}

      {mode === "capture" && !hasSelection && <div className="screenshot-dim-full" />}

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

      {!drag && (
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
