import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ArrowLeft,
  AudioLines,
  Check,
  RotateCcw,
  Repeat,
  SkipBack,
  SkipForward,
  Sparkles,
  ChevronDown,
  Undo2,
  Redo2,
  Save,
  Ratio,
} from "lucide-react";

type AspectMode =
  | "original"
  | "9:16_crop"
  | "9:16_blur"
  | "9:16_stretch"
  | "1:1_crop"
  | "1:1_blur"
  | "4:3_stretch"
  | "16:9_stretch"
  | "21:9_crop";

const ASPECT_MODES: { id: AspectMode; short: string; label: string; desc: string }[] = [
  { id: "original", short: "Original", label: "Original", desc: "Keep source framing" },
  { id: "9:16_crop", short: "9:16 Crop", label: "9:16 Vertical (Crop)", desc: "Center crop for Shorts / TikTok" },
  { id: "9:16_blur", short: "9:16 Blur BG", label: "9:16 Vertical (Blurred BG)", desc: "Full clip over blurred 9:16 background" },
  { id: "9:16_stretch", short: "9:16 Stretch", label: "9:16 Vertical (Stretch)", desc: "Stretch to fill 9:16 vertical" },
  { id: "1:1_crop", short: "1:1 Crop", label: "1:1 Square (Crop)", desc: "Center square crop" },
  { id: "1:1_blur", short: "1:1 Blur BG", label: "1:1 Square (Blurred BG)", desc: "Full clip over blurred square" },
  { id: "4:3_stretch", short: "4:3 Stretch", label: "4:3 Stretched", desc: "Classic stretched 4:3 look" },
  { id: "16:9_stretch", short: "16:9 Stretch", label: "16:9 Stretch", desc: "Stretch to widescreen 16:9" },
  { id: "21:9_crop", short: "21:9 Crop", label: "21:9 Cinema (Crop)", desc: "Ultrawide cinematic crop" },
];
import type { ClipAudioTrack, ClipItem } from "../types";

interface VideoPlayerProps {
  clip: ClipItem;
  onClose: () => void;
  onTrimmed?: (newPath: string, replaced: boolean) => void;
}

interface TrackMix {
  volume: number;
  muted: boolean;
  solo: boolean;
}

