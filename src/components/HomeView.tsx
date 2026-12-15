import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  onNavigateTab: (tab: "clips" | "screenshots" | "settings") => void;
}

const RECENT_MIN_CARD_W = 210;
const RECENT_GRID_GAP = 12;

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

export function HomeView({
  profile,
  status,
  clips,
  screenshots,
  onNavigateTab,
}: HomeViewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [recentCols, setRecentCols] = useState<number>(4);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const updateCols = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setRecentCols(calcColumnsForWidth(w));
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
        setRecentCols(calcColumnsForWidth(el.clientWidth));
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const recentClips = clips.slice(0, recentCols);
  const recentShots = screenshots.slice(0, recentCols);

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
            {clips.length.toLocaleString()} currently in library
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
            {screenshots.length.toLocaleString()} currently in library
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
              View all ({clips.length})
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
                  {clip.thumbnail_path ? (
                    <img
                      src={convertFileSrc(clip.thumbnail_path)}
                      alt={clip.name}
                      loading="lazy"
                      draggable={false}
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
                <div className="home-recent-name" title={clip.name}>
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
              View all ({screenshots.length})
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
                  <img
                    src={convertFileSrc(shot.thumbnail_path || shot.path)}
                    alt={shot.name}
                    loading="lazy"
                    draggable={false}
                  />
                  {shot.width > 0 && shot.height > 0 && (
                    <span className="home-recent-badge">
                      {shot.width}×{shot.height}
                    </span>
                  )}
                </div>
                <div className="home-recent-name" title={shot.name}>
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
}
