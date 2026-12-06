import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        registrations.forEach((registration) => {
          const scriptUrl =
            registration.active?.scriptURL ||
            registration.waiting?.scriptURL ||
            registration.installing?.scriptURL ||
            '';
          if (scriptUrl.includes('dev-sw.js')) {
            void registration.unregister();
          }
        });
      })
      .catch(() => {
        // Ignore service worker inspection errors in restricted preview contexts
      });
  } else {
    try {
      registerSW({
        immediate: true,
        onRegisterError() {
          // Ignore service worker registration restrictions in sandboxed preview contexts
        },
      });
    } catch {
      // Ignore synchronous service worker registration errors
    }
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
