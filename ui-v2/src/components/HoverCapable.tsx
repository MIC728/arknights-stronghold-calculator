import { useEffect, useState } from 'react';

/**
 * 是否存在「真正的悬停能力」（鼠标 / 触控板等精细指针）。
 * 触屏手机、平板等粗指针设备返回 false：这类设备上 antd Popover 的 hover 触发
 * 会在「点击」时被一并触发，导致一次点按同时弹出描述浮层，需要按能力分流。
 */
const HOVER_QUERY = '(hover: hover) and (pointer: fine)';

export function useHoverCapable(): boolean {
  const [capable, setCapable] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(HOVER_QUERY).matches
      : true);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(HOVER_QUERY);
    const sync = () => setCapable(media.matches);
    sync();
    // 浏览器普遍支持 addEventListener；旧实现回退到 addListener。
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener?.(sync);
    return () => media.removeListener?.(sync);
  }, []);

  return capable;
}
