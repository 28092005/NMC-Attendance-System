import type { FastifyInstance } from 'fastify';
import { CHANNELS, subscribeEvents } from '../db/redis.js';
import { verifyAccessToken } from '../utils/crypto.js';
import { loadUserAccess } from '../plugins/auth.js';

interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'message', cb: (data: { toString(): string }) => void): void;
}

interface ConnectedClient {
  socket: SocketLike;
  tenantId: string | null;
  isSuperAdmin: boolean;
  userId: string;
}

const clients = new Set<ConnectedClient>();

export function registerWebSocketHub(app: FastifyInstance): void {
  subscribeEvents((channel, rawMessage) => {
    let parsed: { tenantId?: string; institutionId?: string; [k: string]: unknown } = {};
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      return;
    }

    const envelope = JSON.stringify({
      type: channel.replace('campus:', ''),
      timestamp: new Date().toISOString(),
      payload: parsed
    });

    for (const c of clients) {
      if (c.socket.readyState !== 1) continue;
      if (c.isSuperAdmin || (parsed.tenantId && c.tenantId === parsed.tenantId)) {
        c.socket.send(envelope);
      }
    }
  });

  app.get('/api/v1/ws', { websocket: true }, async (rawSocket, req) => {
    const socket = rawSocket as unknown as SocketLike;
    const query = req.query as { token?: string };
    const authHeader = req.headers.authorization;
    const rawToken =
      query.token ?? (authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null);

    if (!rawToken) {
      socket.close(4001, 'Missing token');
      return;
    }

    try {
      const claims = await verifyAccessToken(rawToken);
      const access = await loadUserAccess(claims);
      if (!access.isSuperAdmin && !access.isTenantAdmin && !access.allowedPlatforms.has(access.platform)) {
        socket.close(4003, 'Platform forbidden');
        return;
      }
      const entry: ConnectedClient = {
        socket,
        tenantId: claims.tenantId,
        isSuperAdmin: claims.isSuperAdmin,
        userId: claims.sub
      };
      clients.add(entry);
      socket.send(
        JSON.stringify({
          type: 'connected',
          timestamp: new Date().toISOString(),
          payload: { tenantId: claims.tenantId, channels: Object.values(CHANNELS) }
        })
      );

      socket.on('close', () => {
        clients.delete(entry);
      });
      socket.on('message', (data) => {
        if (data.toString() === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
        }
      });
    } catch {
      socket.close(4003, 'Invalid or expired token');
    }
  });
}
