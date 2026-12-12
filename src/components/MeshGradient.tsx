import { useEffect, useRef } from "react";

export function MeshGradient() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animationFrameId: number;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const handleResize = () => {
      if (!canvas) return;
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };

    window.addEventListener("resize", handleResize);

    const waves = [
      {
        yOffset: 0.3,
        frequency: 0.0018,
        speed: 0.012,
        amplitude: 75,
        color: "rgba(64, 64, 64, 0.3)",
      },
      {
        yOffset: 0.5,
        frequency: 0.0025,
        speed: -0.008,
        amplitude: 90,
        color: "rgba(64, 64, 64, 0.3)",
      },
      {
        yOffset: 0.7,
        frequency: 0.0012,
        speed: 0.016,
        amplitude: 110,
        color: "rgba(64, 64, 64, 0.3)",
      },
    ];

    let step = 0;

    const render = () => {
      step += 0.8;

      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, width, height);

      ctx.globalCompositeOperation = "screen";

      waves.forEach((wave) => {
        ctx.beginPath();
        ctx.moveTo(0, height);

        for (let x = 0; x <= width; x += 10) {
          const sinInput = x * wave.frequency + step * wave.speed;
          const cosInput =
            x * (wave.frequency * 0.7) - step * (wave.speed * 0.8);

          const y =
            height * wave.yOffset +
            Math.sin(sinInput) * wave.amplitude +
            Math.cos(cosInput) * (wave.amplitude * 0.5);

          ctx.lineTo(x, y);
        }

        ctx.lineTo(width, height);
        ctx.closePath();

        const gradient = ctx.createLinearGradient(
          0,
          height * wave.yOffset - 150,
          0,
          height
        );
        gradient.addColorStop(0, wave.color);
        gradient.addColorStop(1, "rgba(0, 0, 0, 0)");

        ctx.fillStyle = gradient;
        ctx.fill();
      });

      ctx.globalCompositeOperation = "source-over";

      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      window.removeEventListener("resize", handleResize);
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  return <canvas ref={canvasRef} className="mesh-gradient-canvas" />;
}
