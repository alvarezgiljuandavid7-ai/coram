import { createClient } from '@supabase/supabase-js';
import { assertAllowedAffiliateDestination } from '../src/server/affiliate/redirectPolicy';

/**
 * Cloudflare Worker entry for CorAM.
 *
 * Static files and the SPA fallback are served by Workers Assets (see wrangler.jsonc).
 * Only `/api/*` runs through this Worker, which replaces the Vercel serverless function
 * at `api/affiliate/course/[id].ts`.
 */
export interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

const AFFILIATE_ROUTE = /^\/api\/affiliate\/course\/([^/]+)\/?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_COOKIE = 'coram_affiliate_session';
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;

// Best-effort, per-isolate limiter (same guarantees as the Vercel function it replaces).
const rateLimitHits = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(key: string, now = Date.now()): boolean {
  const entry = rateLimitHits.get(key);
  if (!entry || now >= entry.resetAt) {
    rateLimitHits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    if (rateLimitHits.size > 2000) {
      for (const [k, v] of rateLimitHits) if (now >= v.resetAt) rateLimitHits.delete(k);
    }
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function cookieValue(cookie: string | null, name: string): string | undefined {
  return cookie
    ?.split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

function referrerHost(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function handleAffiliateCourse(request: Request, env: Env, courseId: string): Promise<Response> {
  if (request.method !== 'GET') return json(405, { error: 'method_not_allowed' });

  const clientKey = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (isRateLimited(clientKey)) return json(429, { error: 'affiliate_rate_limited' });

  const url = env.VITE_SUPABASE_URL;
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return json(503, { error: 'affiliate_service_unconfigured' });

  if (!UUID_PATTERN.test(courseId)) return json(404, { error: 'affiliate_course_unavailable' });

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client
    .from('affiliate_courses')
    .select('id,destination_url,status,affiliate_partners!inner(allowed_domains,status)')
    .eq('id', courseId)
    .eq('status', 'published')
    .eq('affiliate_partners.status', 'published')
    .single();
  if (error || !data) return json(404, { error: 'affiliate_course_unavailable' });

  const partner = Array.isArray(data.affiliate_partners) ? data.affiliate_partners[0] : data.affiliate_partners;
  try {
    const destination = assertAllowedAffiliateDestination(data.destination_url, partner?.allowed_domains ?? []);
    const existingSession = cookieValue(request.headers.get('cookie'), SESSION_COOKIE);
    const rawSession = existingSession || crypto.randomUUID();

    await client.rpc('record_affiliate_click', {
      p_course_id: courseId,
      p_session_hash: await sha256Hex(rawSession),
      p_referrer_host: referrerHost(request.headers.get('referer')),
      p_user_agent_hash: await sha256Hex(request.headers.get('user-agent') ?? 'unknown'),
    });

    const headers = new Headers({ Location: destination.href, 'Cache-Control': 'no-store' });
    if (!existingSession) {
      headers.append('Set-Cookie', `${SESSION_COOKIE}=${rawSession}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
    }
    return new Response(null, { status: 302, headers });
  } catch {
    return json(404, { error: 'affiliate_course_unavailable' });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const affiliate = AFFILIATE_ROUTE.exec(pathname);
    if (affiliate) {
      let courseId: string;
      try {
        courseId = decodeURIComponent(affiliate[1]);
      } catch {
        return json(404, { error: 'affiliate_course_unavailable' });
      }
      return handleAffiliateCourse(request, env, courseId);
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) return json(404, { error: 'not_found' });
    return env.ASSETS.fetch(request);
  },
};
