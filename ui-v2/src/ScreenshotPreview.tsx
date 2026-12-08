import { useState } from 'react';
import { ImageBoxes } from './components/ImageBoxes.tsx';
import type { BboxMark } from './components/ImageBoxes.tsx';

export function ScreenshotPreview({ url, imageSize, marks, activeKey }: {
  url: string;
  imageSize: readonly [number, number] | null;
  marks: BboxMark[];
  activeKey: string | null;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [loadedSize, setLoadedSize] = useState<readonly [number, number]>();
  const [failed, setFailed] = useState(false);
  const size = loadedSize ?? imageSize;
  const ratio = size && size[0] > 0 && size[1] > 0 ? size[0] / size[1] : undefined;

  if (failed) return <p className="error-line" role="alert">浏览器无法显示这张截图，请更换可预览的图片。</p>;

  return <>
    <div className="preview-stage" data-zoomed={zoomed}>
      <div className="preview-image" style={ratio ? {
        width: zoomed ? `${size![0]}px` : `min(100%, ${58 * ratio}vh, ${580 * ratio}px)`,
        aspectRatio: ratio,
      } : undefined}
      onLoadCapture={(event) => {
        if (event.target instanceof HTMLImageElement) setLoadedSize([event.target.naturalWidth, event.target.naturalHeight]);
      }} onErrorCapture={() => setFailed(true)}>
        <ImageBoxes url={url} imageSize={imageSize} marks={loadedSize ? marks : []} activeKey={activeKey} />
      </div>
    </div>
    {loadedSize && <div className="preview-tools"><button className="action" type="button" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>
      {zoomed ? '适应窗口' : '原始尺寸'}
    </button></div>}
  </>;
}
