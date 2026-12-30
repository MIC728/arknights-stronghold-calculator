import { useEffect, useRef, useState } from 'react';

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });

export function relativeChange(value: number, base: number) {
  return base > 0 ? percent.format((value - base) / base) : '—';
}

/** 只记录已完成的计算。更新中传入 undefined，清空编队时随摘要卸载。 */
export function DpsChange({ value }: { value?: number }) {
  const last = useRef<number>();
  const [previous, setPrevious] = useState<number>();
  useEffect(() => {
    if (value === undefined) return;
    setPrevious(last.current);
    last.current = value;
  }, [value]);
  if (value == null || previous == null || previous <= 0) return null;
  const amount = Math.round(Math.abs(value - previous) / previous * 1000) / 10;
  if (!amount || !Number.isFinite(amount)) return null;
  const gain = value > previous;
  return <small className="dps-change" data-gain={gain}
    aria-label={`较上次${gain ? '上升' : '下降'} ${amount}%`}>
    {gain ? '↗' : '↘'} {amount}%
  </small>;
}
