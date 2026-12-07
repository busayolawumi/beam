import { DurableObject } from "cloudflare:workers";

const ROOM_PATH = /^\/rooms\/([A-Za-z0-9_-]{22,64})$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const MAX_MESSAGE_LENGTH = 16 * 1024;
const MAX_RECEIVERS = 5;
const MESSAGE_LIMITS = { sender: 2000, receiver: 300 } as const;
const SENDER_GRACE_MS = 60_000;
const TURN_TTL_SECONDS = 12 * 60 * 60;
const TURN_MIN_REMAINING_MS = 10 * 60 * 60 * 1000;
const TURN_TIMEOUT_MS = 4000;
const TURN_BUDGET_SHARE = 0.8;
const TURN_USAGE_CACHE_MS = 5 * 60 * 1000;
const TURN_REGION_HEADER = "Beam-Turn-Region";
const CHECK_TIMEOUT_MS = 5000;
const MAX_CHECK_LENGTH = 2048;
const TURN_REGIONS = [
  { slug: "us-west", lat: 45.51, lon: -122.55 },
  { slug: "eu-central", lat: 49.01, lon: 8.4 },
];
const RELAYED_TYPES = new Set(["description", "candidate"]);

const CLOSE = {
  replaced: [4000, "Replaced by a newer connection"],
  checkFailed: [4401, "Browser check failed"],
  turnedAway: [4403, "Turned away by the sender"],
  expired: [4404, "Room not found"],
  senderTaken: [4409, "Room already has a sender"],
  senderLeft: [4410, "Sender left"],
  tooManyMessages: [4413, "Too many messages"],
  rateLimited: [4429, "Too many requests"],
  full: [4503, "Room is full"],
} as const;

type Role = "sender" | "receiver";
type SocketInfo = { role: Role; id: string; messages: number; region?: string | null };
type IceServer = { urls: string | string[]; username?: string; credential?: string };
type CloseReason = (typeof CLOSE)[keyof typeof CLOSE];

function nearestTurnRegion(cf: IncomingRequestCfProperties | undefined): string | null {
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  if (!cf?.latitude || !cf?.longitude || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const distance = (region: (typeof TURN_REGIONS)[number]) => {
    const toRad = Math.PI / 180;
    const dLat = (region.lat - lat) * toRad;
    const dLon = (region.lon - lon) * toRad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat * toRad) * Math.cos(region.lat * toRad) * Math.sin(dLon / 2) ** 2;
    return Math.asin(Math.sqrt(a));
  };
  return TURN_REGIONS.reduce((best, region) => (distance(region) < distance(best) ? region : best)).slug;
}

let turnUsage: { overBudget: boolean; checked: number } | null = null;

