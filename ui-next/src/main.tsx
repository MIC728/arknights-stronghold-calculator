import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApp, ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import './base.css';
import './styles.css';
import Dashboard from './Dashboard.tsx';
import { hideBoot, preloadBootAssets } from './boot.ts';

const bootAssets = preloadBootAssets();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={{
      algorithm: theme.darkAlgorithm,
      token: {
        colorPrimary: '#eda956',
        colorBgElevated: '#1b1f26',
        colorBorder: '#343a44',
        borderRadius: 8,
        fontFamily: 'var(--font)',
      },
    }}>
      <AntApp><Dashboard /></AntApp>
    </ConfigProvider>
  </StrictMode>,
);

// 启动层要等干员/装备/盟约图集 decode 完再淡出，避免露出一屏空贴图。
void bootAssets.finally(() => {
  requestAnimationFrame(() => requestAnimationFrame(hideBoot));
});
