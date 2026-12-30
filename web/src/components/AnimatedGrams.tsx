import { useEffect, useRef, useState } from "react";
import { animate } from "animejs";
import { prefersReducedMotion } from "../lib/motion";

interface AnimatedGramsProps {
  value: number;
  decimals?: number;
  suffix?: string;
  className?: string;
}

export function AnimatedGrams({
  value,
  decimals = 1,
  suffix = "g",
  className = "",
}: AnimatedGramsProps) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(safeTarget);
  const currentRef = useRef(safeTarget);

  useEffect(() => {
    const start = currentRef.current;
    if (Math.abs(start - safeTarget) < 0.05 || prefersReducedMotion()) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }
    const obj = { val: start };
    const anim = animate(obj, {
      val: safeTarget,
      duration: 460,
      ease: "outExpo",
      onUpdate: () => {
        currentRef.current = obj.val;
        setDisplay(obj.val);
      },
      onComplete: () => {
        currentRef.current = safeTarget;
        setDisplay(safeTarget);
      },
    });
    return () => {
      anim.pause();
    };
  }, [safeTarget]);

  return (
    <span className={`font-mono tabular-nums ${className}`}>
      {display.toFixed(decimals)}
      {suffix}
    </span>
  );
}
