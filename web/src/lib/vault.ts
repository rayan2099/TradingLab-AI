import 'server-only';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import type { Q } from './db';

export type Sealable = { id: string; owner_id: string; space: string; provider_key: string; endpoint: string | null };

function key() {
  const raw = process.env.CONNECTION_KEY ?? '';
  return /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : null;
}
export const keyId = () => {
  const k = key();
  return k && createHash('sha256').update('tradinglab-key-id').update(k).digest('hex').slice(0, 12);
};

/** The website can only seal. Opening happens in the worker, the one place that talks to providers. */
export function seal(c: Sealable, purpose: 'candidate' | 'code', value: Record<string, unknown>) {
  const k = key();
  if (!k) throw new Error('no key');
  const nonce = randomBytes(12);
  const x = createCipheriv('aes-256-gcm', k, nonce);
  x.setAAD(Buffer.from([c.owner_id, c.space, c.id, purpose, c.endpoint || c.provider_key].join('|')));
  return Buffer.concat([nonce, x.update(JSON.stringify(value), 'utf8'), x.final(), x.getAuthTag()]);
}

/** Why keys cannot be saved right now, or null. Nothing falls back to plain storage. */
export async function vaultProblem(q: Q): Promise<string | null> {
  const mine = keyId();
  if (!mine) return 'vault.web_missing';
  const [w] = await q<{ key: string | null }>(
    "select info->>'key' as key from worker_heartbeats where at > now() - interval '60 seconds' order by at desc limit 1",
  );
  if (!w) return 'vault.worker_down';
  if (!w.key) return 'vault.worker_missing';
  return w.key === mine ? null : 'vault.different_keys';
}
