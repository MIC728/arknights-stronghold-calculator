export interface BboxMark {
  key: string;
  box: readonly [number, number, number, number];
  label: string;
  kind: 'card' | 'covenant';
  tier: 'none' | 'low' | 'ok';
}

/**
 * 在原始截图上叠加 bbox。坐标是原图像素，按容器宽度等比缩放。
 * activeKey 与右侧行联动：hover 行 → 图上高亮。
 */
export function ImageBoxes({
  url,
  imageSize,
  marks,
  activeKey,
}: {
  url: string;
  imageSize: readonly [number, number] | null;
  marks: BboxMark[];
  activeKey: string | null;
}) {
  return (
    <div
      style={{
        position: 'relative',
        border: '1px solid var(--c-line)',
        borderRadius: 6,
        overflow: 'hidden',
        background: '#0e1116',
        lineHeight: 0,
      }}
    >
      <img src={url} alt="识别截图" style={{ display: 'block', width: '100%' }} />
      {imageSize && imageSize[0] > 0 && imageSize[1] > 0
        ? marks.map((m) => {
            const [x0, y0, x1, y1] = m.box;
            const on = activeKey === m.key;
            return (
              <div
                key={m.key}
                className={`bbox${on ? ' is-on' : ''}`}
                style={{
                  left: `${(x0 / imageSize[0]) * 100}%`,
                  top: `${(y0 / imageSize[1]) * 100}%`,
                  width: `${((x1 - x0) / imageSize[0]) * 100}%`,
                  height: `${((y1 - y0) / imageSize[1]) * 100}%`,
                  ...(on ? {} : m.kind === 'covenant' ? { borderStyle: 'dashed' } : {}),
                }}
              >
                {on ? (
                  <span
                    style={{
                      position: 'absolute',
                      bottom: '100%',
                      left: -1,
                      marginBottom: 2,
                      padding: '1px 6px',
                      fontSize: 11,
                      lineHeight: 1.5,
                      fontWeight: 500,
                      whiteSpace: 'nowrap',
                      color: '#fff',
                      background: 'var(--c-accent)',
                      borderRadius: 3,
                    }}
                  >
                    {m.label}
                  </span>
                ) : null}
              </div>
            );
          })
        : null}
    </div>
  );
}
