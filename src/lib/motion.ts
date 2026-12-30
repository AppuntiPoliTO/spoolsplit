import { animate, stagger } from "animejs";

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Animates horizontal progress via GPU-composited transform: scaleX(...)
 * rather than layout-thrashing width changes.
 */
export function animateScaleX(el: HTMLElement | null, targetPct: number) {
  if (!el) return;
  const ratio = Math.max(0, Math.min(1, targetPct / 100));
  if (prefersReducedMotion()) {
    el.style.transform = `scaleX(${ratio.toFixed(4)})`;
    return;
  }
  animate(el, {
    scaleX: ratio,
    duration: 420,
    ease: "outExpo",
  });
}

/**
 * Animates SVG pathLength="100" vernier arc offset via strokeDashoffset.
 */
export function animateStrokeOffset(
  el: SVGGeometryElement | null,
  targetPct: number,
) {
  if (!el) return;
  const clamped = Math.max(0, Math.min(100, targetPct));
  const offset = 100 - clamped;
  if (prefersReducedMotion()) {
    el.style.strokeDashoffset = `${offset.toFixed(2)}`;
    return;
  }
  animate(el, {
    strokeDashoffset: offset,
    duration: 520,
    ease: "outExpo",
  });
}

export function animateSheetEnter(el: HTMLElement | null) {
  if (!el || prefersReducedMotion()) return;
  animate(el, {
    translateY: [14, 0],
    scale: [0.97, 1],
    opacity: [0, 1],
    duration: 220,
    ease: "outExpo",
  });
}

export function staggerCards(container: HTMLElement | null, selector: string) {
  if (!container || prefersReducedMotion()) return;
  const targets = container.querySelectorAll(selector);
  if (targets.length === 0) return;
  animate(targets, {
    translateY: [8, 0],
    opacity: [0, 1],
    delay: stagger(45),
    duration: 260,
    ease: "outExpo",
  });
}
