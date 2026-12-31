import { Redis } from 'ioredis';
import { env } from '../config/env.js';

export const CHANNELS = {
  SETTINGS_UPDATED: 'campus:settings.updated',
  TEMP_PASS_UPDATED: 'campus:temp_pass.updated',
  SCAN_RECORDED: 'campus:scan.recorded',
  KIOSK_UNLOCK: 'campus:kiosk.unlock',
  ALERT_CREATED: 'campus:alert.created',
  SUBSCRIPTION_EXPIRING: 'campus:subscription.expiring',
  WALLET_TX_CREATED: 'campus:wallet.tx.created',
  WALLET_BALANCE_UPDATED: 'campus:wallet.balance.updated',
  WALLET_STATUS_CHANGED: 'campus:wallet.status.changed'
} as const;

let pubClient: Redis | null = null;
let subClient: Redis | null = null;
let redisAvailable = false;

type LocalHandler = (channel: string, message: string) => void;
const localHandlers = new Set<LocalHandler>();

export async function initRedis(): Promise<boolean> {
  try {
    const options = { maxRetriesPerRequest: 1, lazyConnect: true, enableOfflineQueue: false };
    pubClient = new Redis(env.REDIS_URL, options);
    subClient = new Redis(env.REDIS_URL, options);
    pubClient.on('error', () => {
      redisAvailable = false;
    });
    subClient.on('error', () => {
      redisAvailable = false;
    });
    await pubClient.connect();
    await subClient.connect();
    await pubClient.ping();
    redisAvailable = true;

    await subClient.subscribe(...Object.values(CHANNELS));
    subClient.on('message', (channel, message) => {
      for (const handler of localHandlers) {
        handler(channel, message);
      }
    });
    return true;
  } catch {
    redisAvailable = false;
    return false;
  }
}

export function isRedisAvailable(): boolean {
  return redisAvailable;
}

export function getRedisClient(): Redis | null {
  return redisAvailable ? pubClient : null;
}

export async function publishEvent(channel: string, payload: Record<string, unknown>): Promise<void> {
  const message = JSON.stringify(payload);
  if (redisAvailable && pubClient) {
    try {
      await pubClient.publish(channel, message);
      return;
    } catch {
      // fall through to in-process broadcast
    }
  }
  for (const handler of localHandlers) {
    handler(channel, message);
  }
}

export function subscribeEvents(handler: LocalHandler): () => void {
  localHandlers.add(handler);
  return () => {
    localHandlers.delete(handler);
  };
}

export async function closeRedis(): Promise<void> {
  await Promise.allSettled([pubClient?.quit(), subClient?.quit()]);
  pubClient = null;
  subClient = null;
  redisAvailable = false;
}
