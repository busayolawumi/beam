import type { IncomingSignal, OutgoingSignal } from "./signal";

const PUBLIC_STUN: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

const CONNECT_TIMEOUT_MS = 25_000;
const DISCONNECT_GRACE_MS = 5000;
const RECOVERY_TIMEOUT_MS = 20_000;

export type Route = "direct" | "relay";

export const CANDIDATE_TYPES = ["host", "srflx", "prflx", "relay"] as const;
export const TRANSPORTS = ["udp", "tcp", "tls", "none"] as const;

type CandidateType = (typeof CANDIDATE_TYPES)[number];

export type ConnectionDetail = {
  pair: string;
  protocol: (typeof TRANSPORTS)[number];
  local: string;
  remote: string;
};

type Offered = { local: Set<CandidateType>; remote: Set<CandidateType> };

const offered = new WeakMap<RTCPeerConnection, Offered>();

function offeredBy(peer: RTCPeerConnection): Offered {
  let entry = offered.get(peer);
  if (!entry) {
    entry = { local: new Set(), remote: new Set() };
    offered.set(peer, entry);
  }
  return entry;
}

function candidateType(value: unknown): CandidateType | null {
  return CANDIDATE_TYPES.find((type) => type === value) ?? null;
}

function typeOf(candidate: string | undefined): CandidateType | null {
  return candidateType(candidate?.match(/ typ (\w+)/)?.[1]);
}

function listOf(types: Set<CandidateType>): string {
  const list = CANDIDATE_TYPES.filter((type) => types.has(type));
  return list.length > 0 ? list.join("+") : "none";
}

type Send = (message: OutgoingSignal) => void;

export function routeOverride(): Route | null {
  const params = new URLSearchParams(location.search);
  if (params.has("relay")) return "relay";
  if (params.has("direct")) return "direct";
  return null;
}

export function createPeerConnection(
  iceServers: RTCIceServer[],
  connection: string,
  send: Send,
): RTCPeerConnection {
  const override = routeOverride();
  const peer = new RTCPeerConnection({
    iceServers: [...PUBLIC_STUN, ...(override === "direct" ? [] : iceServers)],
    iceTransportPolicy: override === "relay" ? "relay" : "all",
  });
  peer.addEventListener("icecandidate", ({ candidate }) => {
    if (!candidate) return;
    const type = typeOf(candidate.candidate);
    if (type) offeredBy(peer).local.add(type);
    send({ type: "candidate", candidate: candidate.toJSON(), connection });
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
    const type = typeOf(message.candidate.candidate);
    if (type) offeredBy(peer).remote.add(type);
    await peer.addIceCandidate(message.candidate);
  }
}

type CandidateStats = { candidateType?: string; protocol?: string; relayProtocol?: string };
type Selected = { local?: CandidateStats; remote?: CandidateStats };

function routeOf({ local, remote }: Selected): Route {
  return local?.candidateType === "relay" || remote?.candidateType === "relay" ? "relay" : "direct";
}

export async function connectionRoute(peer: RTCPeerConnection): Promise<Route | null> {
  const selected = await selectedCandidates(peer);
  return selected && routeOf(selected);
}

export async function describeConnection(
  peer: RTCPeerConnection,
): Promise<{ route: Route | null; detail: ConnectionDetail }> {
  const { local, remote } = offeredBy(peer);
  const detail: ConnectionDetail = { pair: "none", protocol: "none", local: listOf(local), remote: listOf(remote) };
  if (peer.connectionState === "closed") return { route: null, detail };
  const selected = await selectedCandidates(peer).catch(() => null);
  if (!selected) return { route: null, detail };

  const localType = candidateType(selected.local?.candidateType);
  const remoteType = candidateType(selected.remote?.candidateType);
  if (localType && remoteType) detail.pair = `${localType}-${remoteType}`;
  const protocol = localType === "relay" ? selected.local?.relayProtocol : selected.local?.protocol;
  detail.protocol = TRANSPORTS.find((name) => name === protocol) ?? "none";
  return { route: routeOf(selected), detail };
}

async function selectedCandidates(peer: RTCPeerConnection): Promise<Selected | null> {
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
  return { local: stats.get(pair.localCandidateId), remote: stats.get(pair.remoteCandidateId) };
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
