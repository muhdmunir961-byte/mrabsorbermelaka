import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  crashed: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { crashed: false };

  static getDerivedStateFromError(): State {
    return { crashed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI error boundary caught an error', error, info.componentStack);
  }

  override render() {
    if (this.state.crashed) {
      return (
        <main className="grid min-h-dvh place-items-center bg-canvas px-4">
          <div className="max-w-md rounded-panel border border-border bg-surface p-6 text-center">
            <h1 className="text-xl font-bold">Halaman ini mengalami ralat</h1>
            <p className="mt-2 text-sm text-ink-muted">
              Data anda masih selamat. Muat semula halaman untuk meneruskan.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 w-full rounded-control bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink"
            >
              Muat semula
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
