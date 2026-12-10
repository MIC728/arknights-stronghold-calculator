import type { CSSProperties, ReactNode } from 'react';

/** 战术 HUD 分区标题：斜切琥珀刻度 + 大写追踪标签 + 横向延展细线 + 右侧操作 */
export function SectionLabel({
  children,
  extra,
  style,
}: {
  children: ReactNode;
  extra?: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div className="hud-section-label" style={style}>
      <span className="hud-section-title">
        <i className="hud-section-pip" aria-hidden="true" />
        {children}
      </span>
      <span className="hud-section-rule" aria-hidden="true" />
      {extra}
    </div>
  );
}