async function turnOverBudget(token: string): Promise<boolean> {
  if (turnUsage && Date.now() - turnUsage.checked < TURN_USAGE_CACHE_MS) return turnUsage.overBudget;
  try {
    const response = await fetch("https://turnix.io/api/v1/usage/current", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const data = await response.json<Record<string, unknown>>();
    const used = Number(data.current_period_usage_gb);
    const limit = Number(data.limit_before_overage_gb ?? data.limit_before_avarage_gb);
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return false;
    turnUsage = { overBudget: used >= limit * TURN_BUDGET_SHARE, checked: Date.now() };
    return turnUsage.overBudget;
  } catch {
    return false;
  }
}

async function passesCheck(token: string | null, secret: string | undefined): Promise<boolean> {
  if (!secret || !token || token.length > MAX_CHECK_LENGTH) return false;
  try {
    const body = new FormData();
    body.append("secret", secret);
    body.append("response", token);
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const result = await response.json<{ success?: unknown }>();
    return result.success === true;
  } catch {
    return false;
  }
}

function withoutDtls(server: IceServer): IceServer {
  const urls = typeof server.urls === "string" ? [server.urls] : server.urls;
  return { ...server, urls: urls.filter((url) => !(url.startsWith("turns:") && url.includes("transport=udp"))) };
}

function isRole(value: string | null): value is Role {
  return value === "sender" || value === "receiver";
}

function isIceServer(value: unknown): value is IceServer {
  if (typeof value !== "object" || value === null) return false;
  const { urls } = value as { urls?: unknown };
  return typeof urls === "string" || (Array.isArray(urls) && urls.every((url) => typeof url === "string"));
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function rejectSocket([code, reason]: CloseReason): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

function isAllowedOrigin(origin: string | null, allowed: string): boolean {
  if (!origin) return false;
  return allowed.split(",").some((entry) => {
    const pattern = entry
      .trim()
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("[a-z0-9-]+");
    return pattern !== "" && new RegExp(`^${pattern}$`).test(origin);
  });
}

export class Room extends DurableObject<Env> {
  private turn: { servers: IceServer[]; expires: number } | null = null;
  private turnRequest: Promise<IceServer[]> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    if (!isRole(role)) return new Response("Unknown role", { status: 400 });

    const senderKey = await this.ctx.storage.get<string>("senderKey");

    if (role === "sender") {
      const token = url.searchParams.get("token") ?? "";
      if (!TOKEN_PATTERN.test(token)) return new Response("Missing token", { status: 400 });
      const key = await sha256(token);
      if (senderKey && senderKey !== key) return rejectSocket(CLOSE.senderTaken);
      if (!senderKey) {
        if (!(await passesCheck(url.searchParams.get("check"), this.env.TURNSTILE_SECRET))) {
          return rejectSocket(CLOSE.checkFailed);
        }
        await this.ctx.storage.put("senderKey", key);
      }
      for (const previous of this.sockets("sender")) previous.close(...CLOSE.replaced);
    } else {
      if (!senderKey) return rejectSocket(CLOSE.expired);
      if (this.sockets("receiver").length >= MAX_RECEIVERS) return rejectSocket(CLOSE.full);
    }

    const id = role === "sender" ? "sender" : crypto.randomUUID();
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    const region = request.headers.get(TURN_REGION_HEADER);
    server.serializeAttachment({ role, id, messages: 0, region } satisfies SocketInfo);
    this.ctx.waitUntil(this.welcome(server, role, id));

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const info = this.info(ws);
    if (!info) return;
    if (info.messages >= MESSAGE_LIMITS[info.role]) {
      ws.close(...CLOSE.tooManyMessages);
      return;
    }
    info.messages++;
    ws.serializeAttachment(info);

    if (typeof message !== "string" || message.length > MAX_MESSAGE_LENGTH) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof parsed?.type !== "string") return;

    if (info.role === "sender" && parsed.type === "kick") {
      this.receiver(parsed.to)?.close(...CLOSE.turnedAway);
      return;
    }
    if (!RELAYED_TYPES.has(parsed.type)) return;

    if (info.role === "sender") {
      const target = this.receiver(parsed.to);
      target?.send(JSON.stringify({ ...parsed, from: "sender" }));
    } else {
      const relayed = JSON.stringify({ ...parsed, to: undefined, from: info.id });
      for (const sender of this.sockets("sender")) sender.send(relayed);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const info = this.info(ws);
    if (!info) return;

    if (info.role === "receiver") {
      this.broadcast("sender", { type: "peer-left", peer: info.id });
      return;
    }
    if (this.sockets("sender").some((socket) => socket !== ws)) return;
    this.broadcast("receiver", { type: "sender-offline" });
    await this.ctx.storage.setAlarm(Date.now() + SENDER_GRACE_MS);
  }

  async alarm() {
    if (this.sockets("sender").length > 0) return;
    for (const receiver of this.sockets("receiver")) receiver.close(...CLOSE.senderLeft);
    await this.ctx.storage.deleteAll();
  }

  private async welcome(ws: WebSocket, role: Role, id: string) {
    if (role === "sender") {
      const iceServers = this.sockets("receiver").length > 0 ? await this.iceServers() : [];
      if (ws.readyState !== WebSocket.OPEN) return;
      const receivers = this.sockets("receiver").map((socket) => this.info(socket)?.id);
      ws.send(JSON.stringify({ type: "welcome", iceServers, receivers }));
      this.broadcast("receiver", { type: "sender-online", iceServers });
    } else {
      const senderOnline = this.sockets("sender").length > 0;
      const iceServers = senderOnline ? await this.iceServers() : [];
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "welcome", id, iceServers, senderOnline }));
      this.broadcast("sender", { type: "peer-joined", peer: id, iceServers });
    }
  }

  private iceServers(): Promise<IceServer[]> {
    if (this.turn && this.turn.expires - Date.now() > TURN_MIN_REMAINING_MS) {
      return Promise.resolve(this.turn.servers);
    }
    const sender = this.sockets("sender")[0];
    const region = (sender && this.info(sender)?.region) ?? null;
    this.turnRequest ??= this.fetchTurn(region).finally(() => {
      this.turnRequest = null;
    });
    return this.turnRequest;
  }

  private async fetchTurn(region: string | null): Promise<IceServer[]> {
    const { TURNIX_API_TOKEN } = this.env;
    if (!TURNIX_API_TOKEN || (await turnOverBudget(TURNIX_API_TOKEN))) return [];
    try {
      const response = await fetch("https://turnix.io/api/v1/credentials/ice", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TURNIX_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS, ...(region && { preferred_region: region }) }),
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      });
      if (!response.ok) return [];
      const data = await response.json<{ iceServers?: unknown; expiresAt?: unknown }>();
      const servers = Array.isArray(data.iceServers)
        ? data.iceServers.filter(isIceServer).map(withoutDtls).filter((server) => server.urls.length > 0)
        : [];
      const expiresAt = typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : NaN;
      this.turn = { servers, expires: Number.isNaN(expiresAt) ? Date.now() + TURN_TTL_SECONDS * 1000 : expiresAt };
      return servers;
    } catch {
      return [];
    }
  }

  private broadcast(role: Role, message: object) {
    const text = JSON.stringify(message);
    for (const socket of this.sockets(role)) socket.send(text);
  }

  private info(ws: WebSocket): SocketInfo | null {
    const info = ws.deserializeAttachment() as SocketInfo | null;
    return info && isRole(info.role) ? info : null;
  }

  private receiver(id: unknown): WebSocket | undefined {
    return this.sockets("receiver").find((socket) => this.info(socket)?.id === id);
  }

  private sockets(role: Role): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((socket) => socket.readyState === WebSocket.OPEN);
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const roomId = url.pathname.match(ROOM_PATH)?.[1];
    if (!roomId) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (!isAllowedOrigin(request.headers.get("Origin"), env.ALLOWED_ORIGINS)) {
      return new Response("Forbidden", { status: 403 });
    }

    const role = url.searchParams.get("role");
    const limiter = role === "sender" ? env.CREATE_LIMITER : env.JOIN_LIMITER;
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await limiter.limit({ key: ip });
    if (!success) return rejectSocket(CLOSE.rateLimited);

    const forwarded = new Request(request);
    forwarded.headers.delete(TURN_REGION_HEADER);
    const region = nearestTurnRegion(request.cf);
    if (region) forwarded.headers.set(TURN_REGION_HEADER, region);
    return env.ROOMS.getByName(roomId).fetch(forwarded);
  },
} satisfies ExportedHandler<Env>;
