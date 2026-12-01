"use client";

import { Component, type ReactNode } from "react";

function isWebGLError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /WebGL/i.test(message);
}

/** Catches R3F / THREE failures so one bad viewport does not tear down the page. */
export class WebGLErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };

  static getDerivedStateFromError(error: unknown) {
    if (isWebGLError(error)) return { crashed: true };
    throw error;
  }

  componentDidCatch(error: unknown) {
    if (isWebGLError(error)) this.setState({ crashed: true });
  }

  render() {
    return this.state.crashed ? this.props.fallback : this.props.children;
  }
}