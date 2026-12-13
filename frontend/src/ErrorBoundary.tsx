import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Log only safe diagnostic details: error name, not user data or secrets
    console.error('ErrorBoundary caught:', error.name, errorInfo.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <section role="alert" aria-labelledby="error-boundary-heading">
          <h2 id="error-boundary-heading">Something went wrong</h2>
          <p>Saved server data remains available. Unsaved changes may need to be retried.</p>
          <button type="button" onClick={() => this.setState({ hasError: false })}>
            Reload page
          </button>
        </section>
      );
    }
    return this.props.children;
  }
}