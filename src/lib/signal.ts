import type { Device } from "./device";
import type { ConnectionDetail } from "./peer";

export type Role = "sender" | "receiver";

type Negotiation =
  | { type: "description"; description: RTCSessionDescriptionInit; connection: string; device?: Device }
  | { type: "candidate"; candidate: RTCIceCandidateInit; connection: string };

export type Outcome = "direct" | "relay" | "failed" | "dropped";

export type StatsDetail = ConnectionDetail & { sender: Device | null; receiver: Device | null };

export type OutgoingSignal =
  | (Negotiation & { to?: string })
  | { type: "kick"; to: string }
  | { type: "stats"; to: string; event: Outcome; detail?: StatsDetail };

export type IncomingSignal =
  | { type: "welcome"; iceServers: RTCIceServer[]; receivers?: string[]; id?: string; senderOnline?: boolean }
  | { type: "peer-joined"; peer: string; iceServers?: RTCIceServer[] }
  | { type: "peer-left"; peer: string }
  | { type: "sender-offline" }
  | { type: "sender-online"; iceServers?: RTCIceServer[] }
  | (Negotiation & { from: string });

export type SignalState = "connecting" | "open" | "reconnecting";

export interface SignalConnection {
  send(message: OutgoingSignal): void;
  isOpen(): boolean;
  close(): void;
}

export const CLOSE_CODES = {
  replaced: 4000,
  checkFailed: 4401,
  turnedAway: 4403,
  expired: 4404,
  senderTaken: 4409,
  senderLeft: 4410,
  tooManyMessages: 4413,
  rateLimited: 4429,
  full: 4503,
} as const;

const FINAL_CODES = new Set<number>([
  CLOSE_CODES.replaced,
  CLOSE_CODES.checkFailed,
  CLOSE_CODES.turnedAway,
  CLOSE_CODES.expired,
  CLOSE_CODES.senderTaken,
  CLOSE_CODES.senderLeft,
  CLOSE_CODES.tooManyMessages,
  CLOSE_CODES.full,
]);

const LOCAL_SIGNAL_URL = "ws://localhost:8787";
const PING_INTERVAL_MS = 30_000;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 10_000];
const RATE_LIMITED_RETRY_MS = 30_000;

function signalUrl(): string {
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    return LOCAL_SIGNAL_URL;
  }
  return process.env.NEXT_PUBLIC_SIGNAL_URL ?? LOCAL_SIGNAL_URL;
}

export function signalHttpUrl(): string {
  return signalUrl().replace(/^ws/, "http");
}

export function connectSignal(
  roomId: string,
  options: { role: Role; token?: string; check?: Promise<string>; reconnect: boolean },
  handlers: {
    onMessage: (message: IncomingSignal) => void;
    onState: (state: SignalState) => void;
    onClose: (code: number) => void;
  },
): SignalConnection {
  const params = new URLSearchParams({ role: options.role });
  if (options.token) params.set("token", options.token);
  let url = `${signalUrl()}/rooms/${roomId}?${params}`;

  let socket: WebSocket | null = null;
  let closedByUs = false;
  let everOpened = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;

  const open = () => {
    retryTimer = null;
    const current = new WebSocket(url);
    socket = current;

    current.addEventListener("open", () => {
      everOpened = true;
      attempt = 0;
      handlers.onState("open");
    });

    current.addEventListener("message", (event) => {
      if (typeof event.data !== "string" || event.data === "pong") return;
      try {
        handlers.onMessage(JSON.parse(event.data));
      } catch {}
    });

    current.addEventListener("close", (event) => {
      if (socket !== current || closedByUs) return;
      socket = null;
      const rateLimited = event.code === CLOSE_CODES.rateLimited;
      const canRetry =
        options.reconnect && !FINAL_CODES.has(event.code) && (everOpened || !rateLimited);
      if (!canRetry) {
        stopTimers();
        handlers.onClose(event.code);
        return;
      }
      handlers.onState("reconnecting");
      const delay = rateLimited
        ? RATE_LIMITED_RETRY_MS
        : RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      attempt++;
      retryTimer = setTimeout(open, delay);
    });
  };

  const retryNow = () => {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    open();
  };

  const stopTimers = () => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (ping !== null) clearInterval(ping);
    retryTimer = null;
    ping = null;
    window.removeEventListener("online", retryNow);
  };

  ping = setInterval(() => {
    if (socket?.readyState === WebSocket.OPEN) socket.send("ping");
  }, PING_INTERVAL_MS);
  window.addEventListener("online", retryNow);
  handlers.onState("connecting");
  if (options.check) {
    options.check.then(
      (check) => {
        if (closedByUs) return;
        params.set("check", check);
        url = `${signalUrl()}/rooms/${roomId}?${params}`;
        open();
      },
      () => {
        if (closedByUs) return;
        stopTimers();
        handlers.onClose(CLOSE_CODES.checkFailed);
      },
    );
  } else {
    open();
  }

  return {
    send(message) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    isOpen() {
      return socket?.readyState === WebSocket.OPEN;
    },
    close() {
      closedByUs = true;
      stopTimers();
      socket?.close();
      socket = null;
    },
  };
}
