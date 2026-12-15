import { useEffect, useLayoutEffect, useRef } from "react";

const EDGE_PAD = 10;
const TOP_INSET = 46; // Clears the 40px custom titlebar + 6px margin

/**
 * Reliably dismisses an open `.context-menu` when clicking/pressing anywhere outside it
 * (using capture-phase `pointerdown` so child `stopPropagation()` handlers cannot block
 * dismissal), when scrolling outside the menu, or when the window loses focus.
 */
export function useDismissContextMenu(isOpen: boolean, onDismiss: () => void) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!isOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".context-menu")) return;
      onDismissRef.current();
    };

    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".context-menu")) return;
      onDismissRef.current();
    };

    const onBlur = () => {
      onDismissRef.current();
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [isOpen]);
}

/**
 * Measures the actual rendered size of a fixed-position `.context-menu` before paint
 * and clamps/flips it cleanly inside the visible viewport so it never clips off-screen
 * at any UI zoom level, window size, or item count.
 */
export function useClampedMenuRef(
  anchor: { x: number; y: number } | null | undefined,
  menuKey?: number
) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;

    const clamp = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      // Use untransformed layout dimensions so scale(0.94) open animation never skews size.
      const w = el.offsetWidth;
      const h = el.offsetHeight;

      let left = anchor.x;
      let flipX = false;
      if (left + w > vw - EDGE_PAD) {
        if (anchor.x - w >= EDGE_PAD) {
          left = anchor.x - w;
          flipX = true;
        } else {
          left = Math.max(EDGE_PAD, vw - w - EDGE_PAD);
        }
      }
      left = Math.max(EDGE_PAD, Math.min(left, Math.max(EDGE_PAD, vw - w - EDGE_PAD)));

      let top = anchor.y;
      let flipY = false;
      if (top + h > vh - EDGE_PAD) {
        if (anchor.y - h >= TOP_INSET) {
          top = anchor.y - h;
          flipY = true;
        } else {
          top = Math.max(TOP_INSET, vh - h - EDGE_PAD);
        }
      }
      top = Math.max(TOP_INSET, Math.min(top, Math.max(TOP_INSET, vh - h - EDGE_PAD)));

      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.transformOrigin = `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`;
    };

    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [anchor?.x, anchor?.y, menuKey]);

  return ref;
}

/**
 * Measures a nested `.context-submenu` before paint and flips it horizontally (`.flip-left`)
 * and shifts it vertically when needed so it never extends past any viewport edge.
 */
export function useClampedSubmenuRef(isOpen: boolean, menuKey?: number) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !isOpen) return;
    const parent = el.parentElement;
    if (!parent) return;

    const clamp = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const parentRect = parent.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;

      const fitsRight = parentRect.right + 4 + w <= vw - EDGE_PAD;
      const fitsLeft = parentRect.left - 4 - w >= EDGE_PAD;
      const flipLeft = !fitsRight && fitsLeft;
      el.classList.toggle("flip-left", flipLeft);

      // Default top offset relative to .context-submenu-wrap is -5px.
      const defaultTopViewport = parentRect.top - 5;
      let clampedTopViewport = defaultTopViewport;
      if (clampedTopViewport + h > vh - EDGE_PAD) {
        clampedTopViewport = vh - h - EDGE_PAD;
      }
      if (clampedTopViewport < TOP_INSET) {
        clampedTopViewport = TOP_INSET;
      }

      const relTop = Math.round(clampedTopViewport - parentRect.top);
      el.style.top = `${relTop}px`;
      el.style.transformOrigin = `top ${flipLeft ? "right" : "left"}`;
    };

    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [isOpen, menuKey]);

  return ref;
}
