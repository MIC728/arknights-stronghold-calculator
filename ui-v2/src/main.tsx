import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApp, ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import './styles.css';
import Dashboard from './Dashboard.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import { hideBoot, preloadBootAssets } from './boot.ts';

const bootAssets = preloadBootAssets();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={{
      algorithm: theme.darkAlgorithm,
      token: {
        colorPrimary: '#f0ae60',
        colorBgElevated: '#151921',
        colorBgContainer: '#101318',
        colorBorder: 'rgba(255, 255, 255, 0.08)',
        colorBorderSecondary: 'rgba(255, 255, 255, 0.045)',
        borderRadius: 3,
        borderRadiusSM: 2,
        borderRadiusLG: 3,
        fontFamily: 'var(--font)',
      },
    }}>
      <AntApp>
        <ErrorBoundary>
          <Dashboard />
        </ErrorBoundary>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);

// 启动层要等干员/装备/盟约图集 decode 完再淡出，避免露出一屏空贴图。
void bootAssets.finally(() => {
  requestAnimationFrame(() => requestAnimationFrame(hideBoot));
});
