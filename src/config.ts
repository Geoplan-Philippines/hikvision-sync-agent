import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MIN_BIOMETRIC_INGEST_KEY_LENGTH = 32;

export interface AgentConfig {
  HIKVISION_HOST: string;
  HIKVISION_USER: string;
  HIKVISION_PASS: string;
  VPS_URL: string;
  BIOMETRIC_INGEST_KEY: string;
  SYNC_INTERVAL_MINUTES: number;
  SYNC_START_TIME: string;
  SYNC_END_TIME: string;
  REALTIME_ENABLED: boolean;
}

export const DEFAULT_CONFIG: AgentConfig = {
  HIKVISION_HOST: '10.10.0.52',
  HIKVISION_USER: 'admin',
  HIKVISION_PASS: '',
  VPS_URL: 'https://meedo-v3-api-stg.geoplanph.com/api/v1/',
  BIOMETRIC_INGEST_KEY: '',
  SYNC_INTERVAL_MINUTES: 30,
  SYNC_START_TIME: '09:00',
  SYNC_END_TIME: '20:00',
  REALTIME_ENABLED: true,
};

export const appDirectory = path.join(
  process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
  'Meedo',
  'HikvisionSyncAgent',
);
export const configPath = path.join(appDirectory, 'config.json');
export const statePath = path.join(appDirectory, 'sync-state.json');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInterval(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const match = value.match(/\d+(?:\.\d+)?/);
    if (match) return Number(match[0]);
  }
  return Number.NaN;
}

export function validateConfig(value: unknown): AgentConfig {
  if (!isRecord(value)) throw new Error('Configuration must be an object.');

  const host = String(value.HIKVISION_HOST ?? '').trim();
  const username = String(value.HIKVISION_USER ?? '').trim();
  const password = String(value.HIKVISION_PASS ?? '');
  const vpsUrl = String(value.VPS_URL ?? '').trim();
  const biometricIngestKey = String(value.BIOMETRIC_INGEST_KEY ?? '').trim();
  const intervalMinutes = parseInterval(value.SYNC_INTERVAL_MINUTES);
  const startTime = String(value.SYNC_START_TIME ?? '').trim();
  const endTime = String(value.SYNC_END_TIME ?? DEFAULT_CONFIG.SYNC_END_TIME).trim();
  const realtimeValue = value.REALTIME_ENABLED ?? DEFAULT_CONFIG.REALTIME_ENABLED;
  const realtimeEnabled = typeof realtimeValue === 'boolean'
    ? realtimeValue
    : !['false', '0', 'off', 'no'].includes(String(realtimeValue).trim().toLowerCase());

  if (!host) throw new Error('HIKVISION_HOST is required.');
  if (!username) throw new Error('HIKVISION_USER is required.');
  if (!password) throw new Error('HIKVISION_PASS is required.');
  if (!/^https?:\/\//i.test(vpsUrl)) throw new Error('VPS_URL must start with http:// or https://.');
  if (!biometricIngestKey) throw new Error('BIOMETRIC_INGEST_KEY is required.');
  if (biometricIngestKey.length < MIN_BIOMETRIC_INGEST_KEY_LENGTH) {
    throw new Error(`BIOMETRIC_INGEST_KEY must be at least ${MIN_BIOMETRIC_INGEST_KEY_LENGTH} characters.`);
  }
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1_440) {
    throw new Error('SYNC_INTERVAL_MINUTES must be between 1 and 1440.');
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
    throw new Error('SYNC_START_TIME must use 24-hour HH:mm format.');
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(endTime)) {
    throw new Error('SYNC_END_TIME must use 24-hour HH:mm format.');
  }
  if (endTime <= startTime) {
    throw new Error('SYNC_END_TIME must be later than SYNC_START_TIME.');
  }

  return {
    HIKVISION_HOST: host,
    HIKVISION_USER: username,
    HIKVISION_PASS: password,
    VPS_URL: vpsUrl,
    BIOMETRIC_INGEST_KEY: biometricIngestKey,
    SYNC_INTERVAL_MINUTES: intervalMinutes,
    SYNC_START_TIME: startTime,
    SYNC_END_TIME: endTime,
    REALTIME_ENABLED: realtimeEnabled,
  };
}

