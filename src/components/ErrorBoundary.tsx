import React from "react";
import { invoke } from "@tauri-apps/api/core";

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || String(error) || "Unexpected interface error",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    const detail = [
      error?.message || String(error),
      info?.componentStack?.trim().slice(0, 600),
    ]
      .filter(Boolean)
      .join("\n");
    invoke("report_telemetry_error", {
      origin: "frontend.react_render",
      error: detail,
    }).catch(() => {});
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="error-boundary-screen" role="alert">
        <div className="error-boundary-card">
          <h2>Something went wrong</h2>
          <p className="error-boundary-sub">
            Moment&apos;s interface hit an unexpected error. Background clipping is unaffected.
          </p>
          {this.state.errorMessage && (
            <pre className="error-boundary-msg">{this.state.errorMessage}</pre>
          )}
          <div className="error-boundary-actions">
            <button
              type="button"
              className="btn btn-accent"
              onClick={() => window.location.reload()}
            >
              Reload Interface
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => this.setState({ hasError: false, errorMessage: "" })}
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
