import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

/**
 * 错误边界 —— 把渲染异常兜住，别让整个白屏。
 *
 * ★ 为什么需要：
 *   React 里一个组件抛错，整棵树会被卸载 → 白屏，用户啥都不知道。
 *   错误边界把错误限制在局部，并把原因显示出来（开发期很有用）。
 */
interface Props {
  children: ReactNode;
  /** 出错时显示的兜底 UI */
  fallback?: (error: Error, reset: () => void) => ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error('[Codial] 渲染异常：', error, info.componentStack);
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    if (this.props.fallback) return this.props.fallback(error, this.reset);

    return (
      <div className="error-boundary">
        <h3>渲染出错</h3>
        <pre>{error.message}</pre>
        <button className="btn" onClick={this.reset}>
          重试
        </button>
      </div>
    );
  }
}
