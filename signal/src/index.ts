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
const TURN_CAP_GB = 700;
const TURN_FREE_GB = 1000;
const TURN_USAGE_DAYS = 31;
const TURN_USAGE_CACHE_MS = 5 * 60 * 1000;
const TURN_USAGE_RETRY_MS = 60 * 1000;
const TURN_REVOKE_BATCH = 40;
const TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys";
const TURN_USAGE_QUERY = `query TurnUsage($account: string!, $since: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      callsTurnUsageAdaptiveGroups(limit: 1, filter: { date_geq: $since }) {
        sum { egressBytes }
      }
    }
  }
}`;
const CHECK_TIMEOUT_MS = 5000;
const MAX_CHECK_LENGTH = 2048;
const RELAYED_TYPES = new Set(["description", "candidate"]);
const STATS_PATH = "/stats";
const STATS_DEFAULT_DAYS = 30;
const STATS_MAX_DAYS = 366;
const STATS_MIN_PASSWORD_LENGTH = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
const OUTCOMES = new Set(["direct", "relay", "failed", "dropped"]);
const CANDIDATE_TYPES = ["host", "srflx", "prflx", "relay"];
const PAIRS = new Set(["none", ...CANDIDATE_TYPES.flatMap((local) => CANDIDATE_TYPES.map((remote) => `${local}-${remote}`))]);
const OFFERED = new Set(
  Array.from({ length: 2 ** CANDIDATE_TYPES.length }, (_, mask) => {
    const list = CANDIDATE_TYPES.filter((_, bit) => mask & (1 << bit));
    return list.length > 0 ? list.join("+") : "none";
  }),
);
const TRANSPORTS = new Set(["udp", "tcp", "tls", "none"]);
const BROWSERS = new Set(["Chrome", "Safari", "Firefox", "Edge", "Opera", "Samsung Internet"]);
const SYSTEMS = new Set(["iPhone", "iPad", "Android", "Windows", "Mac", "ChromeOS", "Linux"]);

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
type SocketInfo = { role: Role; id: string; messages: number; counted?: boolean };
type StatsEvent = "link" | "join" | "direct" | "relay" | "failed" | "dropped";
type TurnKey = { id: string; secret: string };
type RouteDetail = {
  pair: string;
  protocol: string;
  local: string;
  remote: string;
  sender: string;
  receiver: string;
};
type IceServer = { urls: string | string[]; username?: string; credential?: string };
type CloseReason = (typeof CLOSE)[keyof typeof CLOSE];

function turnKey(env: Env): TurnKey | null {
  return env.TURN_KEY_ID && env.TURN_KEY_SECRET ? { id: env.TURN_KEY_ID, secret: env.TURN_KEY_SECRET } : null;
}

async function turnUsageGb(env: Env): Promise<number | null> {
  const { TURN_ACCOUNT_ID, TURN_ANALYTICS_TOKEN } = env;
  if (!TURN_ACCOUNT_ID || !TURN_ANALYTICS_TOKEN) return null;
  try {
    const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${TURN_ANALYTICS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: TURN_USAGE_QUERY,
        variables: { account: TURN_ACCOUNT_ID, since: utcDay(Date.now() - TURN_USAGE_DAYS * DAY_MS) },
      }),
      signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json<{
      data?: { viewer?: { accounts?: { callsTurnUsageAdaptiveGroups?: { sum?: { egressBytes?: unknown } }[] }[] } };
      errors?: unknown;
    }>();
    if (Array.isArray(data.errors) && data.errors.length > 0) return null;
    const accounts = data.data?.viewer?.accounts;
    const groups = accounts?.length === 1 ? accounts[0].callsTurnUsageAdaptiveGroups : undefined;
    if (!Array.isArray(groups)) return null;
    const bytes = groups.reduce((sum, group) => sum + Number(group.sum?.egressBytes ?? 0), 0);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes / 1e9 : null;
  } catch {
    return null;
  }
}

let turnUsage: { usedGb: number | null; checked: number } | null = null;

async function checkTurnUsage(env: Env): Promise<number | null> {
  const usedGb = await turnUsageGb(env);
  turnUsage = { usedGb, checked: Date.now() };
  return usedGb;
}

async function turnAllowed(env: Env): Promise<boolean> {
  const maxAge = turnUsage?.usedGb === null ? TURN_USAGE_RETRY_MS : TURN_USAGE_CACHE_MS;
  const usedGb = turnUsage && Date.now() - turnUsage.checked < maxAge ? turnUsage.usedGb : await checkTurnUsage(env);
  return usedGb !== null && usedGb < TURN_CAP_GB;
}

async function revokeTurn(key: TurnKey, username: string): Promise<boolean> {
  try {
    const response = await fetch(`${TURN_API}/${key.id}/credentials/${encodeURIComponent(username)}/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.secret}` },
      signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
    });
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}

