import { createContext, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Slot {
  left: number;
  width: number;
  top: number;
  bottom: number;
}

const Ctx = createContext<{
  register: (id: string | null) => void;
  activeId: string | null;
}>({ register: () => {}, activeId: null });

export function TooltipProvider({ children }: { children: ReactNode }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const register = (id: string | null) => setActiveId((cur) => (cur === id ? cur : id));
  return <Ctx.Provider value={{ register, activeId }}>{children}</Ctx.Provider>;
}

/** 自定义悬浮提示，portal 到 body + fixed 定位，规避 overflow 裁切。 */
export function Tip({
  content,
  children,
  maxWidth = 340,
}: {
  content: ReactNode;
  children: ReactNode;
  maxWidth?: number;
}) {
  const id = useId();
  const { register, activeId } = useContext(Ctx);
  const [slot, setSlot] = useState<Slot | null>(null);
  const on = activeId === id;

  if (!content) return <>{children}</>;

  function show(e: React.MouseEvent<HTMLElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    let left = r.left + r.width / 2 - maxWidth / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - maxWidth - 8));
    const spaceBelow = window.innerHeight - r.bottom;
    const below = spaceBelow > 150;
    setSlot({
      left,
      width: maxWidth,
      top: below ? r.bottom + 8 : Math.max(8, r.top - 8),
      bottom: r.bottom,
    });
    register(id);
  }

  return (
    <>
      <span
        onMouseEnter={show}
        onMouseLeave={() => register(null)}
        style={{ display: 'inline-flex', alignItems: 'center', cursor: 'help', maxWidth: '100%' }}
      >
        {children}
      </span>
      {on && slot
        ? createPortal(
            <div
              style={{
                position: 'fixed',
                left: slot.left,
                width: slot.width,
                top: slot.top,
                transform: slot.top > slot.bottom ? 'translateY(-100%)' : undefined,
                zIndex: 1100,
                pointerEvents: 'none',
                background: '#1c2127',
                color: '#e9ebee',
                fontSize: 12,
                lineHeight: 1.55,
                padding: '8px 10px',
                borderRadius: 6,
                boxShadow: '0 6px 20px rgba(0,0,0,0.18)',
              }}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
