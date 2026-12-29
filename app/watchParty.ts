import { getSessionToken } from "./community";
/**
 * WCinema Watch Party client SDK.
 * Pure synchronization engine (REST + WebSocket + NTP clock offset).
 * Ready to attach to CinemaPlayer.tsx once the UI is finalized.
 */

export type PartyFilm = {
  id: string;
  title: string;
  original?: string;
  year?: number;
  serial?: boolean;
  season?: number;
  episode?: number;
  translation?: string;
};

export type PartyState = {
  playing: boolean;
  position: number;
  updatedAt: number;
  playbackRate: number;
  version: number;
  computedPosition?: number;
};

export type PartyParticipant = {
  id: string;
  name: string;
  username?: string | null;
  isHost: boolean;
  joinedAt: number;
};

export type PartyChatMessage = {
  id: string;
  clientId: string;
  name: string;
  username?: string | null;
  text: string;
  at: number;
  edited?: boolean;
};

export type PartySnapshot = {
  type: "snapshot";
  code: string;
  serverTime: number;
  hostOnly: boolean;
  hostId: string | null;
  film: PartyFilm;
  state: PartyState;
  participants: PartyParticipant[];
  chat: PartyChatMessage[];
};

export type PartyStateEvent = {
  type: "state";
  event: "play" | "pause" | "seek" | "rate" | "change_film";
  by: { id: string; name: string; username?: string | null };
  serverTime: number;
  film: PartyFilm;
  state: PartyState;
};

export type PartyStatus = "idle" | "connecting" | "connected" | "reconnecting" | "closed";

export type PartyHandlers = {
  onStatus?: (status: PartyStatus) => void;
  onSnapshot?: (snapshot: PartySnapshot) => void;
  onState?: (event: PartyStateEvent) => void;
  onParticipants?: (participants: PartyParticipant[], hostId: string | null) => void;
  onChat?: (message: PartyChatMessage) => void;
  onChatHistory?: (messages: PartyChatMessage[]) => void;
  onClosed?: () => void;
  onError?: (detail: string) => void;
};

function partyHttpBase(): string {
  if (typeof window === "undefined") return "/player-api/api/party";
  return ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "http://127.0.0.1:8000/api/party"
    : "/player-api/api/party";
}

function partyWsBase(): string {
  if (typeof window === "undefined") return "ws://127.0.0.1:8000/api/party";
  if (["localhost", "127.0.0.1"].includes(window.location.hostname)) {
    return "ws://127.0.0.1:8000/api/party";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/player-api/api/party`;
}

export async function createPartyRoom(
  film: PartyFilm,
  options: { hostOnly?: boolean; position?: number } = {},
): Promise<{
  code: string;
  hostToken: string;
  hostOnly: boolean;
  film: PartyFilm;
  state: PartyState;
  serverTime: number;
}> {
  const res = await fetch(`${partyHttpBase()}/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      film,
      hostOnly: Boolean(options.hostOnly),
      position: Math.max(0, options.position || 0),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.detail || "Не удалось создать комнату");
  return data;
}

