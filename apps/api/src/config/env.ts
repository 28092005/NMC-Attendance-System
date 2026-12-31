import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().default(4000),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:8081,http://localhost:19006,http://localhost:3000,http://127.0.0.1:8081'),
  DATABASE_URL: z
    .string()
    .default('postgresql://app_runtime:runtime_dev_only@127.0.0.1:5432/campus_attendance'),
  DB_MIGRATOR_URL: z
    .string()
    .default('postgresql://app_migrator:migrator_dev_only@127.0.0.1:5432/campus_attendance'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  JWT_ACCESS_SECRET: z.string().min(16).default('change_me_dev_access_secret_at_least_32_characters_long'),
  JWT_REFRESH_SECRET: z.string().min(16).default('change_me_dev_refresh_secret_at_least_32_characters_long'),
  QR_TOKEN_PEPPER: z.string().min(16).default('change_me_dev_qr_pepper_at_least_32_characters_long'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(14),
  STORAGE_DRIVER: z.enum(['local', 'minio']).default('local'),
  LOCAL_UPLOAD_DIR: z.string().default('./uploads'),
  PAYMENT_PROVIDER: z.enum(['razorpay_test']).default('razorpay_test'),
  RAZORPAY_KEY_ID: z.string().default('rzp_test_placeholder'),
  RAZORPAY_KEY_SECRET: z.string().default('rzp_test_secret_placeholder'),
  RAZORPAY_WEBHOOK_SECRET: z.string().default('rzp_test_webhook_secret'),
  NOTIFICATION_PROVIDER: z.enum(['console']).default('console')
});

export const env = envSchema.parse(process.env);
export const corsOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
