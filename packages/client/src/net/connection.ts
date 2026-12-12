// WebSocket connection to the authoritative server. Owner: lead. CONTRACT for world/ and ui/.
import { DEFAULT_SERVER_PORT, PROTOCOL_VERSION, encode, type ClientMessage, type ServerMessage } from '@ahoy/shared';
import type { Store } from '../state/store';

const TOKEN_KEY = 'ahoy.token';
const NAME_KEY = 'ahoy.name';

function safeGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

export function serverUrl(): string {
  const q = new URLSearchParams(location.search).get('server');
  if (q) return q;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // Dev (Vite on :5173): game server runs separately on DEFAULT_SERVER_PORT.
  if (import.meta.env.DEV) return `${proto}://${location.hostname}:${DEFAULT_SERVER_PORT}`;
  // Split hosting (static client on e.g. Vercel, game server on e.g. Railway): set VITE_SERVER_URL
  // at build time to the server's WebSocket URL, e.g. wss://ahoy-server.up.railway.app/ws.
  const configured = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim();
  if (configured) return configured;
  // Default: the game server serves the built client, so connect to the same origin (path /ws).
  return `${proto}://${location.host}/ws`;
}

export class Connection {
  private ws: WebSocket | null = null;
  private retry = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  constructor(private store: Store) {}

  get playerName(): string { return safeGet(NAME_KEY) ?? ''; }

  connect(): void {
    this.store.setStatus('connecting');
    const ws = new WebSocket(serverUrl());
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      let name = safeGet(NAME_KEY);
      if (!name) { name = `Pirate${Math.floor(Math.random() * 9000 + 1000)}`; safeSet(NAME_KEY, name); }
      this.send({ t: 'hello', v: PROTOCOL_VERSION, name, token: safeGet(TOKEN_KEY) ?? undefined });
      // Round-trip time for local prediction (store.rttMs; e.g. world/helm-predict.ts).
      if (this.pinger) clearInterval(this.pinger);
      const ping = () => this.send({ t: 'ping', now: performance.now() });
      ping();
      this.pinger = setInterval(ping, 2000);
    };
    ws.onmessage = (ev) => {
      let msg: ServerMessage;
      try { msg = JSON.parse(ev.data as string); } catch { return; }
      if (msg.t === 'welcome') safeSet(TOKEN_KEY, msg.token);
      this.store.handle(msg);
    };
    ws.onclose = () => {
      if (this.pinger) { clearInterval(this.pinger); this.pinger = null; }
      this.store.setStatus('disconnected');
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  /** Change the display name; takes effect on next hello (reconnect). */
  setName(name: string): void {
    safeSet(NAME_KEY, name);
    this.ws?.close();
  }

  /** Forget this device's guest/account token and start fresh as a new guest. */
  logout(): void {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
    this.ws?.close();
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }
}
