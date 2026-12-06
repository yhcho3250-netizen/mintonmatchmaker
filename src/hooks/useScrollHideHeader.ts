import { RefObject, useCallback, useEffect, useRef } from 'react';

export type ScrollDirection = 'up' | 'down' | 'none';

export interface ScrollHideState {
  offset: number;
  scrollY: number;
  direction: ScrollDirection;
}

export interface ComputeScrollHideInput {
  prevOffset: number;
  prevScrollY: number;
  currentScrollY: number;
  headerHeight: number;
  maxScrollY: number;
  lastDirection: ScrollDirection;
}

const clamp = (value: number, min: number, max: number): number => {
  if (value < min) return min;
  if (value > max) return max;
  return value;
};

/**
 * Pure state transition for native Android-style scroll-linked header hide/show.
 * Guarantees 0 <= offset <= min(headerHeight, scrollY) so there is never an empty gap above content.
 */
export function computeNextScrollHideState({
  prevOffset,
  prevScrollY,
  currentScrollY,
  headerHeight,
  maxScrollY,
  lastDirection,
}: ComputeScrollHideInput): ScrollHideState {
  const safeHeaderHeight = Math.max(0, headerHeight);
  const clampedScrollY = Math.max(0, currentScrollY);
  const clampedPrevScrollY = Math.max(0, prevScrollY);

  if (safeHeaderHeight === 0 || clampedScrollY <= 2) {
    return {
      offset: 0,
      scrollY: clampedScrollY,
      direction: 'none',
    };
  }

  const maxAllowedOffset = Math.min(safeHeaderHeight, clampedScrollY);
  const delta = clampedScrollY - clampedPrevScrollY;

  if (Math.abs(delta) < 0.5) {
    return {
      offset: clamp(prevOffset, 0, maxAllowedOffset),
      scrollY: clampedScrollY,
      direction: lastDirection,
    };
  }

  // Guard against tiny overscroll bounce at the very bottom edge (Android / iOS rubber-band)
  const distanceFromBottom = Math.max(0, maxScrollY - clampedScrollY);
  if (
    maxScrollY > safeHeaderHeight &&
    distanceFromBottom <= 6 &&
    delta < 0 &&
    Math.abs(delta) < 28 &&
    prevOffset >= safeHeaderHeight - 2
  ) {
    return {
      offset: maxAllowedOffset,
      scrollY: clampedScrollY,
      direction: lastDirection,
    };
  }

  const direction: ScrollDirection = delta > 0 ? 'down' : 'up';
  const nextOffset = clamp(prevOffset + delta, 0, maxAllowedOffset);

  return {
    offset: nextOffset,
    scrollY: clampedScrollY,
    direction,
  };
}

/**
 * Computes the resting snap offset once the user releases touch / finishes scrolling.
 * Ensures the header settles cleanly to fully visible (0) or fully hidden (headerHeight),
 * while never creating a blank gap when scrollY < headerHeight.
 */
export function computeSnappedHeaderOffset(
  offset: number,
  scrollY: number,
  headerHeight: number,
  lastDirection: ScrollDirection
): number {
  const safeHeaderHeight = Math.max(0, headerHeight);
  const clampedScrollY = Math.max(0, scrollY);

  if (safeHeaderHeight === 0 || clampedScrollY <= 2) {
    return 0;
  }

  if (offset <= 0.5) return 0;
  if (offset >= safeHeaderHeight - 0.5 && clampedScrollY >= safeHeaderHeight) {
    return safeHeaderHeight;
  }

  // While still within the top headerHeight zone, never hide past scrollY (prevents empty gap).
  if (clampedScrollY < safeHeaderHeight) {
    if (lastDirection === 'up') {
      return 0;
    }
    return clamp(clampedScrollY, 0, safeHeaderHeight);
  }

  if (lastDirection === 'down') {
    return offset >= safeHeaderHeight * 0.28 ? safeHeaderHeight : 0;
  }

  if (lastDirection === 'up') {
    return offset <= safeHeaderHeight * 0.78 ? 0 : safeHeaderHeight;
  }

  return offset >= safeHeaderHeight * 0.5 ? safeHeaderHeight : 0;
}

