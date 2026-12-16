import { useEffect, useLayoutEffect, useRef, useState } from "react";

type TooltipPos = "top" | "bottom" | "left" | "right";
type TooltipVariant = "default" | "accent" | "danger" | "info" | "compact" | "swatch";

interface ActiveTooltip {
  anchor: HTMLElement;
  text: string;
  kbd: string | null;
  preferredPos: TooltipPos;
  variant: TooltipVariant;
  swatchColor: string | null;
}

interface ComputedLayout {
  left: number;
  top: number;
  pos: TooltipPos;
  arrowOffset: number;
}

function parseTooltipLabel(rawText: string, explicitKbd: string | null): {
  text: string;
  kbd: string | null;
} {
  if (explicitKbd) {
    return { text: rawText.trim(), kbd: explicitKbd.trim() || null };
  }
  const trimmed = rawText.trim();
  const match = trimmed.match(/^(.*?)\s+\(([A-Za-z0-9+\/\[\]\s-]{1,18})\)$/);
  if (match) {
    const candidate = match[2].trim();
    const looksLikeShortcut =
      /^(Ctrl|Alt|Shift|Meta|Cmd|Del|Esc|Enter|Space|Tab|Home|End|Left Arrow|Right Arrow|Up Arrow|Down Arrow|[A-Z0-9\[\]{}])$/.test(
        candidate
      ) || /^(Ctrl|Alt|Shift)\+/.test(candidate);
    if (looksLikeShortcut && match[1].trim().length > 0) {
      return { text: match[1].trim(), kbd: candidate };
    }
  }
  return { text: trimmed, kbd: null };
}

function readTooltipFromElement(el: HTMLElement): ActiveTooltip | null {
  const raw = el.getAttribute("data-tooltip");
  if (!raw || !raw.trim()) return null;

  // Respect expanded sidebar: only show sidebar nav tooltips when collapsed
  const sidebar = el.closest(".sidebar");
  if (sidebar && !sidebar.classList.contains("is-collapsed") && el.classList.contains("nav-item")) {
    return null;
  }

  const explicitKbd = el.getAttribute("data-tooltip-kbd");
  const { text, kbd } = parseTooltipLabel(raw, explicitKbd);
  if (!text) return null;

  const posAttr = el.getAttribute("data-tooltip-pos");
  const preferredPos: TooltipPos =
    posAttr === "top" || posAttr === "bottom" || posAttr === "left" || posAttr === "right"
      ? posAttr
      : sidebar
      ? "right"
      : "top";

  const varAttr = el.getAttribute("data-tooltip-variant");
  const variant: TooltipVariant =
    varAttr === "accent" ||
    varAttr === "danger" ||
    varAttr === "info" ||
    varAttr === "compact" ||
    varAttr === "swatch"
      ? varAttr
      : "default";

  const swatchColor = el.getAttribute("data-tooltip-color");

  return {
    anchor: el,
    text,
    kbd,
    preferredPos,
    variant,
    swatchColor,
  };
}

