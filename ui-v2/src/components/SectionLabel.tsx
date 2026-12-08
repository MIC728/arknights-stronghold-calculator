import type { CSSProperties, ReactNode } from 'react';

/** 细线分隔的区块标题：小号大写标签 + 右侧可选操作 */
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
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        marginBottom: 10,
        ...style,
      }}
    >
      <span
        style={{
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: '0.06em',
          color: 'var(--c-ink-3)',
          textTransform: 'uppercase',
        }}
      >
        {children}
      </span>
      {extra}
    </div>
  );
}
