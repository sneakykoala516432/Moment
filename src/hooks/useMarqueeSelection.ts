import { useEffect, useRef, useState } from "react";
import type React from "react";

export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface UseMarqueeSelectionOptions {
  selectedPaths: Set<string>;
  setSelectedPaths: React.Dispatch<React.SetStateAction<Set<string>>>;
  gridRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Provides desktop-style marquee drag selection with automatic edge scrolling
 * inside the `.main-content` scroll container.
 */
export function useMarqueeSelection({
  selectedPaths,
  setSelectedPaths,
  gridRef,
}: UseMarqueeSelectionOptions) {
  const justDraggedRef = useRef(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const handleMarqueeMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        "button, input, select, .capture-bar, .context-menu, .modal-backdrop, .library-actions"
      )
    ) {
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const baseSelected = new Set(selectedPaths);
    const scrollEl = gridRef.current?.closest(".main-content") as HTMLElement | null;
    const initRect = scrollEl?.getBoundingClientRect();
    const originX =
      scrollEl && initRect ? startX - initRect.left + scrollEl.scrollLeft : startX;
    const originY =
      scrollEl && initRect ? startY - initRect.top + scrollEl.scrollTop : startY;

    let dragging = false;
    let lastClientX = startX;
    let lastClientY = startY;
    let rafId: number | null = null;

    const updateSelection = () => {
      const containerRect = scrollEl?.getBoundingClientRect();
      const anchorX =
        scrollEl && containerRect
          ? originX - scrollEl.scrollLeft + containerRect.left
          : startX;
      const anchorY =
        scrollEl && containerRect
          ? originY - scrollEl.scrollTop + containerRect.top
          : startY;

      const rawLeft = Math.min(anchorX, lastClientX);
      const rawTop = Math.min(anchorY, lastClientY);
      const rawRight = Math.max(anchorX, lastClientX);
      const rawBottom = Math.max(anchorY, lastClientY);

      const visLeft = containerRect ? Math.max(rawLeft, containerRect.left) : rawLeft;
      const visTop = containerRect ? Math.max(rawTop, containerRect.top) : rawTop;
      const visRight = containerRect
        ? Math.min(rawRight, containerRect.right)
        : rawRight;
      const visBottom = containerRect
        ? Math.min(rawBottom, containerRect.bottom)
        : rawBottom;

      setMarquee({
        left: visLeft,
        top: visTop,
        width: Math.max(0, visRight - visLeft),
        height: Math.max(0, visBottom - visTop),
      });

      const cards = gridRef.current?.querySelectorAll<HTMLElement>("[data-clip-path]");
      if (!cards) return;

      const next = new Set(additive ? baseSelected : []);
      cards.forEach((card) => {
        const path = card.dataset.clipPath;
        if (!path) return;
        const rect = card.getBoundingClientRect();
        const intersects =
          rect.right >= rawLeft &&
          rect.left <= rawRight &&
          rect.bottom >= rawTop &&
          rect.top <= rawBottom;
        if (intersects) {
          next.add(path);
        }
      });
      setSelectedPaths(next);
    };

    const tickAutoScroll = () => {
      if (!dragging || !scrollEl) {
        rafId = null;
        return;
      }
      const rect = scrollEl.getBoundingClientRect();
      const edgeZone = 52;
      let deltaY = 0;

      if (lastClientY < rect.top + edgeZone) {
        const dist = Math.min(edgeZone, rect.top + edgeZone - lastClientY);
        deltaY = -Math.max(4, Math.round((dist / edgeZone) * 18));
      } else if (lastClientY > rect.bottom - edgeZone) {
        const dist = Math.min(edgeZone, lastClientY - (rect.bottom - edgeZone));
        deltaY = Math.max(4, Math.round((dist / edgeZone) * 18));
      }

      if (deltaY !== 0) {
        const prevTop = scrollEl.scrollTop;
        scrollEl.scrollTop += deltaY;
        if (scrollEl.scrollTop !== prevTop) {
          updateSelection();
        }
      }
      rafId = requestAnimationFrame(tickAutoScroll);
    };

    const onMouseMove = (ev: MouseEvent) => {
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < 5) return;
      if (!dragging) {
        dragging = true;
        justDraggedRef.current = true;
        if (scrollEl && rafId === null) {
          rafId = requestAnimationFrame(tickAutoScroll);
        }
      }
      updateSelection();
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      cleanupDragRef.current = null;
      setMarquee(null);
      if (dragging) {
        setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
      }
    };

    cleanupDragRef.current?.();
    cleanupDragRef.current = onMouseUp;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  return {
    marquee,
    justDraggedRef,
    handleMarqueeMouseDown,
  };
}