function formatTime(secs: number, showTenths = false): string {
  if (!Number.isFinite(secs) || secs < 0) return showTenths ? "00:00.0" : "00:00";
  const m = Math.floor(secs / 60);
  const rem = secs % 60;
  if (showTenths) {
    const s = Math.floor(rem);
    const tenths = Math.floor((rem - s) * 10);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
  }
  const s = Math.floor(rem);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function WaveformCanvas({ peaks }: { peaks: number[] }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const draw = () => {
      const rect = wrap.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const accent =
        getComputedStyle(document.documentElement)
          .getPropertyValue("--accent")
          .trim() || "#fafafa";
      ctx.fillStyle = accent;

      const padX = 2;
      const barW = 2;
      const step = 3.5; // 2px bar + 1.5px gap -> always thin & dense at any window width
      const usableW = Math.max(4, width - padX * 2);
      const count = Math.max(1, Math.floor(usableW / step));
      const totalSpan = (count - 1) * step + barW;
      const startX = padX + (usableW - totalSpan) / 2;
      const maxBarH = Math.max(4, height - 4);
      const midY = height / 2;
      const n = peaks.length;

      for (let i = 0; i < count; i++) {
        let p = 0.08;
        if (n > 0) {
          const from = Math.floor((i * n) / count);
          const to = Math.max(from + 1, Math.floor(((i + 1) * n) / count));
          let peakMax = 0;
          for (let j = from; j < to && j < n; j++) {
            if (peaks[j] > peakMax) peakMax = peaks[j];
          }
          p = peakMax;
        }
        const barH = Math.max(2, Math.round(p * maxBarH));
        const x = startX + i * step;
        const y = midY - barH / 2;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, 1);
        ctx.fill();
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    const mo = new MutationObserver(draw);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [peaks]);

  return (
    <div ref={wrapRef} className="waveform-canvas-wrap">
      <canvas ref={canvasRef} className="waveform-canvas" />
    </div>
  );
}

export function VideoPlayer({ clip, onClose, onTrimmed }: VideoPlayerProps) {
  const editorRootRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgVideoRef = useRef<HTMLVideoElement>(null);
  const audioRefs = useRef<(HTMLAudioElement | null)[]>([]);
  const aspectMenuRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const scrubberFillRef = useRef<HTMLDivElement>(null);
  const lastShownSecRef = useRef<number>(-1);

  const [playing, setPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [displayTime, setDisplayTime] = useState(0);
  const [duration, setDuration] = useState(clip.duration_seconds ?? 0);
  const [rate, setRate] = useState(1);
  const [tracks, setTracks] = useState<ClipAudioTrack[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(true);
  const [mix, setMix] = useState<Record<number, TrackMix>>({});
  const [dragMode, setDragMode] = useState<"scrub" | "start" | "end" | "window" | null>(
    null
  );
  const windowDragRef = useRef<{ startClientX: number; initStart: number; initEnd: number } | null>(
    null
  );
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(clip.duration_seconds ?? 0);
  const [savingSnip, setSavingSnip] = useState(false);
  const [snipError, setSnipError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [motionBlur, setMotionBlur] = useState<"off" | "light" | "strong">("off");
  const [aspectMode, setAspectMode] = useState<AspectMode>("original");
  const [aspectMenuOpen, setAspectMenuOpen] = useState(false);
  const [audioCollapsed, setAudioCollapsed] = useState(false);
  const [hoverTime, setHoverTime] = useState<{ pct: number; time: number } | null>(null);

  // Undo / Redo history for video edits (trim, motion blur, aspect framing, audio mix)
  type VideoEditSnapshot = {
    trimStart: number;
    trimEnd: number;
    motionBlur: "off" | "light" | "strong";
    aspectMode: AspectMode;
    mix: Record<number, TrackMix>;
  };
  const [editHistory, setEditHistory] = useState<VideoEditSnapshot[]>([]);
  const [editHistoryIdx, setEditHistoryIdx] = useState(-1);
  const applyingHistoryRef = useRef(false);

  const cloneMix = (m: Record<number, TrackMix>): Record<number, TrackMix> => {
    const out: Record<number, TrackMix> = {};
    for (const [k, v] of Object.entries(m)) out[Number(k)] = { ...v };
    return out;
  };

  useEffect(() => {
    if (loadingTracks || dragMode || duration <= 0) return;
    if (applyingHistoryRef.current) {
      applyingHistoryRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      const snap: VideoEditSnapshot = {
        trimStart,
        trimEnd,
        motionBlur,
        aspectMode,
        mix: cloneMix(mix),
      };
      setEditHistory((prev) => {
        const cur = prev[editHistoryIdx];
        if (cur && JSON.stringify(cur) === JSON.stringify(snap)) return prev;
        let sliced = prev.slice(0, editHistoryIdx + 1);
        sliced.push(snap);
        if (sliced.length > 50) {
          sliced = sliced.slice(sliced.length - 50);
        }
        setEditHistoryIdx(sliced.length - 1);
        return sliced;
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loadingTracks, dragMode, duration, trimStart, trimEnd, motionBlur, aspectMode, mix, editHistoryIdx]);

  useEffect(() => {
    if (!aspectMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (aspectMenuRef.current && !aspectMenuRef.current.contains(e.target as Node)) {
        setAspectMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [aspectMenuOpen]);

  const canUndo = editHistoryIdx > 0;
  const canRedo = editHistoryIdx >= 0 && editHistoryIdx < editHistory.length - 1;

  const handleUndo = () => {
    if (!canUndo) return;
    const prevSnap = editHistory[editHistoryIdx - 1];
    if (!prevSnap) return;
    applyingHistoryRef.current = true;
    setEditHistoryIdx(editHistoryIdx - 1);
    setTrimStart(prevSnap.trimStart);
    setTrimEnd(prevSnap.trimEnd);
    setMotionBlur(prevSnap.motionBlur);
    setAspectMode(prevSnap.aspectMode);
    setMix(cloneMix(prevSnap.mix));
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const nextSnap = editHistory[editHistoryIdx + 1];
    if (!nextSnap) return;
    applyingHistoryRef.current = true;
    setEditHistoryIdx(editHistoryIdx + 1);
    setTrimStart(nextSnap.trimStart);
    setTrimEnd(nextSnap.trimEnd);
    setMotionBlur(nextSnap.motionBlur);
    setAspectMode(nextSnap.aspectMode);
    setMix(cloneMix(nextSnap.mix));
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingTracks(true);
    setTracks([]);
    setMix({});
    setTrimStart(0);
    setTrimEnd(clip.duration_seconds ?? 0);
    setMotionBlur("off");
    setAspectMode("original");
    setEditHistory([]);
    setEditHistoryIdx(-1);
    setSnipError(null);

    invoke<ClipAudioTrack[]>("prepare_clip_audio_tracks", { path: clip.path })
      .then((res) => {
        if (cancelled) return;
        setTracks(res);
        const initialMix: Record<number, TrackMix> = {};
        res.forEach((t) => {
          initialMix[t.index] = { volume: 1, muted: false, solo: false };
        });
        setMix(initialMix);
      })
      .catch(() => {
        if (!cancelled) setTracks([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingTracks(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clip.path, reloadVersion]);

  const anySolo = Object.values(mix).some((m) => m.solo);
  const useSeparatedAudio = tracks.length > 1;

  // Release decoded media buffers & file handles promptly on unmount or track list shrink
  useEffect(() => {
    audioRefs.current.length = tracks.length;
  }, [tracks.length]);

  useEffect(() => {
    return () => {
      const v = videoRef.current;
      if (v) {
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
      const bg = bgVideoRef.current;
      if (bg) {
        bg.pause();
        bg.removeAttribute("src");
        bg.load();
      }
      audioRefs.current.forEach((el) => {
        if (!el) return;
        el.pause();
        el.removeAttribute("src");
        el.load();
      });
      audioRefs.current = [];
    };
  }, []);

  const applyGain = (el: HTMLMediaElement | null, gainVal: number) => {
    if (!el) return;
    // HTMLMediaElement.volume is clamped to [0, 1]; >1.0 gain is applied on export via FFmpeg.
    // (Using Web Audio createMediaElementSource on asset:// URLs causes Chromium CORS muting.)
    el.volume = Math.max(0, Math.min(1, gainVal));
  };

  // Sync video/audio elements' volume, mute, and playbackRate
  useEffect(() => {
    const v = videoRef.current;
    if (!useSeparatedAudio && v) {
      if (tracks.length === 1) {
        const t = tracks[0];
        const state = mix[t.index] ?? { volume: 1, muted: false, solo: false };
        const audible = !state.muted && (!anySolo || state.solo);
        applyGain(v, audible ? state.volume : 0);
        v.muted = !audible;
      } else {
        applyGain(v, 1);
        v.muted = false;
      }
      return;
    }
    if (v) {
      v.muted = true;
    }
    tracks.forEach((t, i) => {
      const el = audioRefs.current[i];
      if (!el) return;
      const state = mix[t.index] ?? { volume: 1, muted: false, solo: false };
      const audible = !state.muted && (!anySolo || state.solo);
      applyGain(el, audible ? state.volume : 0);
      el.muted = !audible;
      el.playbackRate = rate;
    });
  }, [tracks, mix, anySolo, rate, useSeparatedAudio]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = rate;
    const bg = bgVideoRef.current;
    if (bg) bg.playbackRate = rate;
  }, [rate]);

  const isBlurBgMode = aspectMode === "9:16_blur" || aspectMode === "1:1_blur";
  const syncBgVideo = (time: number, shouldPlay?: boolean) => {
    const bg = bgVideoRef.current;
    if (!bg) return;
    if (Math.abs(bg.currentTime - time) > 0.12) {
      bg.currentTime = time;
    }
    if (shouldPlay === true && bg.paused) {
      bg.play().catch(() => {});
    } else if (shouldPlay === false && !bg.paused) {
      bg.pause();
    }
  };

  useEffect(() => {
    if (!isBlurBgMode) return;
    const v = videoRef.current;
    if (v) syncBgVideo(v.currentTime, !v.paused);
  }, [isBlurBgMode]);

  // Update playhead & scrubber directly via DOM refs (0 React re-renders per frame!)
  const updateVisualPlayhead = (t: number, dur: number) => {
    const pct = dur > 0 ? Math.min(100, Math.max(0, (t / dur) * 100)) : 0;
    if (playheadRef.current) {
      playheadRef.current.style.left = `${pct}%`;
    }
    if (scrubberFillRef.current) {
      scrubberFillRef.current.style.width = `${pct}%`;
    }
    const wholeSec = Math.floor(t);
    if (wholeSec !== lastShownSecRef.current) {
      lastShownSecRef.current = wholeSec;
      setDisplayTime(t);
    }
  };

  // Smooth 60+ FPS playhead updates via requestAnimationFrame
  useEffect(() => {
    if (!playing || dragMode) return;
    let rafId = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && !v.paused) {
        const t = v.currentTime;
        if (duration > 0 && trimEnd < duration - 0.05 && t >= trimEnd) {
          if (loopEnabled) {
            v.currentTime = trimStart;
            updateVisualPlayhead(trimStart, duration);
            if (useSeparatedAudio) {
              audioRefs.current.forEach((el) => {
                if (!el) return;
                el.currentTime = trimStart;
                el.play().catch(() => {});
              });
            }
          } else {
            v.pause();
            v.currentTime = trimStart;
            updateVisualPlayhead(trimStart, duration);
            syncAllAudioTo(trimStart, false);
            setPlaying(false);
            return;
          }
        } else {
          updateVisualPlayhead(t, duration);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, dragMode, duration, trimStart, trimEnd, loopEnabled]);

  const syncAllAudioTo = (time: number, shouldPlay?: boolean) => {
    audioRefs.current.forEach((el) => {
      if (!el) return;
      if (Math.abs(el.currentTime - time) > 0.08) {
        el.currentTime = time;
      }
      if (shouldPlay === true && el.paused) {
        el.play().catch(() => {});
      } else if (shouldPlay === false && !el.paused) {
        el.pause();
      }
    });
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (duration > 0 && (v.currentTime < trimStart || v.currentTime >= trimEnd - 0.05)) {
        v.currentTime = trimStart;
        updateVisualPlayhead(trimStart, duration);
      }
      v.play().catch(() => {});
      syncAllAudioTo(v.currentTime, true);
      setPlaying(true);
    } else {
      v.pause();
      syncAllAudioTo(v.currentTime, false);
      setPlaying(false);
    }
  };

  const seekToTime = (target: number) => {
    const v = videoRef.current;
    if (!v || !duration) return;
    const clamped = Math.max(0, Math.min(duration, target));
    v.currentTime = clamped;
    updateVisualPlayhead(clamped, duration);
    syncAllAudioTo(clamped);
  };

  const handleTimelinePointer = (
    clientX: number,
    mode: "scrub" | "start" | "end" | "window"
  ) => {
    const rect = timelineRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || duration <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const time = ratio * duration;
    const minGap = Math.min(0.5, duration * 0.1);

    if (mode === "scrub") {
      seekToTime(time);
    } else if (mode === "start") {
      const clampedStart = Math.max(0, Math.min(trimEnd - minGap, time));
      setTrimStart(clampedStart);
      seekToTime(clampedStart);
    } else if (mode === "end") {
      const clampedEnd = Math.min(duration, Math.max(trimStart + minGap, time));
      setTrimEnd(clampedEnd);
      seekToTime(clampedEnd);
    } else if (mode === "window" && windowDragRef.current) {
      const { startClientX, initStart, initEnd } = windowDragRef.current;
      const span = initEnd - initStart;
      const deltaSecs = ((clientX - startClientX) / rect.width) * duration;
      const nextStart = Math.max(0, Math.min(duration - span, initStart + deltaSecs));
      setTrimStart(nextStart);
      setTrimEnd(nextStart + span);
      seekToTime(nextStart);
    }
  };

  useEffect(() => {
    if (!dragMode) return;
    const onMove = (e: MouseEvent) => handleTimelinePointer(e.clientX, dragMode);
    const onUp = () => {
      setDragMode(null);
      windowDragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  });

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === editorRootRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      editorRootRef.current?.requestFullscreen().catch(() => {});
    }
  };

  const markInAtPlayhead = () => {
    const t = videoRef.current?.currentTime ?? 0;
    const minGap = Math.min(0.5, duration * 0.1);
    setTrimStart(Math.max(0, Math.min(trimEnd - minGap, t)));
  };

  const markOutAtPlayhead = () => {
    const t = videoRef.current?.currentTime ?? duration;
    const minGap = Math.min(0.5, duration * 0.1);
    setTrimEnd(Math.min(duration, Math.max(trimStart + minGap, t)));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const step = e.shiftKey ? 1 / 60 : 0.5;
        seekToTime((videoRef.current?.currentTime ?? 0) - step);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 1 / 60 : 0.5;
        seekToTime((videoRef.current?.currentTime ?? 0) + step);
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        markInAtPlayhead();
      } else if (e.key === "o" || e.key === "O") {
        e.preventDefault();
        markOutAtPlayhead();
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        setLoopEnabled((v) => !v);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === "Escape" && !document.fullscreenElement) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const handleSaveSnip = async (replace: boolean) => {
    setSavingSnip(true);
    setSnipError(null);
    if (replace) {
      const v = videoRef.current;
      if (v && !v.paused) {
        v.pause();
        setPlaying(false);
        syncAllAudioTo(v.currentTime, false);
      }
    }
    try {
      const audioMix = tracks.map((t) => {
        const state = mix[t.index] ?? { volume: 1, muted: false, solo: false };
        const audible = !state.muted && (!anySolo || state.solo);
        return {
          index: t.index,
          volume: audible ? state.volume : 0,
        };
      });

      const newPath = await invoke<string>("trim_clip", {
        path: clip.path,
        startSeconds: trimStart,
        endSeconds: trimEnd,
        replace,
        audioMix,
        motionBlur: motionBlur === "off" ? null : motionBlur,
        aspectMode: aspectMode === "original" ? null : aspectMode,
      });
      onTrimmed?.(newPath, replace);
      if (replace) {
        setTrimStart(0);
        setReloadVersion((v) => v + 1);
      }
    } catch (err) {
      setSnipError(String(err));
    } finally {
      setSavingSnip(false);
    }
  };

  const trimStartPct = duration > 0 ? (trimStart / duration) * 100 : 0;
  const trimEndPct = duration > 0 ? (trimEnd / duration) * 100 : 100;
  const hasTrim = duration > 0 && (trimStart > 0.05 || trimEnd < duration - 0.05);
  const hasAudioEdits = tracks.some((t) => {
    const state = mix[t.index];
    if (!state) return false;
    const audible = !state.muted && (!anySolo || state.solo);
    return !audible || Math.abs(state.volume - 1) > 0.01;
  });
  const hasEdits =
    hasTrim || hasAudioEdits || motionBlur !== "off" || aspectMode !== "original";

  // Start playback smoothly once audio tracks finish preparing (prevents opening stutter)
  useEffect(() => {
    if (loadingTracks) return;
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    updateVisualPlayhead(0, v.duration || duration);
    v.play()
      .then(() => {
        setPlaying(true);
        syncAllAudioTo(0, true);
      })
      .catch(() => {});
  }, [loadingTracks, clip.path, reloadVersion]);

  return (
    <section
      ref={editorRootRef}
      className="player-panel editor-compact"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="editor-topbar">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          <ArrowLeft size={13} /> Back to Clips
        </button>
        <div className="editor-title-meta">
          <h3 title={clip.name}>{clip.name}</h3>
          <span>
            {tracks.length > 0
              ? `${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}`
              : loadingTracks
              ? "Loading tracks..."
              : "Video"}
          </span>
        </div>
        <div className="snip-controls">
          {hasTrim && (
            <span className="snip-range">
              {formatTime(trimStart, true)} → {formatTime(trimEnd, true)} (
              {(trimEnd - trimStart).toFixed(1)}s)
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!canUndo || savingSnip}
            onClick={handleUndo}
            title="Undo (Ctrl+Z)"
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!canRedo || savingSnip}
            onClick={handleRedo}
            title="Redo (Ctrl+Y)"
          >
            <Redo2 size={13} />
          </button>
          {hasEdits && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={savingSnip}
              onClick={() => {
                setTrimStart(0);
                setTrimEnd(duration);
                setMotionBlur("off");
                setAspectMode("original");
                const resetMix: Record<number, TrackMix> = {};
                tracks.forEach((t) => {
                  resetMix[t.index] = { volume: 1, muted: false, solo: false };
                });
                setMix(resetMix);
              }}
              title="Reset trim, blur & audio edits"
            >
              <RotateCcw size={13} /> Reset
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={savingSnip || !hasEdits}
            onClick={() => handleSaveSnip(true)}
            title="Overwrite the original video"
          >
            <Check size={13} /> {savingSnip ? "Saving..." : "Replace Original Video"}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={savingSnip || !hasEdits}
            onClick={() => handleSaveSnip(false)}
            title="Save as a new file in /Clips"
          >
            <Save size={13} /> {savingSnip ? "Saving..." : "Save as New Video"}
          </button>
        </div>
      </div>

      {/* Video Canvas */}
      <div
        className="player-stage"
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
      >
        <div
          className={`player-aspect-frame mode-${aspectMode.replace(":", "_")}`}
        >
          {isBlurBgMode && (
            <video
              ref={bgVideoRef}
              key={`bg-${clip.path}-${reloadVersion}`}
              src={`${convertFileSrc(clip.path)}?v=${reloadVersion}`}
              preload="auto"
              muted
              className="clip-video-blur-bg"
              draggable={false}
              aria-hidden="true"
            />
          )}
          <video
            ref={videoRef}
            key={`${clip.path}-${reloadVersion}`}
            src={`${convertFileSrc(clip.path)}?v=${reloadVersion}`}
            preload="auto"
            muted={useSeparatedAudio}
            className="clip-video"
            draggable={false}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) {
                setDuration(d);
                setTrimEnd(d);
              }
            }}
            onPlay={() => {
              setPlaying(true);
              if (videoRef.current) {
                syncBgVideo(videoRef.current.currentTime, true);
                if (useSeparatedAudio) {
                  syncAllAudioTo(videoRef.current.currentTime, true);
                }
              }
            }}
            onPause={() => {
              setPlaying(false);
              if (videoRef.current) {
                syncBgVideo(videoRef.current.currentTime, false);
                if (useSeparatedAudio) {
                  syncAllAudioTo(videoRef.current.currentTime, false);
                }
              }
            }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              if (isBlurBgMode) syncBgVideo(t);
              if (!useSeparatedAudio) return;
              // Only correct separated audio drift if >350ms to avoid micro-stutters
              audioRefs.current.forEach((el) => {
                if (el && Math.abs(el.currentTime - t) > 0.35) {
                  el.currentTime = t;
                }
              });
            }}
            onEnded={() => {
              const v = videoRef.current;
              const start = trimStart > 0.05 ? trimStart : 0;
              if (loopEnabled && v) {
                v.currentTime = start;
                updateVisualPlayhead(start, duration);
                syncBgVideo(start, true);
                if (useSeparatedAudio) {
                  audioRefs.current.forEach((el) => {
                    if (!el) return;
                    el.currentTime = start;
                    el.play().catch(() => {});
                  });
                }
                v.play().catch(() => {});
              } else {
                setPlaying(false);
                syncBgVideo(start, false);
                if (useSeparatedAudio) syncAllAudioTo(start, false);
              }
            }}
            onError={() => {
              if (reloadVersion < 2) {
                setTimeout(() => setReloadVersion((v) => v + 1), 350);
              }
            }}
          />
        </div>
        {useSeparatedAudio &&
          tracks.map((t, i) => (
            <audio
              key={`${clip.path}-${t.index}-${reloadVersion}`}
              ref={(el) => {
                audioRefs.current[i] = el;
              }}
              src={`${convertFileSrc(t.audio_path)}?v=${reloadVersion}`}
              preload="auto"
            />
          ))}
      </div>

      {/* Transport Bar */}
      <div className="player-transport">
        <div className="transport-left">
          <button
            type="button"
            className="transport-btn"
            onClick={() => seekToTime((videoRef.current?.currentTime ?? 0) - 0.5)}
            title="Step back 0.5s (Left Arrow / Shift+Left for 1 frame)"
          >
            <SkipBack size={13} />
          </button>
          <button
            type="button"
            className="transport-btn"
            onClick={togglePlay}
            title={playing ? "Pause (Space)" : "Play (Space)"}
          >
            {playing ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
          </button>
          <button
            type="button"
            className="transport-btn"
            onClick={() => seekToTime((videoRef.current?.currentTime ?? 0) + 0.5)}
            title="Step forward 0.5s (Right Arrow / Shift+Right for 1 frame)"
          >
            <SkipForward size={13} />
          </button>
          <span className="transport-time">
            {formatTime(displayTime)} <span>/ {formatTime(duration)}</span>
          </span>
          <div className="qol-mark-group">
            <button
              type="button"
              className="speed-pill"
              onClick={markInAtPlayhead}
              title="Set start handle to playhead (I)"
            >
              In
            </button>
            <button
              type="button"
              className="speed-pill"
              onClick={markOutAtPlayhead}
              title="Set end handle to playhead (O)"
            >
              Out
            </button>
            <button
              type="button"
              className={`transport-btn ${loopEnabled ? "is-active-btn" : ""}`}
              onClick={() => setLoopEnabled((v) => !v)}
              title="Loop playback (L)"
            >
              <Repeat size={13} />
            </button>
          </div>
        </div>

        <div className="transport-right">
          <div className="aspect-picker-wrap" ref={aspectMenuRef}>
            <button
              type="button"
              className={`blur-pill ${aspectMode !== "original" ? "active" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                setAspectMenuOpen((v) => !v);
              }}
              title="Change clipping aspect ratio / framing (9:16 vertical, 1:1 square, 4:3 stretched, etc.)"
            >
              <Ratio size={12} />
              <span>
                {ASPECT_MODES.find((m) => m.id === aspectMode)?.short ?? "Original"}
              </span>
              <ChevronDown size={11} />
            </button>
            {aspectMenuOpen && (
              <div
                className="aspect-picker-menu"
                onClick={(e) => e.stopPropagation()}
              >
                {ASPECT_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`aspect-picker-option ${aspectMode === m.id ? "is-selected" : ""}`}
                    onClick={() => {
                      setAspectMode(m.id);
                      setAspectMenuOpen(false);
                    }}
                  >
                    <div className="aspect-opt-top">
                      <strong>{m.label}</strong>
                      {aspectMode === m.id && <Check size={12} />}
                    </div>
                    <span>{m.desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className={`blur-pill ${motionBlur !== "off" ? "active" : ""}`}
            onClick={() =>
              setMotionBlur((m) =>
                m === "off" ? "light" : m === "light" ? "strong" : "off"
              )
            }
            title="Bake motion blur into exported clip (click to cycle)"
          >
            <Sparkles size={12} />
            <span>
              Blur: {motionBlur === "off" ? "Off" : motionBlur === "light" ? "Light" : "Strong"}
            </span>
          </button>
          {[0.5, 1, 1.5, 2].map((r) => (
            <button
              key={r}
              type="button"
              className={`speed-pill ${rate === r ? "active" : ""}`}
              onClick={() => setRate(r)}
            >
              {r}x
            </button>
          ))}
          <button
            type="button"
            className="transport-btn"
            title={isFullscreen ? "Exit Fullscreen (F)" : "Fullscreen (F)"}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      {snipError && <div className="error-inline">{snipError}</div>}

      {/* Medal-style Timeline + Separated Audio Track Lanes */}
      <div className="timeline-shell">
        <div className={`timeline-split ${audioCollapsed ? "is-audio-collapsed" : ""}`}>
          {/* Left: Track Headers & Mix Controls */}
          <div className="timeline-sidebars">
            <div className="lane-sidebar lane-sidebar-scrubber">
              <div className="lane-scrubber-row">
                <span className="lane-label">Timeline &amp; Snip</span>
                {tracks.length > 0 && (
                  <button
                    type="button"
                    className="lane-collapse-btn"
                    onClick={() => setAudioCollapsed((v) => !v)}
                    title={audioCollapsed ? "Show audio tracks" : "Hide audio tracks"}
                    aria-expanded={!audioCollapsed}
                  >
                    <span>Audio ({tracks.length})</span>
                    <ChevronDown
                      size={12}
                      className={`custom-select-chevron ${!audioCollapsed ? "is-open" : ""}`}
                    />
                  </button>
                )}
              </div>
            </div>
            {tracks.map((track) => {
              const state = mix[track.index] ?? {
                volume: 1,
                muted: false,
                solo: false,
              };
              const volPct = Math.round((state.muted ? 0 : state.volume) * 100);
              return (
                <div key={track.index} className="lane-sidebar lane-sidebar-audio">
                  <div className="lane-title-row">
                    <AudioLines size={12} />
                    <span className="lane-label" title={track.title}>
                      {track.title}
                    </span>
                    <span className="lane-vol-pct">{volPct}%</span>
                  </div>
                  <div className="lane-controls">
                    <button
                      type="button"
                      className={`lane-chip ${state.muted ? "is-muted" : ""}`}
                      title="Mute track"
                      onClick={() =>
                        setMix((prev) => ({
                          ...prev,
                          [track.index]: { ...state, muted: !state.muted },
                        }))
                      }
                    >
                      {state.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                    </button>
                    <button
                      type="button"
                      className={`lane-chip ${state.solo ? "is-solo" : ""}`}
                      title="Solo track"
                      onClick={() =>
                        setMix((prev) => ({
                          ...prev,
                          [track.index]: { ...state, solo: !state.solo },
                        }))
                      }
                    >
                      S
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.02}
                      value={state.volume}
                      className="lane-volume"
                      title="Volume (double-click to reset to 100%)"
                      onDoubleClick={() =>
                        setMix((prev) => ({
                          ...prev,
                          [track.index]: { ...state, volume: 1, muted: false },
                        }))
                      }
                      onChange={(e) => {
                        const vol = Number(e.target.value);
                        setMix((prev) => ({
                          ...prev,
                          [track.index]: { ...state, volume: vol, muted: vol === 0 },
                        }));
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right: Unified Track Area with Full-Height Trim Handles & Playhead */}
          <div
            className="timeline-tracks-area"
            ref={timelineRef}
            onMouseMove={(e) => {
              const rect = timelineRef.current?.getBoundingClientRect();
              if (!rect || rect.width <= 0 || duration <= 0) return;
              const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
              setHoverTime({ pct, time: (pct / 100) * duration });
            }}
            onMouseLeave={() => setHoverTime(null)}
            onMouseDown={(e) => {
              setDragMode("scrub");
              handleTimelinePointer(e.clientX, "scrub");
            }}
          >
            {/* Scrubber Row + Time Ruler */}
            <div className="lane-track scrubber-track">
              <div
                ref={scrubberFillRef}
                className="scrubber-fill"
                style={{ width: "0%" }}
              />
              {duration > 0 && (
                <div className="ruler-ticks" aria-hidden="true">
                  {(() => {
                    const step =
                      duration <= 15 ? 2 : duration <= 45 ? 5 : duration <= 120 ? 15 : 30;
                    const marks: number[] = [];
                    for (let t = step; t < duration - step * 0.35; t += step) {
                      marks.push(t);
                    }
                    return marks.map((t) => (
                      <span
                        key={t}
                        className="ruler-tick"
                        style={{ left: `${(t / duration) * 100}%` }}
                      >
                        {formatTime(t)}
                      </span>
                    ));
                  })()}
                </div>
              )}
              {hoverTime && (
                <div
                  className="timeline-hover-tip"
                  style={{ left: `${hoverTime.pct}%` }}
                >
                  {formatTime(hoverTime.time, true)}
                </div>
              )}
            </div>

            {/* Separated Audio Waveform Rows */}
            {tracks.map((track) => {
              const state = mix[track.index] ?? {
                volume: 1,
                muted: false,
                solo: false,
              };
              const audible = !state.muted && (!anySolo || state.solo);

              return (
                <div
                  key={track.index}
                  className={`lane-track waveform-track ${
                    audible ? "" : "track-dimmed"
                  }`}
                >
                  <WaveformCanvas peaks={track.peaks} />
                </div>
              );
            })}

            {/* Dimmed regions outside snip range across ALL tracks */}
            <div
              className="trim-dim"
              style={{ left: 0, width: `${trimStartPct}%` }}
            />
            <div
              className="trim-dim"
              style={{ left: `${trimEndPct}%`, right: 0 }}
            />

            {/* Full-height Snip Window & Draggable Side Bars inside the track */}
            <div
              className="trim-window"
              style={{
                left: `${trimStartPct}%`,
                width: `${Math.max(0, trimEndPct - trimStartPct)}%`,
              }}
            >
              <div
                className="trim-window-mover"
                title="Drag to slide trimmed range"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  windowDragRef.current = {
                    startClientX: e.clientX,
                    initStart: trimStart,
                    initEnd: trimEnd,
                  };
                  setDragMode("window");
                }}
              />
              <div
                className="trim-handle trim-handle-start"
                title={`Start: ${formatTime(trimStart, true)}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setDragMode("start");
                }}
              >
                <span className="trim-grip" />
              </div>
              <div
                className="trim-handle trim-handle-end"
                title={`End: ${formatTime(trimEnd, true)}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setDragMode("end");
                }}
              >
                <span className="trim-grip" />
              </div>
            </div>

            {/* Full-height Playhead */}
            <div
              ref={playheadRef}
              className="playhead-line"
              style={{ left: "0%" }}
            >
              <span className="playhead-knob" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