export async function getPartyRoom(code: string): Promise<PartySnapshot> {
  const res = await fetch(`${partyHttpBase()}/rooms/${encodeURIComponent(code.trim().toUpperCase())}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.detail || "Комната не найдена");
  return data as PartySnapshot;
}

export async function closePartyRoom(code: string, hostToken: string): Promise<void> {
  const res = await fetch(
    `${partyHttpBase()}/rooms/${encodeURIComponent(code)}?hostToken=${encodeURIComponent(hostToken)}`,
    { method: "DELETE" },
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.detail || "Не удалось закрыть комнату");
  }
}

export class WatchPartyClient {
  private ws: WebSocket | null = null;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private manualClose = false;
  private clockOffsetSec = 0; // serverTime - localTime
  private lastVersion = 0;

  constructor(
    private readonly code: string,
    private readonly identity: {
      clientId: string;
      name: string;
      username?: string;
      hostToken?: string;
    },
    private readonly handlers: PartyHandlers = {},
  ) {}

  connect(): void {
    this.manualClose = false;
    this.openSocket("connecting");
  }

  disconnect(): void {
    this.manualClose = true;
    this.stopTimers();
    if (this.ws) {
      try {
        this.ws.close(1000);
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
    this.handlers.onStatus?.("closed");
  }

  /**
   * Estimate live playback position in seconds using the server clock offset.
   */
  computeExpectedPosition(state: PartyState): number {
    if (!state.playing) return Math.max(0, state.position);
    const serverNow = Date.now() / 1000 + this.clockOffsetSec;
    const elapsed = Math.max(0, serverNow - state.updatedAt);
    return Math.max(0, state.position + elapsed * (state.playbackRate || 1));
  }

  /**
   * Sync an HTMLVideoElement gently: only seek when drift exceeds thresholdSec.
   */
  applyStateToVideo(video: HTMLVideoElement, state: PartyState, thresholdSec = 1.2): void {
    const expected = this.computeExpectedPosition(state);
    if (Number.isFinite(video.duration) && expected <= video.duration) {
      if (Math.abs(video.currentTime - expected) > thresholdSec) {
        video.currentTime = expected;
      }
    }
    if (Math.abs(video.playbackRate - (state.playbackRate || 1)) > 0.01) {
      video.playbackRate = state.playbackRate || 1;
    }
    if (state.playing && video.paused) {
      video.play().catch(() => {});
    } else if (!state.playing && !video.paused) {
      video.pause();
    }
  }

  play(position?: number): void {
    this.send({ type: "play", position });
  }

  pause(position?: number): void {
    this.send({ type: "pause", position });
  }

  seek(position: number): void {
    this.send({ type: "seek", position });
  }

  setRate(playbackRate: number): void {
    this.send({ type: "rate", playbackRate });
  }

  changeFilm(film: PartyFilm, position = 0): void {
    this.send({ type: "change_film", film, position });
  }

  sendChat(text: string): void {
    this.send({ type: "chat", text });
  }

  requestSync(): void {
    this.send({ type: "sync_request" });
  }

  private send(payload: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ ...payload, sessionToken: getSessionToken() }));
    }
  }

  private openSocket(status: PartyStatus): void {
    this.handlers.onStatus?.(status);
    const params = new URLSearchParams({
      clientId: this.identity.clientId,
      name: "Гость",
    });

    if (this.identity.hostToken) params.set("hostToken", this.identity.hostToken);

    const url = `${partyWsBase()}/ws/${encodeURIComponent(this.code.toUpperCase())}?${params}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.handlers.onStatus?.("connected");
      this.send({ type: "auth" });
      this.sendPing();
      this.pingTimer = window.setInterval(() => this.sendPing(), 15000);
    };

    ws.onmessage = (event) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (data.type === "pong" && typeof data.clientTs === "number" && typeof data.serverTs === "number") {
        const nowSec = Date.now() / 1000;
        const rtt = Math.max(0, nowSec - data.clientTs);
        this.clockOffsetSec = data.serverTs + rtt / 2 - nowSec;
        return;
      }
      if (data.type === "snapshot") {
        const snap = data as unknown as PartySnapshot;
        this.clockOffsetSec = snap.serverTime - Date.now() / 1000;
        this.lastVersion = Math.max(this.lastVersion, snap.state.version || 0);
        this.handlers.onSnapshot?.(snap);
        return;
      }
      if (data.type === "state") {
        const st = data as unknown as PartyStateEvent;
        if ((st.state.version || 0) < this.lastVersion) return;
        this.lastVersion = st.state.version || this.lastVersion;
        this.handlers.onState?.(st);
        return;
      }
      if (data.type === "participants") {
        this.handlers.onParticipants?.(
          (data.participants as PartyParticipant[]) || [],
          (data.hostId as string | null) ?? null,
        );
        return;
      }
      if (data.type === "chat_history") {
        this.handlers.onChatHistory?.((data.messages || []) as PartyChatMessage[]);
        return;
      }
      if (data.type === "chat" && data.message) {
        this.handlers.onChat?.(data.message as PartyChatMessage);
        return;
      }
      if (data.type === "room_closed") {
        this.manualClose = true;
        this.handlers.onClosed?.();
        this.disconnect();
        return;
      }
      if (data.type === "error" && typeof data.detail === "string") {
        this.handlers.onError?.(data.detail);
      }
    };

    ws.onclose = (event) => {
      if (event.code === 4401 || event.code === 4403) {
        this.manualClose = true;
        this.handlers.onError?.("Доступ закрыт. Проверь вход или обратись к администратору.");
      }
      this.stopTimers();
      if (this.manualClose) {
        this.handlers.onStatus?.("closed");
        return;
      }
      this.handlers.onStatus?.("reconnecting");
      this.reconnectTimer = window.setTimeout(() => this.openSocket("reconnecting"), 2000);
    };
  }

  private sendPing(): void {
    this.send({ type: "ping", clientTs: Date.now() / 1000 });
  }

  private stopTimers(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
