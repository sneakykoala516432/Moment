import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Camera, Clock, Film, Image, Play } from "lucide-react";
import type {
  ClipItem,
  ProfileStats,
  RecorderStatus,
  ScreenshotItem,
} from "../types";

interface HomeViewProps {
  profile: ProfileStats;
  status: RecorderStatus;
  clips: ClipItem[];
  screenshots: ScreenshotItem[];
  totalClipsCount?: number;
  totalScreenshotsCount?: number;
  onRequestClipPreviews?: (paths: string[]) => void;
  onRequestScreenshotPreviews?: (paths: string[]) => void;
  onNavigateTab: (tab: "clips" | "screenshots" | "settings") => void;
}

const RECENT_MIN_CARD_W = 210;
const RECENT_GRID_GAP = 12;
const RECENT_COLS_KEY = "moment_home_recent_cols";

function readCachedRecentCols(): number {
  try {
    const n = Number(localStorage.getItem(RECENT_COLS_KEY));
    if (Number.isFinite(n) && n >= 2 && n <= 12) return Math.floor(n);
  } catch {
    // ignore
  }
  return 4;
}

function calcColumnsForWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 4;
  return Math.max(
    2,
    Math.floor((width + RECENT_GRID_GAP) / (RECENT_MIN_CARD_W + RECENT_GRID_GAP))
  );
}

function formatHoursHeadline(totalSeconds: number): string {
  const hours = totalSeconds / 3600;
  if (hours >= 100) {
    return `${Math.round(hours).toLocaleString()} hrs`;
  }
  return `${hours.toFixed(1)} hrs`;
}

function formatDurationBreakdown(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hrs > 0) {
    return `${hrs}h ${mins}m total`;
  }
  if (mins > 0) {
    return `${mins}m total`;
  }
  return `${Math.max(0, Math.floor(totalSeconds))}s total`;
}

function formatClipDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export const HomeView = memo(function HomeView({
  profile,
  status,
  clips,
  screenshots,
  totalClipsCount,
  totalScreenshotsCount,
  onRequestClipPreviews,
  onRequestScreenshotPreviews,
  onNavigateTab,
}: HomeViewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [recentCols, setRecentCols] = useState<number>(readCachedRecentCols);
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set());

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const updateCols = () => {
      const w = el.clientWidth;
      if (w > 0) {
        const next = calcColumnsForWidth(w);
        setRecentCols((prev) => {
          if (prev !== next) {
            try {
              localStorage.setItem(RECENT_COLS_KEY, String(next));
            } catch {
              // ignore
            }
          }
          return next;
        });
      }
    };
    updateCols();
    const ro = new ResizeObserver(updateCols);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onResize = () => {
      const el = rootRef.current;
      if (el && el.clientWidth > 0) {
        const next = calcColumnsForWidth(el.clientWidth);
        setRecentCols((prev) => {
          if (prev !== next) {
            try {
              localStorage.setItem(RECENT_COLS_KEY, String(next));
            } catch {
              // ignore
            }
          }
          return next;
        });
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const recentClips = useMemo(() => clips.slice(0, recentCols), [clips, recentCols]);
  const recentShots = useMemo(
    () => screenshots.slice(0, recentCols),
    [screenshots, recentCols]
  );
  const displayClipsCount = totalClipsCount ?? clips.length;
  const displayShotsCount = totalScreenshotsCount ?? screenshots.length;

  useEffect(() => {
    if (!onRequestClipPreviews || recentClips.length === 0) return;
    const needed = recentClips
      .filter((c) => !c.thumbnail_path || c.duration_seconds === null)
      .map((c) => c.path);
    if (needed.length > 0) {
      onRequestClipPreviews(needed);
    }
  }, [recentClips, onRequestClipPreviews]);

  useEffect(() => {
    if (!onRequestScreenshotPreviews || recentShots.length === 0) return;
    const needed = recentShots
      .filter((s) => !s.thumbnail_path || s.width === 0 || s.height === 0)
      .map((s) => s.path);
    if (needed.length > 0) {
      onRequestScreenshotPreviews(needed);
    }
  }, [recentShots, onRequestScreenshotPreviews]);

  const statusText =
    status.mode === "recording"
      ? `Recording • ${formatClipDuration(status.elapsed_seconds)}`
      : status.mode === "buffering"
        ? `Clipping active • ${status.buffer_seconds}s buffer`
        : "Recorder idle";

  const recentGridStyle = {
    gridTemplateColumns: `repeat(${recentCols}, minmax(0, 1fr))`,
  };

  return (
    <div className="home-view" ref={rootRef}>
      {/* Top Status Bar */}
      <header className="home-header">
        <h1 className="home-title">Home</h1>
        <span
          className={`home-status-pill ${
            status.mode === "recording"
              ? "is-recording"
              : status.mode === "buffering"
                ? "is-buffering"
                : ""
          }`}
        >
          <span className="home-status-dot" />
          <span>{statusText}</span>
        </span>
      </header>

      {/* Lifetime Stats */}
      <section className="home-stats-grid" aria-label="Lifetime local statistics">
        <button
          type="button"
          className="home-stat-card is-clickable"
          onClick={() => onNavigateTab("clips")}
        >
          <div className="home-stat-head">
            <span className="home-stat-label">Clips Captured</span>
            <span className="home-stat-icon">
              <Film size={16} />
            </span>
          </div>
          <div className="home-stat-value">
            {profile.total_clips_captured.toLocaleString()}
          </div>
          <div className="home-stat-sub">
            {displayClipsCount.toLocaleString()} currently in library
          </div>
        </button>

        <button
          type="button"
          className="home-stat-card is-clickable"
          onClick={() => onNavigateTab("screenshots")}
        >
          <div className="home-stat-head">
            <span className="home-stat-label">Screenshots Captured</span>
            <span className="home-stat-icon">
              <Camera size={16} />
            </span>
          </div>
          <div className="home-stat-value">
            {profile.total_screenshots_captured.toLocaleString()}
          </div>
          <div className="home-stat-sub">
            {displayShotsCount.toLocaleString()} currently in library
          </div>
        </button>

        <div className="home-stat-card">
          <div className="home-stat-head">
            <span className="home-stat-label">Time Using Moment</span>
            <span className="home-stat-icon">
              <Clock size={16} />
            </span>
          </div>
          <div className="home-stat-value">
            {formatHoursHeadline(profile.total_usage_seconds)}
          </div>
          <div className="home-stat-sub">
            {formatDurationBreakdown(profile.total_usage_seconds)}
          </div>
        </div>
      </section>

      {/* Recent Clips */}
      {recentClips.length > 0 && (
        <section className="home-section">
          <div className="home-section-header">
            <h2>Recent Clips</h2>
            <button
              type="button"
              className="home-section-link"
              onClick={() => onNavigateTab("clips")}
            >
              View all ({displayClipsCount})
            </button>
          </div>
          <div className="home-recent-grid" style={recentGridStyle}>
            {recentClips.map((clip) => (
              <button
                key={clip.path}
                type="button"
                className="home-recent-card"
                onClick={() => onNavigateTab("clips")}
              >
                <div className="home-recent-thumb">
                  {clip.thumbnail_path && !brokenThumbs.has(clip.thumbnail_path) ? (
                    <img
                      src={convertFileSrc(clip.thumbnail_path)}
                      alt={clip.name}
                      decoding="async"
                      draggable={false}
                      onError={() => {
                        const bad = clip.thumbnail_path;
                        if (bad) {
                          setBrokenThumbs((prev) => new Set(prev).add(bad));
                        }
                      }}
                    />
                  ) : (
                    <div className="home-recent-placeholder">
                      <Play size={18} />
                    </div>
                  )}
                  {clip.duration_seconds !== null && (
                    <span className="home-recent-badge">
                      {formatClipDuration(clip.duration_seconds)}
                    </span>
                  )}
                </div>
                <div
                  className="home-recent-name"
                  data-tooltip={clip.name}
                  data-tooltip-variant="compact"
                >
                  {clip.name}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Recent Screenshots */}
      {recentShots.length > 0 && (
        <section className="home-section">
          <div className="home-section-header">
            <h2>Recent Screenshots</h2>
            <button
              type="button"
              className="home-section-link"
              onClick={() => onNavigateTab("screenshots")}
            >
              View all ({displayShotsCount})
            </button>
          </div>
          <div className="home-recent-grid" style={recentGridStyle}>
            {recentShots.map((shot) => (
              <button
                key={shot.path}
                type="button"
                className="home-recent-card"
                onClick={() => onNavigateTab("screenshots")}
              >
                <div className="home-recent-thumb">
                  {shot.thumbnail_path && !brokenThumbs.has(shot.thumbnail_path) ? (
                    <img
                      src={convertFileSrc(shot.thumbnail_path)}
                      alt={shot.name}
                      decoding="async"
                      draggable={false}
                      onError={() => {
                        const bad = shot.thumbnail_path;
                        if (bad) {
                          setBrokenThumbs((prev) => new Set(prev).add(bad));
                        }
                      }}
                    />
                  ) : (
                    <div className="home-recent-placeholder">
                      <Image size={18} />
                    </div>
                  )}
                  {shot.width > 0 && shot.height > 0 && (
                    <span className="home-recent-badge">
                      {shot.width}×{shot.height}
                    </span>
                  )}
                </div>
                <div
                  className="home-recent-name"
                  data-tooltip={shot.name}
                  data-tooltip-variant="compact"
                >
                  <Image size={12} />
                  <span>{shot.name}</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
});
