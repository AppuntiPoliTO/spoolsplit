import { animate } from "animejs";

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function animateBarWidth(el: HTMLElement | null, targetPct: number) {
  if (!el) return;
  const clamped = `${Math.max(0, Math.min(100, targetPct)).toFixed(2)}%`;
  if (prefersReducedMotion()) {
    el.style.width = clamped;
    return;
  }
  animate(el, {
    width: clamped,
    duration: 360,
    ease: "outExpo",
  });
}

export function animateSheetEnter(el: HTMLElement | null) {
  if (!el || prefersReducedMotion()) return;
  animate(el, {
    translateY: [16, 0],
    opacity: [0, 1],
    duration: 210,
    ease: "outExpo",
  });
}
