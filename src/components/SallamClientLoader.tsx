import { Component, lazy, Suspense, type ReactNode } from "react";

const RELOAD_ATTEMPT_KEY = "sallam:client-module-reload";

function isDynamicModuleError(error: Error) {
  return /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|failed to load module script|unable to preload css/i.test(error.message);
}

function claimAutomaticReload() {
  try {
    if (window.sessionStorage.getItem(RELOAD_ATTEMPT_KEY)) return false;
    window.sessionStorage.setItem(RELOAD_ATTEMPT_KEY, "1");
    return true;
  } catch {
    // Without storage a failed reload could loop forever, so keep the fallback.
    return false;
  }
}

function clearAutomaticReloadMarker() {
  try {
    window.sessionStorage.removeItem(RELOAD_ATTEMPT_KEY);
  } catch {
    // Storage can be unavailable in hardened browser contexts.
  }
}

const SallamClient = lazy(() => import("./SallamClient.jsx").then((module) => {
  clearAutomaticReloadMarker();
  return module;
}));

type BoundaryProps = {
  children: ReactNode;
  reload?: () => void;
};

type BoundaryState = {
  failed: boolean;
};

export class SallamClientBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    if (isDynamicModuleError(error) && claimAutomaticReload()) {
      this.reloadPage();
    }
  }

  private reloadPage = () => {
    if (this.props.reload) {
      this.props.reload();
      return;
    }
    window.location.reload();
  };

  private handleManualReload = () => {
    clearAutomaticReloadMarker();
    this.reloadPage();
  };

  override render() {
    if (this.state.failed) {
      return (
        <main className="sgo-auth flex min-h-screen items-center justify-center px-5 text-white">
          <div role="alert" className="sgo-card w-full max-w-md rounded-[28px] border border-cyan-100/30 bg-slate-900/55 p-8 text-center shadow-2xl backdrop-blur-2xl">
            <div className="text-2xl font-extrabold tracking-[0.08em]">SALLAM <span className="text-cyan-300">GO</span></div>
            <h1 className="mt-6 text-xl font-semibold">Не удалось загрузить приложение</h1>
            <p className="mt-3 text-sm leading-6 text-slate-200/85">
              Проверьте соединение и обновите страницу. Ваш аккаунт и сообщения сохранятся.
            </p>
            <button type="button" onClick={this.handleManualReload} className="sgo-primary-button mt-6 h-12 w-full rounded-2xl border border-cyan-100/50 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white">
              Обновить
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}

export function SallamClientLoader() {
  return (
    <SallamClientBoundary>
      <Suspense fallback={<div role="status">Загрузка SALLAM…</div>}>
        <div id="root"><SallamClient /></div>
      </Suspense>
    </SallamClientBoundary>
  );
}
