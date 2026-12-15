# Moment

A faster, lightweight, privacy-focused alternative to Medal for instant replay clipping, screen recording, screenshots, and built-in media editing on Windows.

## Moment vs. Medal (Typical Performance)

| Metric | Moment | Medal |
| :--- | :--- | :--- |
| **Installer Size** | **~3–4 MB** (native Rust + Tauri) | ~150–250+ MB (Electron) |
| **Background RAM (Tray / Clipping)** | **~35–90 MB** (suspended WebView2) | ~350–800 MB |
| **Open UI RAM** | **~120–200 MB** | ~500 MB–1.2 GB+ |
| **CPU Usage While Clipping (1080p60)** | **~0.5–2%** (zero-copy D3D11 → GPU MFT) | ~3–8% |
| **Startup Time** | **< 1s** | ~4–10s |
| **Plain Clip Trim Speed** | **< 0.5s** (lossless stream copy) | ~5–20s |
| **Account, Ads & Cloud Feed** | **None** (100% local, privacy-first) | Required / built-in |

> *Typical averages on Windows 10/11 at 1080p60 with hardware GPU encoding. Actual numbers vary with resolution, FPS (up to 144 FPS), replay buffer length, and GPU driver.*

## Features

- **Instant Clipping & Recording** — Hardware-accelerated H.264, H.265 (HEVC), and AV1 encoding up to 144 FPS via Windows Graphics Capture & Media Foundation with zero-copy GPU conversion.
- **Separated Multi-Track Audio** — Capture Desktop Audio, Game Audio, Microphone, and individual apps as separate editable tracks (with an automatic combined mix for Discord/browsers/media players).
- **One-Click Discord Export & Clipboard Copy** — Compress any clip to fit **10 MB / 25 MB / 50 MB** (auto bitrate + GPU encoding), export loopable **GIFs**, or copy video files straight to the clipboard to paste into Discord with `Ctrl+V`.
- **Built-in Video Editor** — Instant lossless trimming, timeline **Bookmarks** (drop markers in-game with a hotkey), speed control (`0.25×`–`4×`), fade in/out, text captions, motion blur, aspect reframing (`9:16`, `1:1`, `4:3`, `21:9`), per-track waveforms/volume/mute/solo, loop playback, and Undo/Redo.
- **Instant Freeze-Frame Screenshots & Color Picker** — Zero-disk-I/O in-memory multi-monitor capture, magnifying color picker with HEX/RGB/HSL formats, and a full built-in **Image Editor** (arrows, shapes, pen, highlighter, system fonts, pixelate/blur censor, step badges, crop, resize, zoom & pan).
- **Storage Sense & Library Organization** — Independent storage caps for Clips and Screenshots, Favorites, custom folders with drag-and-drop, marquee multi-select, batch Recycle Bin deletion, and keyboard arrow navigation.
- **Customizable & Privacy-First** — Themes including **Match Desktop** (live wallpaper palette), UI scaling, non-intrusive game-safe overlay notifications, suspended WebView2 in tray, and opt-out minimal error-only telemetry.

## Building from Source

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://rustup.rs/) (stable toolchain)
- Windows 10/11 (WebView2 runtime)

### Development
```bash
npm install
npm run tauri dev
```

### Release Build
```bash
npm install
npm run tauri build
```
