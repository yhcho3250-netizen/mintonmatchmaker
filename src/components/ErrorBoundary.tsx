import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let friendly = '일시적인 오류가 발생했습니다. 다시 시도해주세요.';
    if (error?.message) {
      try {
        const parsed = JSON.parse(error.message);
        if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') {
          if (parsed.error.toLowerCase().includes('permission')) {
            friendly = '데이터 접근 권한을 확인하는 중 문제가 발생했습니다. 다시 로그인 후 시도해주세요.';
          }
        }
      } catch {
        // non-JSON runtime error
      }
    }
    return {
      hasError: true,
      message: friendly,
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Application ErrorBoundary caught error:', error);
  }

  handleReload = (): void => {
    this.setState({ hasError: false, message: '' });
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-lg p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 flex items-center justify-center mx-auto text-rose-500 dark:text-rose-400">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-[17px] font-bold text-slate-900 dark:text-white">화면을 불러오지 못했습니다</h1>
              <p className="text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">{this.state.message}</p>
            </div>
            <button
              type="button"
              onClick={this.handleReload}
              className="w-full h-11 rounded-xl bg-[#0064e0] hover:bg-[#0055c4] text-white text-[14px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>새로고침</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
