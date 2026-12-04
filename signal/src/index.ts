import { DurableObject } from "cloudflare:workers";

const ROOM_PATH = /^\/rooms\/([A-Za-z0-9_-]{22,64})$/;

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const roomId = new URL(request.url).pathname.match(ROOM_PATH)?.[1];
    if (!roomId) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    return env.ROOMS.getByName(roomId).fetch(request);
  },
} satisfies ExportedHandler<Env>;
