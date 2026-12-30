import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

const SESSION_KEYS = [
  'weishu.next.draft',
  'weishu.next.settings',
  'weishu.next.boss',
  'weishu.next.bossMode',
] as const;

function clearKeys(all: boolean): void {
  try {
    if (all) {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.startsWith('weishu.next.')) toRemove.push(key);
      }
      for (const key of toRemove) localStorage.removeItem(key);
    } else {
      for (const key of SESSION_KEYS) localStorage.removeItem(key);
    }
  } catch {
    // 隐私模式或存储不可用时直接进入刷新流程。
  }
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private reload = (): void => {
    window.location.reload();
  };

  private resetSession = (): void => {
    clearKeys(false);
    window.location.reload();
  };

  private resetAll = (): void => {
    clearKeys(true);
    window.location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const message = error.message || String(error);
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          background: '#101318',
          color: '#e6eaf0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          fontFamily: 'var(--font, system-ui, -apple-system, sans-serif)',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 520,
            background: '#151921',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: 2,
            padding: 24,
          }}
        >
          <h1 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600 }}>
            页面渲染出现异常
          </h1>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: '#9aa4b2', lineHeight: 1.6 }}>
            可能是旧版缓存数据异常或界面渲染错误所致。你可以直接刷新，或仅重置当前会话草稿（保留已保存的方案与比较快照）。
          </p>
          <pre
            style={{
              margin: '0 0 20px',
              padding: 12,
              background: '#0c0f14',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              borderRadius: 2,
              fontSize: 12,
              color: '#f28b82',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 160,
              overflow: 'auto',
            }}
          >
            {message}
          </pre>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              onClick={this.reload}
              style={{
                padding: '9px 16px',
                fontSize: 13,
                fontWeight: 500,
                background: '#f0ae60',
                color: '#101318',
                border: 'none',
                borderRadius: 2,
                cursor: 'pointer',
              }}
            >
              刷新页面
            </button>
            <button
              type="button"
              onClick={this.resetSession}
              style={{
                padding: '9px 16px',
                fontSize: 13,
                background: 'transparent',
                color: '#e6eaf0',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                borderRadius: 2,
                cursor: 'pointer',
              }}
            >
              重置当前草稿并刷新
            </button>
            <button
              type="button"
              onClick={this.resetAll}
              style={{
                padding: '9px 16px',
                fontSize: 13,
                background: 'transparent',
                color: '#f28b82',
                border: '1px solid rgba(242, 139, 130, 0.35)',
                borderRadius: 2,
                cursor: 'pointer',
              }}
            >
              清空全部本地缓存
            </button>
          </div>
        </div>
      </div>
    );
  }
}
