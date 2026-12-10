import { useEffect, useRef, useState } from 'react';

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 轻量 KPI 数值过渡组件：数值变化时做短插值滚动（~220ms cubic ease-out），
 * 并附带一次性的涨跌微光标记（data-delta="up" | "down"）。
 * 尊重 prefers-reduced-motion；首次渲染直接落定目标值，不从 0 空转。
 */
export function AnimatedNumber({
  value,
  format,
  duration = 220,
  className,
}: {
  value: number | null | undefined;
  format: (n: number) => string;
  duration?: number;
  className?: string;
}) {
  const valid = typeof value === 'number' && Number.isFinite(value);
  const target = valid ? value : null;
  const [shown, setShown] = useState<number | null>(target);
  const [delta, setDelta] = useState<'up' | 'down' | null>(null);
  const shownRef = useRef<number | null>(target);
  const prevTargetRef = useRef<number | null>(target);

  useEffect(() => {
    if (target === null) {
      shownRef.current = null;
      prevTargetRef.current = null;
      setShown(null);
      setDelta(null);
      return;
    }

    const prevTarget = prevTargetRef.current;
    prevTargetRef.current = target;

    const from = shownRef.current;
    if (from === null || prevTarget === null || Math.abs(target - from) < 1e-6) {
      shownRef.current = target;
      setShown(target);
      return;
    }

    const dir: 'up' | 'down' = target > from ? 'up' : 'down';
    setDelta(dir);
    const clearDeltaTimer = window.setTimeout(() => setDelta(null), 500);

    if (prefersReducedMotion() || duration <= 0) {
      shownRef.current = target;
      setShown(target);
      return () => window.clearTimeout(clearDeltaTimer);
    }

    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = from + (target - from) * eased;
      shownRef.current = next;
      setShown(next);
      if (p < 1) {
        raf = window.requestAnimationFrame(tick);
      } else {
        shownRef.current = target;
        setShown(target);
      }
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(clearDeltaTimer);
    };
  }, [target, duration]);

  return (
    <span className={className ? `anim-num ${className}` : 'anim-num'} data-delta={delta ?? undefined}>
      {shown === null ? '—' : format(shown)}
    </span>
  );
}
