import type { IncomingSignal, OutgoingSignal } from "./signal";

const PUBLIC_STUN: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

const CONNECT_TIMEOUT_MS = 25_000;
const DISCONNECT_GRACE_MS = 5000;
const RECOVERY_TIMEOUT_MS = 20_000;

export type Route = "direct" | "relay";

type Send = (message: OutgoingSignal) => void;

export function createPeerConnection(
  iceServers: RTCIceServer[],
  connection: string,
  send: Send,
): RTCPeerConnection {
  const forceRelay = new URLSearchParams(location.search).has("relay");
  const peer = new RTCPeerConnection({
    iceServers: [...PUBLIC_STUN, ...iceServers],
    iceTransportPolicy: forceRelay ? "relay" : "all",
  });
  peer.addEventListener("icecandidate", ({ candidate }) => {
    if (candidate) send({ type: "candidate", candidate: candidate.toJSON(), connection });
  });
  return peer;
}

export async function sendOffer(peer: RTCPeerConnection, connection: string, send: Send) {
  await peer.setLocalDescription();
  if (peer.localDescription) {
    send({ type: "description", description: peer.localDescription.toJSON(), connection });
  }
}

export async function applySignal(
  peer: RTCPeerConnection,
  message: Extract<IncomingSignal, { connection: string }>,
  send: Send,
) {
  if (message.type === "description") {
    await peer.setRemoteDescription(message.description);
    if (message.description.type === "offer") await sendOffer(peer, message.connection, send);
  } else {
    await peer.addIceCandidate(message.candidate);
  }
}

export async function connectionRoute(peer: RTCPeerConnection): Promise<Route | null> {
  const stats = await peer.getStats();
  let pair: RTCIceCandidatePairStats | undefined;

  stats.forEach((report) => {
    if (report.type === "transport" && report.selectedCandidatePairId) {
      pair = stats.get(report.selectedCandidatePairId);
    }
  });
  if (!pair) {
    stats.forEach((report) => {
      if (report.type === "candidate-pair" && report.state === "succeeded" && (report.nominated || report.selected)) {
        pair ??= report;
      }
    });
  }
  if (!pair) return null;

  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  return local?.candidateType === "relay" || remote?.candidateType === "relay" ? "relay" : "direct";
}

export function watchConnection(
  peer: RTCPeerConnection,
  handlers: {
    onConnected: (route: Route | null) => void;
    onUnstable: () => void;
    onLost: (neverConnected: boolean) => void;
  },
): () => void {
  let connected = false;
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => handlers.onLost(true),
    CONNECT_TIMEOUT_MS,
  );

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  let iceTransport: RTCIceTransport | null = null;
  const onPairChange = () => {
    if (peer.connectionState !== "connected") return;
    connectionRoute(peer)
      .then(handlers.onConnected)
      .catch(() => {});
  };

  const onChange = () => {
    const state = peer.connectionState;
    if (state === "connected") {
      connected = true;
      clear();
      if (!iceTransport) {
        iceTransport = peer.sctp?.transport?.iceTransport ?? null;
        iceTransport?.addEventListener("selectedcandidatepairchange", onPairChange);
      }
      connectionRoute(peer)
        .then(handlers.onConnected)
        .catch(() => handlers.onConnected(null));
    } else if (state === "disconnected" && connected && timer === null) {
      timer = setTimeout(() => {
        handlers.onUnstable();
        timer = setTimeout(() => handlers.onLost(false), RECOVERY_TIMEOUT_MS);
      }, DISCONNECT_GRACE_MS);
    } else if (state === "failed") {
      clear();
      if (!connected) {
        handlers.onLost(true);
        return;
      }
      handlers.onUnstable();
      timer = setTimeout(() => handlers.onLost(false), RECOVERY_TIMEOUT_MS);
    }
  };

  peer.addEventListener("connectionstatechange", onChange);
  return () => {
    clear();
    peer.removeEventListener("connectionstatechange", onChange);
    iceTransport?.removeEventListener("selectedcandidatepairchange", onPairChange);
  };
}