async function enforceTurnCap(env: Env): Promise<void> {
  const key = turnKey(env);
  if (!key) return;
  await ensureTables(env.STATS);
  await env.STATS.prepare("DELETE FROM turn_credentials WHERE expires <= ?1").bind(Date.now()).run();
  const usedGb = await checkTurnUsage(env);
  if (usedGb === null || usedGb < TURN_CAP_GB) return;
  const { results } = await env.STATS.prepare("SELECT username FROM turn_credentials LIMIT ?1")
    .bind(TURN_REVOKE_BATCH)
    .all<{ username: string }>();
  for (const { username } of results) {
    if (await revokeTurn(key, username)) {
      await env.STATS.prepare("DELETE FROM turn_credentials WHERE username = ?1").bind(username).run();
    }
  }
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

let tables: Promise<unknown> | null = null;

function ensureTables(db: D1Database): Promise<unknown> {
  tables ??= db
    .batch([
      db.prepare(
        "CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, event TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, event)) WITHOUT ROWID",
      ),
      db.prepare(
        "CREATE TABLE IF NOT EXISTS turn_credentials (username TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID",
      ),
      db.prepare(
        "CREATE TABLE IF NOT EXISTS routes (day TEXT NOT NULL, event TEXT NOT NULL, pair TEXT NOT NULL, protocol TEXT NOT NULL, local TEXT NOT NULL, remote TEXT NOT NULL, sender TEXT NOT NULL, receiver TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, event, pair, protocol, local, remote, sender, receiver)) WITHOUT ROWID",
      ),
    ])
    .catch((error: unknown) => {
      tables = null;
      throw error;
    });
  return tables;
}

function deviceLabel(value: unknown): string {
  if (typeof value !== "object" || value === null) return "unknown";
  const { browser, os } = value as Record<string, unknown>;
  const name = typeof browser === "string" && BROWSERS.has(browser) ? browser : null;
  const system = typeof os === "string" && SYSTEMS.has(os) ? os : null;
  if (name && system) return `${name} on ${system}`;
  return name ?? system ?? "unknown";
}

function routeDetail(value: unknown): RouteDetail | null {
  if (typeof value !== "object" || value === null) return null;
  const { pair, protocol, local, remote, sender, receiver } = value as Record<string, unknown>;
  if (typeof pair !== "string" || !PAIRS.has(pair)) return null;
  if (typeof protocol !== "string" || !TRANSPORTS.has(protocol)) return null;
  if (typeof local !== "string" || !OFFERED.has(local)) return null;
  if (typeof remote !== "string" || !OFFERED.has(remote)) return null;
  return { pair, protocol, local, remote, sender: deviceLabel(sender), receiver: deviceLabel(receiver) };
}

function recordRoute(db: D1Database, event: StatsEvent, detail: RouteDetail): Promise<unknown> {
  return ensureTables(db)
    .then(() =>
      db
        .prepare(
          "INSERT INTO routes (day, event, pair, protocol, local, remote, sender, receiver, count) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1) ON CONFLICT (day, event, pair, protocol, local, remote, sender, receiver) DO UPDATE SET count = count + 1",
        )
        .bind(utcDay(Date.now()), event, detail.pair, detail.protocol, detail.local, detail.remote, detail.sender, detail.receiver)
        .run(),
    )
    .catch(() => null);
}

function record(db: D1Database, event: StatsEvent): Promise<unknown> {
  return ensureTables(db)
    .then(() =>
      db
        .prepare(
          "INSERT INTO daily (day, event, count) VALUES (?1, ?2, 1) ON CONFLICT (day, event) DO UPDATE SET count = count + 1",
        )
        .bind(utcDay(Date.now()), event)
        .run(),
    )
    .catch(() => null);
}

async function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

async function hasStatsPassword(header: string | null, password: string | undefined): Promise<boolean> {
  if (!password || password.length < STATS_MIN_PASSWORD_LENGTH || !header?.startsWith("Bearer ")) return false;
  const [given, expected] = await Promise.all([digest(header.slice("Bearer ".length)), digest(password)]);
  return crypto.subtle.timingSafeEqual(given, expected);
}

async function serveStats(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin !== null && !isAllowedOrigin(origin, env.ALLOWED_ORIGINS)) {
    return new Response("Forbidden", { status: 403 });
  }
  const headers: Record<string, string> = { "Cache-Control": "no-store", Vary: "Origin" };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...headers,
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "Authorization",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers });

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await env.STATS_LIMITER.limit({ key: ip });
  if (!success) return new Response("Too many requests", { status: 429, headers });
  if (!(await hasStatsPassword(request.headers.get("Authorization"), env.STATS_PASSWORD))) {
    return new Response("Unauthorized", { status: 401, headers });
  }

  const requested = Math.floor(Number(new URL(request.url).searchParams.get("days") ?? NaN));
  const days = Number.isFinite(requested)
    ? Math.min(Math.max(requested, 1), STATS_MAX_DAYS)
    : STATS_DEFAULT_DAYS;
  const now = Date.now();
  const since = utcDay(now - (days - 1) * DAY_MS);
  const [rows, routes, usedGb] = await Promise.all([
    ensureTables(env.STATS)
      .then(() =>
        env.STATS.prepare("SELECT day, event, count FROM daily WHERE day >= ?1 ORDER BY day")
          .bind(since)
          .all<{ day: string; event: string; count: number }>(),
      )
      .then(({ results }) => results)
      .catch(() => null),
    ensureTables(env.STATS)
      .then(() =>
        env.STATS.prepare(
          "SELECT day, event, pair, protocol, local, remote, sender, receiver, count FROM routes WHERE day >= ?1 ORDER BY day LIMIT 2000",
        )
          .bind(since)
          .all<RouteDetail & { day: string; event: string; count: number }>(),
      )
      .then(({ results }) => results)
      .catch(() => []),
    turnKey(env) ? checkTurnUsage(env) : null,
  ]);
  if (!rows) return new Response("Stats unavailable", { status: 503, headers });
  const turn = usedGb === null ? null : { usedGb, capGb: TURN_CAP_GB, freeGb: TURN_FREE_GB, days: TURN_USAGE_DAYS };
  return Response.json({ since, today: utcDay(now), rows, routes, turn }, { headers });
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

