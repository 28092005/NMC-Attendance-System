import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

export interface StorageProvider {
  saveObject(prefix: string, filename: string, content: Buffer, mimeType: string): Promise<{ objectKey: string }>;
  readObject(objectKey: string): Promise<{ content: Buffer; exists: boolean }>;
}

class LocalDiskStorageProvider implements StorageProvider {
  constructor(private readonly rootDir: string) {}

  async saveObject(prefix: string, filename: string, content: Buffer): Promise<{ objectKey: string }> {
    const safeExt = path.extname(filename).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
    const objectKey = `${prefix}/${crypto.randomUUID()}${safeExt}`;
    const targetPath = path.resolve(this.rootDir, objectKey);
    const resolvedRoot = path.resolve(this.rootDir);
    if (!targetPath.startsWith(resolvedRoot)) {
      throw new Error('Invalid storage path');
    }
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, content);
    return { objectKey };
  }

  async readObject(objectKey: string): Promise<{ content: Buffer; exists: boolean }> {
    const targetPath = path.resolve(this.rootDir, objectKey);
    const resolvedRoot = path.resolve(this.rootDir);
    if (!targetPath.startsWith(resolvedRoot)) {
      return { content: Buffer.alloc(0), exists: false };
    }
    try {
      const content = await fs.readFile(targetPath);
      return { content, exists: true };
    } catch {
      return { content: Buffer.alloc(0), exists: false };
    }
  }
}

export const storageProvider: StorageProvider = new LocalDiskStorageProvider(env.LOCAL_UPLOAD_DIR);
