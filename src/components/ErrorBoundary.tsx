import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { recordObservabilityEvent } from '../lib/observability';

interface State {
  hasError: boolean;
  safeMessage: string;
  refCode: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, safeMessage: '', refCode: '' };
  }

  static getDerivedStateFromError(): Partial<State> {
    return {
      hasError: true,
      safeMessage: 'حدث خطأ غير متوقع أثناء عرض الصفحة. تم تسجيل الخطأ تلقائياً للمراجعة.',
    };
  }

  componentDidCatch(error: Error): void {
    // Log full technical details strictly to internal Observability (never shown raw to user — Checklist Item 10)
    const sanitized = recordObservabilityEvent({
      source: 'react_boundary',
      severity: 'error',
      error,
      context: 'ErrorBoundary',
    });
    this.setState({
      safeMessage: sanitized.userMessage,
      refCode: sanitized.refCode,
    });
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="min-h-screen bg-[#090d16] text-slate-100 flex items-center justify-center p-6"
        >
          <div className="glass-panel rounded-3xl max-w-lg w-full p-8 text-center space-y-5">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-400/25 flex items-center justify-center text-rose-300">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <h2 className="font-display text-xl font-bold text-white">
              تعذر استكمال العملية
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              {this.state.safeMessage}
            </p>
            {this.state.refCode && (
              <p className="text-xs text-slate-400 font-mono-tabular">
                المرجع: {this.state.refCode}
              </p>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors min-h-[44px] cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              إعادة تحميل التطبيق
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