function readWindowScrollMetrics(): { scrollY: number; maxScrollY: number } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { scrollY: 0, maxScrollY: 0 };
  }

  const fsEl = document.fullscreenElement as HTMLElement | null;
  if (fsEl && fsEl.scrollHeight > fsEl.clientHeight + 1 && fsEl.scrollTop > 0) {
    return {
      scrollY: fsEl.scrollTop,
      maxScrollY: Math.max(0, fsEl.scrollHeight - fsEl.clientHeight),
    };
  }

  const scrollingEl = (document.scrollingElement || document.documentElement) as HTMLElement;
  const scrollY = Math.max(
    0,
    window.scrollY ||
      scrollingEl?.scrollTop ||
      document.documentElement?.scrollTop ||
      document.body?.scrollTop ||
      0
  );
  const scrollHeight = Math.max(
    scrollingEl?.scrollHeight || 0,
    document.documentElement?.scrollHeight || 0,
    document.body?.scrollHeight || 0
  );
  const clientHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
  return {
    scrollY,
    maxScrollY: Math.max(0, scrollHeight - clientHeight),
  };
}

function readElementScrollMetrics(el: HTMLElement): { scrollY: number; maxScrollY: number } {
  return {
    scrollY: Math.max(0, el.scrollTop),
    maxScrollY: Math.max(0, el.scrollHeight - el.clientHeight),
  };
}

export interface UseScrollHideHeaderOptions {
  headerRef: RefObject<HTMLElement | null>;
  /** Optional inner scrollable element; defaults to window scrolling when omitted or null */
  scrollContainerRef?: RefObject<HTMLElement | null>;
  /** Change this key (e.g. activeTab) to smoothly re-show header and re-sync scroll baseline */
  resetKey?: string;
  /** Lock header visible (e.g. when a modal, bottom sheet, or drawer is open) */
  forceVisible?: boolean;
  /** CSS custom property name updated with visible header height in px (e.g. '--app-header-visible-height') */
  cssHeightVarName?: string;
  /** Element receiving the CSS variable; defaults to document.documentElement */
  cssVarTargetRef?: RefObject<HTMLElement | null>;
  /** Fired only when header transitions between fully hidden and visible */
  onHiddenChange?: (isHidden: boolean) => void;
  /** Disable scroll hiding */
  disabled?: boolean;
}

