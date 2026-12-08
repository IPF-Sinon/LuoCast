import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * The last line of defence against a blank window.
 *
 * A React error unmounts the whole tree, and this application is one window with no
 * address bar: the user sees an empty grey page and has no way to tell whether the file
 * is still opening or the program has died. Catching the error here shows what happened
 * and offers a reload, which is the difference between "it broke" and "it hung".
 */
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep it in the console as well: the log file the app can open is the durable record.
    console.error('渲染出错：', error, info.componentStack)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="crash-screen" role="alert" data-testid="crash-screen">
        <h1>界面出错了</h1>
        <p>
          这不是文件的问题，是洛映在绘制时遇到了一个意外错误。请重试；如果每次都出现，请把下面的信息反馈给我们。
        </p>
        <pre>{error.message}</pre>
        <div className="crash-actions">
          <button type="button" onClick={() => this.setState({ error: null })}>
            重试
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      </div>
    )
  }
}
