import { Component, type ErrorInfo, type ReactNode } from "react";
import { Link } from "../router";

interface Props {
  /** Changing this clears a caught error, e.g. the current route's URL. */
  resetKey: string;
  children: ReactNode;
}

interface State {
  error?: Error;
}

/**
 * Catches an error thrown while rendering a page (#334), so one job with data
 * the page can't render shows a message instead of unmounting the whole app.
 * The header and navigation sit outside it and keep working; the error clears
 * when the route changes.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = {};

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Page failed to render", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: undefined });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section className="notfound" role="alert">
        <h1>Something went wrong on this page</h1>
        <p className="mono">{error.message.split("\n")[0] || "Unknown error"}</p>
        <div className="notfound-actions">
          <Link to={{ name: "overview" }} className="btn btn-secondary">
            Go to overview
          </Link>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </section>
    );
  }
}