export function useScrollHideHeader({
  headerRef,
  scrollContainerRef,
  resetKey,
  forceVisible = false,
  cssHeightVarName,
  cssVarTargetRef,
  onHiddenChange,
  disabled = false,
}: UseScrollHideHeaderOptions) {
  const offsetRef = useRef<number>(0);
  const lastScrollYRef = useRef<number>(0);
  const directionRef = useRef<ScrollDirection>('none');
  const headerHeightRef = useRef<number>(44);
  const isTouchingRef = useRef<boolean>(false);
  const rafIdRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);
  const suppressUntilRef = useRef<number>(0);
  const forceVisibleRef = useRef<boolean>(forceVisible);
  const disabledRef = useRef<boolean>(disabled);
  const onHiddenChangeRef = useRef<((isHidden: boolean) => void) | undefined>(onHiddenChange);
  const lastReportedHiddenRef = useRef<boolean>(false);

  forceVisibleRef.current = forceVisible;
  disabledRef.current = disabled;
  onHiddenChangeRef.current = onHiddenChange;

  const getScrollMetrics = useCallback(() => {
    const container = scrollContainerRef?.current;
    if (container) {
      return readElementScrollMetrics(container);
    }
    return readWindowScrollMetrics();
  }, [scrollContainerRef]);

  const applyHeaderOffset = useCallback(
    (nextOffset: number, animate: boolean) => {
      const el = headerRef.current;
      const height = headerHeightRef.current;
      const clampedOffset = clamp(nextOffset, 0, Math.max(0, height));
      offsetRef.current = clampedOffset;

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const shouldAnimate = animate && !prefersReducedMotion;
      const isFullyHidden = height > 0 && clampedOffset >= height - 1;

      if (el) {
        el.style.transition = shouldAnimate
          ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), background-color 200ms ease, border-color 200ms ease'
          : 'background-color 200ms ease, border-color 200ms ease';
        el.style.transform =
          clampedOffset <= 0.25 ? 'translate3d(0, 0, 0)' : `translate3d(0, ${-clampedOffset.toFixed(2)}px, 0)`;
        el.style.pointerEvents = isFullyHidden ? 'none' : '';
        el.dataset.headerHidden = isFullyHidden ? 'true' : 'false';
      }

      if (isFullyHidden !== lastReportedHiddenRef.current) {
        lastReportedHiddenRef.current = isFullyHidden;
        onHiddenChangeRef.current?.(isFullyHidden);
      }

      if (cssHeightVarName) {
        const target =
          cssVarTargetRef?.current ||
          (typeof document !== 'undefined' ? document.documentElement : null);
        if (target) {
          const visibleHeight = Math.max(0, height - clampedOffset);
          target.style.setProperty(cssHeightVarName, `${visibleHeight.toFixed(1)}px`);
        }
      }
    },
    [headerRef, cssHeightVarName, cssVarTargetRef]
  );

  const revealHeader = useCallback(
    (animate: boolean = true) => {
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
      directionRef.current = 'none';
      const { scrollY } = getScrollMetrics();
      lastScrollYRef.current = scrollY;
      applyHeaderOffset(0, animate);
    },
    [applyHeaderOffset, getScrollMetrics]
  );

  const scheduleSnap = useCallback(
    (delayMs: number = 135) => {
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
      }
      snapTimerRef.current = window.setTimeout(() => {
        snapTimerRef.current = null;
        if (isTouchingRef.current || forceVisibleRef.current || disabledRef.current) return;
        const { scrollY } = getScrollMetrics();
        const height = headerHeightRef.current;
        const currentOffset = offsetRef.current;
        const snapped = computeSnappedHeaderOffset(
          currentOffset,
          scrollY,
          height,
          directionRef.current
        );
        if (Math.abs(snapped - currentOffset) > 0.5) {
          applyHeaderOffset(snapped, true);
        }
      }, delayMs);
    },
    [applyHeaderOffset, getScrollMetrics]
  );

  // Measure header height dynamically and resync smoothly on portrait/landscape rotation
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;

    const measure = () => {
      const measured = el.getBoundingClientRect().height || el.offsetHeight || 44;
      if (measured > 0) {
        headerHeightRef.current = measured;
        const { scrollY } = getScrollMetrics();
        const clamped = clamp(offsetRef.current, 0, Math.min(measured, Math.max(0, scrollY)));
        applyHeaderOffset(forceVisibleRef.current || disabledRef.current ? 0 : clamped, false);
      }
    };

    const handleOrientationReset = () => {
      suppressUntilRef.current = performance.now() + 260;
      revealHeader(false);
      window.requestAnimationFrame(() => {
        measure();
        const { scrollY } = getScrollMetrics();
        lastScrollYRef.current = scrollY;
      });
    };

    measure();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }

    window.addEventListener('resize', measure, { passive: true });
    window.addEventListener('orientationchange', handleOrientationReset, { passive: true });
    window.addEventListener('minton-orientation-change', handleOrientationReset);
    const screenOrientation =
      typeof screen !== 'undefined' && screen.orientation ? screen.orientation : null;
    try {
      screenOrientation?.addEventListener?.('change', handleOrientationReset);
    } catch {
      // ignore
    }

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', handleOrientationReset);
      window.removeEventListener('minton-orientation-change', handleOrientationReset);
      try {
        screenOrientation?.removeEventListener?.('change', handleOrientationReset);
      } catch {
        // ignore
      }
    };
  }, [headerRef, applyHeaderOffset, getScrollMetrics, revealHeader]);

  // Reset & smoothly reveal header on tab change / resetKey / forceVisible / disabled
  useEffect(() => {
    suppressUntilRef.current = performance.now() + 180;
    revealHeader(true);
    const raf = window.requestAnimationFrame(() => {
      const { scrollY } = getScrollMetrics();
      lastScrollYRef.current = scrollY;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [resetKey, forceVisible, disabled, revealHeader, getScrollMetrics]);

  // Attach scroll, touch, and keyboard-focus listeners
  useEffect(() => {
    const container = scrollContainerRef?.current ?? null;
    const scrollTarget: EventTarget = container ?? window;

    const { scrollY: initialScrollY } = getScrollMetrics();
    lastScrollYRef.current = initialScrollY;

    const processScroll = () => {
      rafIdRef.current = null;
      const { scrollY, maxScrollY } = getScrollMetrics();

      if (forceVisibleRef.current || disabledRef.current) {
        lastScrollYRef.current = scrollY;
        if (offsetRef.current !== 0) {
          applyHeaderOffset(0, true);
        }
        return;
      }

      if (performance.now() < suppressUntilRef.current) {
        lastScrollYRef.current = scrollY;
        return;
      }

      const next = computeNextScrollHideState({
        prevOffset: offsetRef.current,
        prevScrollY: lastScrollYRef.current,
        currentScrollY: scrollY,
        headerHeight: headerHeightRef.current,
        maxScrollY,
        lastDirection: directionRef.current,
      });

      lastScrollYRef.current = next.scrollY;
      directionRef.current = next.direction;

      if (Math.abs(next.offset - offsetRef.current) > 0.2) {
        applyHeaderOffset(next.offset, false);
      }

      if (!isTouchingRef.current) {
        scheduleSnap(140);
      }
    };

    const handleScroll = (ev: Event) => {
      // When tracking window scroll, ignore scroll events originating inside nested elements
      // unless it's document/window/fullscreenElement.
      if (!container && ev.target && ev.target !== document && ev.target !== window) {
        const fsEl = document.fullscreenElement;
        if (ev.target !== fsEl && ev.target !== document.documentElement && ev.target !== document.body) {
          return;
        }
      }
      if (rafIdRef.current === null) {
        rafIdRef.current = window.requestAnimationFrame(processScroll);
      }
    };

    const handleTouchStart = () => {
      isTouchingRef.current = true;
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
      const { scrollY } = getScrollMetrics();
      lastScrollYRef.current = scrollY;
    };

    const handleTouchEnd = () => {
      isTouchingRef.current = false;
      if (!forceVisibleRef.current && !disabledRef.current) {
        scheduleSnap(130);
      }
    };

    const handleHeaderFocusIn = () => {
      if (offsetRef.current > 0.5) {
        revealHeader(true);
      }
    };

    const headerEl = headerRef.current;

    scrollTarget.addEventListener('scroll', handleScroll, { passive: true });
    if (!container) {
      // Also catch fullscreen element scrolls on Android WebView / Chrome fullscreen mode
      document.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    }
    scrollTarget.addEventListener('touchstart', handleTouchStart, { passive: true });
    scrollTarget.addEventListener('touchend', handleTouchEnd, { passive: true });
    scrollTarget.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    headerEl?.addEventListener('focusin', handleHeaderFocusIn);

    return () => {
      scrollTarget.removeEventListener('scroll', handleScroll);
      if (!container) {
        document.removeEventListener('scroll', handleScroll, { capture: true });
      }
      scrollTarget.removeEventListener('touchstart', handleTouchStart);
      scrollTarget.removeEventListener('touchend', handleTouchEnd);
      scrollTarget.removeEventListener('touchcancel', handleTouchEnd);
      headerEl?.removeEventListener('focusin', handleHeaderFocusIn);

      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
    };
  }, [headerRef, scrollContainerRef, applyHeaderOffset, getScrollMetrics, revealHeader, scheduleSnap]);

  // Clean up CSS variable on unmount
  useEffect(() => {
    const varName = cssHeightVarName;
    const targetRef = cssVarTargetRef;
    return () => {
      if (varName) {
        const target =
          targetRef?.current ||
          (typeof document !== 'undefined' ? document.documentElement : null);
        target?.style.removeProperty(varName);
      }
    };
  }, [cssHeightVarName, cssVarTargetRef]);

  return { revealHeader };
}
