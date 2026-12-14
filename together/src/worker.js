// Moggtify Together – the lobby server (a Cloudflare Worker).
//
// GET /v1/create        WebSocket: opens a new lobby with a fresh code
// GET /v1/join/<code>   WebSocket: joins a lobby
// GET /v1/health        {"ok":true}
//
// Every lobby is one Durable Object, named after its code: it holds the
// lobby, talks to everyone in it and sleeps (hibernates) between messages,
// which keeps it inside Cloudflare's free plan.

import { DurableObject } from "cloudflare:workers";
import { apply, createRoom, join, makeCode, nextWake, normCode, publicState, setOffline, tick } from "./room.js";

const SERVICE = { ok: true, service: "moggtify-together", protocol: 1 };
const MAX_MESSAGE = 64 * 1024;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const randomCode = () => makeCode(() => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296);

// A WebSocket that only says why it can't go on (a browser can't read the
// HTTP status of a failed upgrade, but it can read this).
function refuse(code, closeCode) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.send(JSON.stringify({ type: "error", code }));
  server.close(closeCode, code);
  return new Response(null, { status: 101, webSocket: client });
}

function lobbyRequest(request, code, mode) {
  const url = new URL("https://lobby/ws");
  url.searchParams.set("code", code);
  url.searchParams.set("mode", mode);
  return new Request(url, request);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/v1/health")) return json(SERVICE);

    const upgrade = (request.headers.get("Upgrade") || "").toLowerCase() === "websocket";
    if (url.pathname === "/v1/create") {
      if (!upgrade) return json({ error: "websocket_required" }, 426);
      for (let i = 0; i < 6; i++) {
        const code = randomCode();
        const res = await env.LOBBY.get(env.LOBBY.idFromName(code)).fetch(lobbyRequest(request, code, "create"));
        if (res.status !== 409) return res; // 409: that code is taken, try another
      }
      return refuse("busy", 4503);
    }
    const m = /^\/v1\/join\/([A-Za-z0-9-]{1,16})$/.exec(url.pathname);
    if (m) {
      if (!upgrade) return json({ error: "websocket_required" }, 426);
      const code = normCode(m[1]);
      if (!code) return refuse("not_found", 4404);
      return env.LOBBY.get(env.LOBBY.idFromName(code)).fetch(lobbyRequest(request, code, "join"));
    }
    return json({ error: "not_found" }, 404);
  },
};

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.rate = new WeakMap();
    ctx.blockConcurrencyWhile(async () => { this.room = await this.load(); });
  }

  async load() {
    const got = await this.ctx.storage.get(["room", "queue", "context"]);
    const room = got.get("room");
    if (!room) return null;
    room.queue = got.get("queue") || [];
    room.context = got.get("context") || null;
    return room;
  }

  // The queue and the "next from" list are stored on their own, and only
  // written when they changed.
  async save(lists) {
    const { queue, context, ...rest } = this.room;
    const entries = { room: rest };
    if (lists) { entries.queue = queue; entries.context = context; }
    await this.ctx.storage.put(entries);
    await this.ctx.storage.setAlarm(nextWake(this.room, Date.now()));
  }

  async destroy(reason) {
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, { type: "closed", reason });
      try { ws.close(4410, reason); } catch (_) {}
    }
    this.room = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const mode = url.searchParams.get("mode");
    const code = normCode(url.searchParams.get("code"));
    if (mode === "create") {
      if (this.room) return new Response("taken", { status: 409 });
      this.room = createRoom(code, Date.now());
      await this.save(true);
    }
    if (!this.room) return refuse("not_found", 4404);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ member: "" });
    return new Response(null, { status: 101, webSocket: client });
  }

  send(ws, msg) {
    try { ws.send(typeof msg === "string" ? msg : JSON.stringify(msg)); } catch (_) {}
  }

  memberOf(ws) {
    try { return (ws.deserializeAttachment() || {}).member || ""; } catch (_) { return ""; }
  }

  broadcast(lists) {
    const data = JSON.stringify({ type: "state", state: publicState(this.room, lists) });
    for (const ws of this.ctx.getWebSockets()) if (this.memberOf(ws)) this.send(ws, data);
  }

  // A small token bucket per connection: 40 messages at once, 8 a second after.
  allow(ws) {
    const now = Date.now();
    const b = this.rate.get(ws) || { tokens: 40, at: now };
    b.tokens = Math.min(40, b.tokens + ((now - b.at) / 1000) * 8);
    b.at = now;
    this.rate.set(ws, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  async webSocketMessage(ws, data) {
    if (!this.room) { try { ws.close(4404, "not_found"); } catch (_) {} return; }
    if (typeof data !== "string" || data.length > MAX_MESSAGE) { this.send(ws, { type: "error", code: "too_big" }); return; }
    let msg;
    try { msg = JSON.parse(data); } catch (_) { this.send(ws, { type: "error", code: "bad_json" }); return; }
    if (!msg || typeof msg !== "object") return;
    const now = Date.now();

    // Clock sync: answered right away, nothing stored.
    if (msg.type === "ping") { this.send(ws, { type: "pong", t: msg.t, s: now }); return; }
    if (!this.allow(ws)) { this.send(ws, { type: "error", code: "slow_down" }); return; }

    if (msg.type === "hello") {
      const r = join(this.room, msg, now);
      if (r.error) {
        this.send(ws, { type: "error", code: r.error });
        try { ws.close(r.error === "kicked" ? 4403 : r.error === "full" ? 4409 : 4400, r.error); } catch (_) {}
        return;
      }
      const id = r.member.id;
      ws.serializeAttachment({ member: id });
      // A reconnect can leave an old connection behind: it goes.
      for (const other of this.ctx.getWebSockets()) {
        if (other !== ws && this.memberOf(other) === id) {
          try { other.serializeAttachment({ member: "" }); other.close(4000, "replaced"); } catch (_) {}
        }
      }
      await this.save(false);
      this.send(ws, { type: "welcome", you: id, protocol: SERVICE.protocol, state: publicState(this.room, true) });
      for (const other of this.ctx.getWebSockets()) {
        if (other !== ws && this.memberOf(other)) this.send(other, { type: "state", state: publicState(this.room, false) });
      }
      return;
    }

    const member = this.memberOf(ws);
    if (!member) { this.send(ws, { type: "error", code: "hello_first" }); return; }
    const r = apply(this.room, member, msg, now);
    if (r.error) { this.send(ws, { type: "error", code: r.error, for: msg.type }); return; }

    if (r.kicked) {
      for (const other of this.ctx.getWebSockets()) {
        if (this.memberOf(other) === r.kicked) {
          this.send(other, { type: "kicked" });
          try { other.serializeAttachment({ member: "" }); other.close(4403, "kicked"); } catch (_) {}
        }
      }
    }
    if (r.left) {
      try { ws.serializeAttachment({ member: "" }); ws.close(1000, "left"); } catch (_) {}
    }
    if (!this.room.members.length) { await this.destroy("empty"); return; }
    if (r.added != null) this.send(ws, { type: "added", count: r.added, dropped: r.dropped || 0 });
    if (r.changed) {
      await this.save(r.lists);
      this.broadcast(r.lists);
    }
  }

  async webSocketClose(ws) {
    try { ws.close(1000, "bye"); } catch (_) {} // finish the closing handshake
    await this.gone(ws);
  }
  async webSocketError(ws) { await this.gone(ws); }

  async gone(ws) {
    if (!this.room) return;
    const id = this.memberOf(ws);
    if (!id) return;
    try { ws.serializeAttachment({ member: "" }); } catch (_) {}
    if (this.ctx.getWebSockets().some((s) => s !== ws && this.memberOf(s) === id)) return;
    if (setOffline(this.room, id, Date.now())) {
      await this.save(false);
      this.broadcast(false);
    }
  }

  async alarm() {
    if (!this.room) return;
    const r = tick(this.room, Date.now());
    if (r.dead) { await this.destroy(this.room.members.length ? "idle" : "empty"); return; }
    if (r.changed) {
      await this.save(r.lists);
      this.broadcast(r.lists);
    } else {
      await this.ctx.storage.setAlarm(nextWake(this.room, Date.now()));
    }
  }
}
