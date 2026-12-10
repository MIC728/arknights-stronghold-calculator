import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, HTMLAttributes, RefObject } from 'react';

interface IndicatorRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 追踪容器内当前激活项（如 [aria-pressed='true']、[aria-selected='true']、[aria-current='page']），
 * 返回用于滑动胶囊或滑动下划线的定位样式。
 * 首次测量无过渡，后续切换启用平滑位移，支持换行布局与窗口缩放。
 */
export function useSlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeSelector: string,
  insetX = 0,
): { style: CSSProperties | undefined; animated: boolean } {
  const [rect, setRect] = useState<IndicatorRect | null>(null);
  const [animated, setAnimated] = useState(false);
  const mountedRef = useRef(false);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>(activeSelector);
    if (!active) {
      setRect(null);
      return;
    }
    const cRect = container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    if (aRect.width === 0 && aRect.height === 0) return;

    const next: IndicatorRect = {
      x: Math.round((aRect.left - cRect.left + container.scrollLeft + insetX) * 10) / 10,
      y: Math.round((aRect.top - cRect.top + container.scrollTop) * 10) / 10,
      w: Math.max(0, Math.round((aRect.width - insetX * 2) * 10) / 10),
      h: Math.round(aRect.height * 10) / 10,
    };

    setRect((prev) => {
      if (prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h) {
        return prev;
      }
      return next;
    });
    if (mountedRef.current) {
      setAnimated(true);
    } else {
      mountedRef.current = true;
    }
  }, [containerRef, activeSelector, insetX]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const mo = new MutationObserver(() => {
      measure();
    });
    mo.observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed', 'aria-selected', 'aria-current'],
      childList: true,
    });

    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(container);

    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [containerRef, measure]);

  if (!rect) return { style: undefined, animated: false };
  return {
    animated,
    style: {
      width: `${rect.w}px`,
      height: `${rect.h}px`,
      transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
    },
  };
}

/**
 * 带滑动胶囊指示器的分段控件（直接替代 <div className="switch">）。
 * 内部按钮沿用 aria-pressed="true"，无需改动任何事件或业务状态逻辑。
 */
export function Segmented({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const { style, animated } = useSlidingIndicator(ref, 'button[aria-pressed="true"]');

  return (
    <div
      ref={ref}
      className={className ? `switch has-slider ${className}` : 'switch has-slider'}
      {...rest}
    >
      {style && (
        <span
          className="switch-thumb"
          aria-hidden="true"
          data-animated={animated || undefined}
          style={style}
        />
      )}
      {children}
    </div>
  );
}