export function TooltipLayer() {
  const [tip, setTip] = useState<ActiveTooltip | null>(null);
  const [layout, setLayout] = useState<ComputedLayout | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const currentAnchorRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
    };

    const hideNow = () => {
      clearTimer();
      currentAnchorRef.current = null;
      setTip(null);
      setLayout(null);
    };

    const scheduleFor = (target: EventTarget | null, immediate: boolean) => {
      if (!(target instanceof Element)) {
        hideNow();
        return;
      }
      const el = target.closest<HTMLElement>("[data-tooltip]");
      if (!el) {
        hideNow();
        return;
      }
      if (el === currentAnchorRef.current) {
        // Refresh text if dynamic tooltip changed on the same element
        const refreshed = readTooltipFromElement(el);
        if (!refreshed) {
          hideNow();
        } else {
          setTip((prev) =>
            prev &&
            prev.text === refreshed.text &&
            prev.kbd === refreshed.kbd &&
            prev.variant === refreshed.variant &&
            prev.preferredPos === refreshed.preferredPos
              ? prev
              : refreshed
          );
        }
        return;
      }

      const next = readTooltipFromElement(el);
      if (!next) {
        hideNow();
        return;
      }

      clearTimer();
      currentAnchorRef.current = el;
      const delay = immediate ? 0 : next.variant === "compact" ? 210 : 55;
      if (delay === 0) {
        setTip(next);
      } else {
        showTimerRef.current = window.setTimeout(() => {
          showTimerRef.current = null;
          if (currentAnchorRef.current === el && document.contains(el)) {
            const latest = readTooltipFromElement(el);
            if (latest) setTip(latest);
          }
        }, delay);
      }
    };

    const onMouseOver = (e: MouseEvent) => {
      scheduleFor(e.target, false);
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!(e.relatedTarget instanceof Element)) {
        hideNow();
        return;
      }
      const nextEl = e.relatedTarget.closest<HTMLElement>("[data-tooltip]");
      if (nextEl !== currentAnchorRef.current) {
        if (!nextEl) {
          hideNow();
        } else {
          scheduleFor(nextEl, false);
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) {
        scheduleFor(e.target, true);
      }
    };

    const onFocusOut = () => {
      hideNow();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") hideNow();
    };

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", hideNow, true);
    document.addEventListener("scroll", hideNow, true);
    window.addEventListener("blur", hideNow);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      clearTimer();
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", hideNow, true);
      document.removeEventListener("scroll", hideNow, true);
      window.removeEventListener("blur", hideNow);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current || !document.contains(tip.anchor)) {
      setLayout(null);
      return;
    }

    const aRect = tip.anchor.getBoundingClientRect();
    if (aRect.width === 0 && aRect.height === 0) {
      setLayout(null);
      return;
    }

    const el = tipRef.current;
    const tW = Math.ceil(el.offsetWidth);
    const tH = Math.ceil(el.offsetHeight);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const GAP = 10;
    const PAD = 8;

    let pos: TooltipPos = tip.preferredPos;
    if (pos === "top" && aRect.top - GAP - tH < PAD && aRect.bottom + GAP + tH <= vh - PAD) {
      pos = "bottom";
    } else if (pos === "bottom" && aRect.bottom + GAP + tH > vh - PAD && aRect.top - GAP - tH >= PAD) {
      pos = "top";
    } else if (pos === "right" && aRect.right + GAP + tW > vw - PAD && aRect.left - GAP - tW >= PAD) {
      pos = "left";
    } else if (pos === "left" && aRect.left - GAP - tW < PAD && aRect.right + GAP + tW <= vw - PAD) {
      pos = "right";
    }

    let left = 0;
    let top = 0;
    let arrowOffset = 0;

    if (pos === "top" || pos === "bottom") {
      const centerX = aRect.left + aRect.width / 2;
      left = Math.max(PAD, Math.min(vw - PAD - tW, centerX - tW / 2));
      top = pos === "top" ? aRect.top - GAP - tH : aRect.bottom + GAP;
      top = Math.max(PAD, Math.min(vh - PAD - tH, top));
      arrowOffset = Math.max(12, Math.min(tW - 12, centerX - left));
    } else {
      const centerY = aRect.top + aRect.height / 2;
      top = Math.max(PAD, Math.min(vh - PAD - tH, centerY - tH / 2));
      left = pos === "right" ? aRect.right + GAP : aRect.left - GAP - tW;
      left = Math.max(PAD, Math.min(vw - PAD - tW, left));
      arrowOffset = Math.max(10, Math.min(tH - 10, centerY - top));
    }

    setLayout({ left: Math.round(left), top: Math.round(top), pos, arrowOffset: Math.round(arrowOffset) });
  }, [tip]);

  if (!tip) return null;

  const pos = layout?.pos ?? tip.preferredPos;
  const style: React.CSSProperties = layout
    ? {
        left: layout.left,
        top: layout.top,
        opacity: 1,
        ["--tt-arrow-pos" as string]: `${layout.arrowOffset}px`,
      }
    : {
        left: -9999,
        top: -9999,
        opacity: 0,
      };

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className={`moment-tooltip is-pos-${pos} is-variant-${tip.variant} ${layout ? "is-visible" : ""}`}
      style={style}
    >
      <span className="moment-tooltip-arrow" aria-hidden="true" />
      {tip.variant === "swatch" && tip.swatchColor && (
        <span
          className="moment-tooltip-swatch"
          style={{ backgroundColor: tip.swatchColor }}
          aria-hidden="true"
        />
      )}
      <span className="moment-tooltip-text">{tip.text}</span>
      {tip.kbd && <kbd className="moment-tooltip-kbd">{tip.kbd}</kbd>}
    </div>
  );
}
