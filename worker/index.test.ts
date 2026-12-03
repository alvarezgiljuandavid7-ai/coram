import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import worker, { type Env } from './index';

const assetResponse = new Response('<html>spa</html>', { status: 200 });
const makeEnv = (overrides: Partial<Env> = {}): Env => ({
  ASSETS: { fetch: async () => assetResponse.clone() },
  ...overrides,
});
const call = (path: string, init?: RequestInit, env = makeEnv()) =>
  worker.fetch(new Request(`https://coram.example${path}`, init), env);

describe('Cloudflare worker', () => {
  it('delegates non-API paths to static assets', async () => {
    const res = await call('/app/corarios');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<html>spa</html>');
  });

  it('returns 404 JSON for unknown API routes instead of the SPA shell', async () => {
    const res = await call('/api/unknown');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('rejects non-GET affiliate requests', async () => {
    const res = await call('/api/affiliate/course/00000000-0000-4000-8000-000000000000', { method: 'POST' });
    expect(res.status).toBe(405);
  });

  it('reports 503 when Supabase is not configured', async () => {
    const res = await call('/api/affiliate/course/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'affiliate_service_unconfigured' });
  });

  it('returns 404 for a non-UUID course id', async () => {
    const env = makeEnv({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' });
    const res = await call('/api/affiliate/course/not-a-uuid', undefined, env);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a malformed percent-encoded id', async () => {
    const res = await call('/api/affiliate/course/%E0%A4%A');
    expect(res.status).toBe(404);
  });

  it('keeps the SPA fallback and API-first routing in wrangler.jsonc', () => {
    const config = readFileSync('wrangler.jsonc', 'utf8');
    expect(config).toContain('"single-page-application"');
    expect(config).toContain('"/api/*"');
  });
});
