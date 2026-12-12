# Moment

A faster, lightweight, privacy-focused alternative to Medal for instant replay clipping, screen recording, screenshots, and built-in media editing on Windows.

## Features

- **Instant Clipping & Recording** — Hardware-accelerated H.264, H.265 (HEVC), and AV1 encoding via Windows Graphics Capture & Media Foundation with zero-copy GPU conversion.
- **Separated Multi-Track Audio** — Capture Desktop Audio, Game Audio, Microphone, and individual apps as separate editable tracks (with an automatic combined mix for Discord/browsers/media players).
- **Flexible Quality & Framing** — Presets from Compact to Near-Lossless, custom Mbps bitrate, audio bitrate control, and real-time aspect/framing modes (16:9, 9:16 vertical, 4:3 stretched, 1:1, 21:9).
- **Built-in Video Editor** — Timeline trimming, per-track audio volume/mute/solo, high-resolution waveforms, motion blur, aspect reframing, loop playback, and Undo/Redo.
- **Freeze-Frame Screenshots & Color Picker** — Multi-monitor ShareX-style region capture, customizable selection box styles, magnifying color picker with HEX/RGB/HSL formats, and a full built-in **Image Editor** (arrows, shapes, pen, highlighter, system fonts, pixelate/blur censor, step badges, crop, resize, zoom & pan).
- **Library Organization** — Favorites, custom folders with drag-and-drop, marquee multi-select, and keyboard arrow navigation.
- **Low RAM & Privacy-First** — Suspends hidden WebView2 windows when minimized to tray, caches lightweight thumbnails, keeps everything local by default, and offers opt-out minimal error-only telemetry.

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
