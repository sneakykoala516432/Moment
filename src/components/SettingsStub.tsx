import { Sliders, Keyboard, Scissors, HardDrive } from "lucide-react";

export function SettingsStub() {
  const upcoming = [
    {
      icon: <Keyboard size={18} />,
      title: "Global Hotkeys",
      desc: "Bind custom shortcuts (e.g. F9 / Alt+C) to save instant replays while in-game.",
    },
    {
      icon: <Sliders size={18} />,
      title: "Capture & Bitrate Profiles",
      desc: "Fine-tune resolution scaling, bitrate, audio track separation, and game-window capture.",
    },
    {
      icon: <Scissors size={18} />,
      title: "Built-in Clip Trimmer",
      desc: "Trim start/end timestamps losslessly before sharing.",
    },
    {
      icon: <HardDrive size={18} />,
      title: "Storage & Auto-Cleanup",
      desc: "Set max folder size limits and custom clip output directories.",
    },
  ];

  return (
    <div className="settings-stub">
      <div className="stub-header">
        <h2>Settings</h2>
        <p>
          Core capture and dependency checks are ready. Detailed preferences and
          hotkey bindings will live here next.
        </p>
      </div>

      <div className="stub-grid">
        {upcoming.map((item) => (
          <div key={item.title} className="stub-card">
            <div className="stub-icon">{item.icon}</div>
            <div>
              <h3>{item.title}</h3>
              <p>{item.desc}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
