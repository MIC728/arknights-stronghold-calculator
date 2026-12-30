import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

const baseProps: IconProps = {
  width: '1em',
  height: '1em',
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'square',
  strokeLinejoin: 'miter',
  'aria-hidden': true,
};

function mergeClass(className?: string): string {
  return className ? `tac-icon ${className}` : 'tac-icon';
}

/** 编队 / 小队（菱形切角阵型） */
export function IconSquad({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M2 5.5L5.5 2H10.5L14 5.5V10.5L10.5 14H5.5L2 10.5V5.5Z" />
      <path d="M5.5 8H10.5M8 5.5V10.5" />
    </svg>
  );
}

/** 伤害分析 / 波形曲线 */
export function IconWaveform({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M1.5 13H14.5" />
      <path d="M2 10.5L5.2 7.2L8 9.2L11.2 4L14 5.8" />
      <rect x="10.4" y="3.2" width="1.6" height="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 伤害比较 / 柱状对比 */
export function IconCompareBars({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M1.5 13.5H14.5" />
      <path d="M3.5 13.5V8.5H5.8V13.5" />
      <path d="M7.2 13.5V3.5H9.5V13.5" />
      <path d="M10.9 13.5V6.2H13.2V13.5" />
    </svg>
  );
}

/** 盟约 / 盾形徽章 */
export function IconCovenant({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M8 1.8L13.2 4V8.2C13.2 11.1 10.9 13.2 8 14.3C5.1 13.2 2.8 11.1 2.8 8.2V4L8 1.8Z" />
      <path d="M8 5.2L10.2 8L8 10.8L5.8 8L8 5.2Z" />
    </svg>
  );
}

/** 自定义 Buff / 战术充能 */
export function IconBuff({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M9.2 1.8L3.5 8.8H7.8L6.8 14.2L12.5 7.2H8.2L9.2 1.8Z" />
    </svg>
  );
}

/** 场景设置 / 战术滑块 */
export function IconSliders({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M2 4H14M2 8H14M2 12H14" />
      <rect x="4.5" y="2.5" width="2.4" height="3" fill="var(--c-panel, #14171d)" />
      <rect x="9.5" y="6.5" width="2.4" height="3" fill="var(--c-panel, #14171d)" />
      <rect x="5.5" y="10.5" width="2.4" height="3" fill="var(--c-panel, #14171d)" />
    </svg>
  );
}

/** 干员库 / 矩阵格 */
export function IconRoster({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <rect x="2" y="2" width="4.8" height="4.8" />
      <rect x="9.2" y="2" width="4.8" height="4.8" />
      <rect x="2" y="9.2" width="4.8" height="4.8" />
      <path d="M9.2 11.6H14M11.6 9.2V14" />
    </svg>
  );
}

/** 本地方案 / 档案夹 */
export function IconArchive({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M2 3.2H6.5L8 4.8H14V12.8H2V3.2Z" />
      <path d="M5 8.8H11" />
    </svg>
  );
}

/** 战报截图 / 光学取景框 */
export function IconScan({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M2 5.2V2H5.2M10.8 2H14V5.2M14 10.8V14H10.8M5.2 14H2V10.8" />
      <path d="M4.5 8H11.5" />
    </svg>
  );
}

/** 分享链接 */
export function IconShare({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M9.5 2.5H13.5V6.5" />
      <path d="M7 9L13.5 2.5" />
      <path d="M12.5 9.2V13.5H2.5V3.5H6.8" />
    </svg>
  );
}

/** 收起/展开侧栏 */
export function IconSidebar({ collapsed = false, className, ...props }: IconProps & { collapsed?: boolean }) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <rect x="2" y="2.5" width="12" height="11" />
      <path d="M5.8 2.5V13.5" />
      {collapsed
        ? <path d="M8.5 6.2L10.3 8L8.5 9.8" />
        : <path d="M10.3 6.2L8.5 8L10.3 9.8" />}
    </svg>
  );
}

/** 保存方案 */
export function IconSave({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M2.5 2.5H11.2L13.5 4.8V13.5H2.5V2.5Z" />
      <path d="M5 2.5V6.2H10.5V2.5" />
      <path d="M5.2 13.5V9.5H10.8V13.5" />
    </svg>
  );
}

/** 添加 */
export function IconPlus({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <path d="M8 2.8V13.2M2.8 8H13.2" />
    </svg>
  );
}

export function IconTarget({ className, ...props }: IconProps) {
  return (
    <svg {...baseProps} {...props} className={mergeClass(className)}>
      <circle cx="8" cy="8" r="5" />
      <path d="M8 1.5v2.5M8 12v2.5M1.5 8H4M12 8h2.5" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}
