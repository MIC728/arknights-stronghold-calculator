import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RightOutlined } from '@ant-design/icons';

/**
 * 编队面板里的次级区（盟约 / 自定义 Buff）。
 *
 * 头部始终可见：标题 + 计数 + 全部操作按钮，折叠时也能直接「添加」。内容从空变为非空时
 * 自动展开，避免「点添加后看不到结果」。
 */
export function SubPanel({ id, title, icon, count, empty, controls, children }: {
  id?: string;
  title: string;
  icon?: ReactNode;
  count?: ReactNode;
  /** 内容是否为空：空 → 初始折叠；由空变非空 → 自动展开。 */
  empty: boolean;
  controls?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!empty);
  const wasEmpty = useRef(empty);
  useEffect(() => {
    if (wasEmpty.current && !empty) setOpen(true);
    wasEmpty.current = empty;
  }, [empty]);

  return <section className="sub-panel" id={id}>
    <header className="sub-panel-head">
      <button type="button" className="sub-panel-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <RightOutlined className="sub-panel-chevron" aria-hidden="true" />
        {icon}
        <span className="sub-panel-title">{title}</span>
        {count}
      </button>
      <div className="panel-controls">{controls}</div>
    </header>
    {open && <div className="sub-panel-body">{children}</div>}
  </section>;
}
