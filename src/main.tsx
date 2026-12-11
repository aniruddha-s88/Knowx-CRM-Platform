import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('CRM render error:', error, info); }
  render() {
    if (this.state.error) return <main style={{ minHeight: '100%', padding: 32, background: '#f5f7fb', color: '#172033', fontFamily: 'system-ui' }}><h1>KnowX CRM could not load</h1><p style={{ color: '#be123c' }}>{this.state.error.message}</p><p>Open the browser console for details, then restart the Vite dev server after checking your environment variables.</p></main>;
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(<AppErrorBoundary><App /></AppErrorBoundary>);
