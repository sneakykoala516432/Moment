import { useCallback, useEffect, useRef, useState } from "react";

export interface AnimatedMenuState<T> {
  value: T;
  key: number;
  closing: boolean;
}

const EXIT_MS = 120;

/**
 * Manages a context menu or submenu so it ALWAYS animates in (even when
 * re-opening at a new position) and animates out cleanly before unmounting.
 */
export function useAnimatedMenu<T>(exitMs: number = EXIT_MS) {
  const [menu, setMenu] = useState<AnimatedMenuState<T> | null>(null);
  const seqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const open = useCallback(
    (value: T) => {
      clearTimer();
      seqRef.current += 1;
      setMenu({ value, key: seqRef.current, closing: false });
    },
    [clearTimer]
  );

  const close = useCallback(() => {
    setMenu((prev) => {
      if (!prev || prev.closing) return prev;
      clearTimer();
      const targetKey = prev.key;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setMenu((curr) => (curr && curr.key === targetKey ? null : curr));
      }, exitMs);
      return { ...prev, closing: true };
    });
  }, [clearTimer, exitMs]);

  const closeImmediate = useCallback(() => {
    clearTimer();
    setMenu(null);
  }, [clearTimer]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  return { menu, open, close, closeImmediate };
}