export function configFromEnvironment(): AgentConfig {
  const legacyInterval = process.env.SYNC_INTERVAL_MS
    ? Number(process.env.SYNC_INTERVAL_MS) / 60_000
    : undefined;
  return validateConfig({
    HIKVISION_HOST: process.env.HIKVISION_HOST,
    HIKVISION_USER: process.env.HIKVISION_USER,
    HIKVISION_PASS: process.env.HIKVISION_PASS,
    VPS_URL: process.env.VPS_URL,
    BIOMETRIC_INGEST_KEY: process.env.BIOMETRIC_INGEST_KEY,
    SYNC_INTERVAL_MINUTES:
      process.env.SYNC_INTERVAL_MINUTES ?? process.env.SYNC_TIME ?? legacyInterval ?? 30,
    SYNC_START_TIME: process.env.SYNC_START_TIME ?? '09:00',
    SYNC_END_TIME: process.env.SYNC_END_TIME ?? '20:00',
    REALTIME_ENABLED: process.env.REALTIME_ENABLED ?? true,
  });
}

export async function loadInstalledConfig(): Promise<AgentConfig | null> {
  try {
    return validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')) as unknown);
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Reads saved config fields without strict validation so upgrading from an
 * older config.json (e.g. before BIOMETRIC_INGEST_KEY existed) keeps existing
 * values prefilled in the setup form instead of resetting them to defaults.
 */
export async function loadPartialInstalledConfig(): Promise<Partial<AgentConfig> | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(configPath, 'utf8')) as unknown;
    if (!isRecord(parsed)) return null;
    const partial: Partial<AgentConfig> = {};
    if (typeof parsed.HIKVISION_HOST === 'string') partial.HIKVISION_HOST = parsed.HIKVISION_HOST;
    if (typeof parsed.HIKVISION_USER === 'string') partial.HIKVISION_USER = parsed.HIKVISION_USER;
    if (typeof parsed.HIKVISION_PASS === 'string') partial.HIKVISION_PASS = parsed.HIKVISION_PASS;
    if (typeof parsed.VPS_URL === 'string') partial.VPS_URL = parsed.VPS_URL;
    if (typeof parsed.BIOMETRIC_INGEST_KEY === 'string') {
      partial.BIOMETRIC_INGEST_KEY = parsed.BIOMETRIC_INGEST_KEY;
    }
    const interval = parseInterval(parsed.SYNC_INTERVAL_MINUTES);
    if (Number.isFinite(interval)) partial.SYNC_INTERVAL_MINUTES = interval;
    if (typeof parsed.SYNC_START_TIME === 'string') partial.SYNC_START_TIME = parsed.SYNC_START_TIME;
    if (typeof parsed.SYNC_END_TIME === 'string') partial.SYNC_END_TIME = parsed.SYNC_END_TIME;
    if (typeof parsed.REALTIME_ENABLED === 'boolean') partial.REALTIME_ENABLED = parsed.REALTIME_ENABLED;
    return partial;
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    return null;
  }
}

export async function saveInstalledConfig(config: AgentConfig): Promise<void> {
  await fs.mkdir(appDirectory, { recursive: true });
  await fs.writeFile(configPath, `${JSON.stringify(validateConfig(config), null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function applyConfig(config: AgentConfig): void {
  process.env.HIKVISION_HOST = config.HIKVISION_HOST;
  process.env.HIKVISION_USER = config.HIKVISION_USER;
  process.env.HIKVISION_PASS = config.HIKVISION_PASS;
  process.env.VPS_URL = config.VPS_URL;
  process.env.BIOMETRIC_INGEST_KEY = config.BIOMETRIC_INGEST_KEY;
  process.env.SYNC_INTERVAL_MINUTES = String(config.SYNC_INTERVAL_MINUTES);
  process.env.SYNC_START_TIME = config.SYNC_START_TIME;
  process.env.SYNC_END_TIME = config.SYNC_END_TIME;
  process.env.REALTIME_ENABLED = String(config.REALTIME_ENABLED);
  process.env.SYNC_STATE_FILE = statePath;
}