function forBrowsers(server: IceServer): IceServer {
  const urls = typeof server.urls === "string" ? [server.urls] : server.urls;
  return {
    ...server,
    urls: urls.filter((url) => !/:53(\?|$)/.test(url) && !(url.startsWith("turns:") && url.includes("transport=udp"))),
  };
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
        this.count("link");
      }
      for (const previous of this.sockets("sender")) previous.close(...CLOSE.replaced);
    } else {
      if (!senderKey) return rejectSocket(CLOSE.expired);
      if (this.sockets("receiver").length >= MAX_RECEIVERS) return rejectSocket(CLOSE.full);
    }

    const id = role === "sender" ? "sender" : crypto.randomUUID();
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, id, messages: 0 } satisfies SocketInfo);
    this.ctx.waitUntil(this.welcome(server, role, id));
    if (role === "receiver") this.count("join");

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
    if (info.role === "sender" && parsed.type === "stats") {
      this.countOutcome(parsed.to, parsed.event, parsed.detail);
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
    this.turnRequest ??= this.fetchTurn().finally(() => {
      this.turnRequest = null;
    });
    return this.turnRequest;
  }

  private async fetchTurn(): Promise<IceServer[]> {
    const key = turnKey(this.env);
    if (!key || !(await turnAllowed(this.env))) return [];
    try {
      const response = await fetch(`${TURN_API}/${key.id}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      });
      if (!response.ok) return [];
      const data = await response.json<{ iceServers?: unknown }>();
      const servers = Array.isArray(data.iceServers)
        ? data.iceServers.filter(isIceServer).map(forBrowsers).filter((server) => server.urls.length > 0)
        : [];
      const expires = Date.now() + TURN_TTL_SECONDS * 1000;
      const usernames = [...new Set(servers.flatMap((server) => server.username ?? []))];
      try {
        await ensureTables(this.env.STATS);
        await this.env.STATS.batch(
          usernames.map((username) =>
            this.env.STATS.prepare("INSERT OR REPLACE INTO turn_credentials (username, expires) VALUES (?1, ?2)").bind(
              username,
              expires,
            ),
          ),
        );
      } catch {
        await Promise.all(usernames.map((username) => revokeTurn(key, username)));
        return [];
      }
      this.turn = { servers, expires };
      return servers;
    } catch {
      return [];
    }
  }

  private count(event: StatsEvent) {
    this.ctx.waitUntil(record(this.env.STATS, event));
  }

  private countOutcome(to: unknown, event: unknown, detail: unknown) {
    if (typeof event !== "string" || !OUTCOMES.has(event)) return;
    const target = this.receiver(to);
    const info = target && this.info(target);
    if (!target || !info || info.counted) return;
    target.serializeAttachment({ ...info, counted: true } satisfies SocketInfo);
    this.count(event as StatsEvent);
    const route = routeDetail(detail);
    if (route) this.ctx.waitUntil(recordRoute(this.env.STATS, event as StatsEvent, route));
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
    if (url.pathname === STATS_PATH) return serveStats(request, env);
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

    return env.ROOMS.getByName(roomId).fetch(request);
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(enforceTurnCap(env));
  },
} satisfies ExportedHandler<Env>;
