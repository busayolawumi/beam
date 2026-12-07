const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TEST_SITE_KEY = "1x00000000000000000000AA";

type Turnstile = {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      appearance: "interaction-only";
      size: "normal" | "compact";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => boolean;
      "before-interactive-callback": () => void;
      "after-interactive-callback": () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

export interface HumanCheck {
  take(): Promise<string>;
  remove(): void;
}

let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile missing")));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Turnstile failed to load"));
    };
    document.head.append(script);
  });
  return loading;
}

export function preloadHumanCheck() {
  loadTurnstile().catch(() => {});
}

export function createHumanCheck(container: HTMLElement, onNeedsTick: (needed: boolean) => void): HumanCheck {
  let turnstile: Turnstile | null = null;
  let widgetId: string | null = null;
  let token: string | null = null;
  let removed = false;
  let spent = false;
  let failure: Error | null = null;
  let waiters: { resolve: (token: string) => void; reject: (error: Error) => void }[] = [];

  const settle = () => {
    const pending = waiters;
    waiters = [];
    for (const waiter of pending) {
      if (token) {
        waiter.resolve(token);
        token = null;
        spent = true;
      } else if (failure) {
        waiter.reject(failure);
      } else {
        waiters.push(waiter);
      }
    }
  };

  const fail = (error: Error) => {
    failure = error;
    settle();
  };

  const mount = () =>
    loadTurnstile().then(
      (loaded) => {
        if (removed || widgetId) return;
        turnstile = loaded;
        widgetId = loaded.render(container, {
          sitekey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || TEST_SITE_KEY,
          appearance: "interaction-only",
          size: window.innerWidth < 360 ? "compact" : "normal",
          callback(value) {
            onNeedsTick(false);
            token = value;
            failure = null;
            settle();
          },
          "expired-callback"() {
            token = null;
          },
          "error-callback"() {
            onNeedsTick(false);
            fail(new Error("Turnstile check failed"));
            return false;
          },
          "before-interactive-callback"() {
            onNeedsTick(true);
          },
          "after-interactive-callback"() {
            onNeedsTick(false);
          },
        });
      },
      (error: Error) => fail(error),
    );

  mount();

  return {
    take() {
      if (!token && (failure || spent)) {
        failure = null;
        spent = false;
        if (turnstile && widgetId) turnstile.reset(widgetId);
        else mount();
      }
      return new Promise((resolve, reject) => {
        waiters = [{ resolve, reject }];
        settle();
      });
    },
    remove() {
      removed = true;
      if (turnstile && widgetId) turnstile.remove(widgetId);
      fail(new Error("Turnstile removed"));
    },
  };
}
