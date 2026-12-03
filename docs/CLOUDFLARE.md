# Desplegar CorAM en Cloudflare (copia paralela a Vercel)

Esta rama sirve la app como **Cloudflare Worker + Workers Assets**. No toca la configuración de Vercel.

## Qué hay
- `wrangler.jsonc`: sirve `dist/` con fallback SPA; solo `/api/*` pasa por el Worker.
- `worker/index.ts`: reemplaza la función de Vercel `api/affiliate/course/[id].ts` (mismo comportamiento: 302 al destino permitido, cookie de sesión, `record_affiliate_click`, límite de 60 req/min por IP por isolate).
- `public/_headers`: mismas reglas `no-store` que `vercel.json`.

## Variables (importante)
Las `VITE_*` se leen **al compilar** (frontend) y el Worker las lee **en ejecución** (afiliados). Deben existir en ambos sitios:

| Variable | Dónde |
|---|---|
| `VITE_SUPABASE_URL` | Build + Worker |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Build + Worker |
| `VITE_CORAM_AUTH_REDIRECT_ORIGIN` | Build (URL final de Cloudflare o dominio propio) |
| `VITE_CORAM_ENABLE_SPONSORS`, `VITE_CORAM_ENABLE_APPLE_AUTH` | Build (opcionales) |

Nunca uses la service-role key.

## Desplegar desde la terminal
```bash
npm install
npx wrangler login
npm run cf:deploy
npx wrangler secret put VITE_SUPABASE_URL
npx wrangler secret put VITE_SUPABASE_PUBLISHABLE_KEY
```
(Para probar en local: `npm run cf:dev`.)

## Desplegar desde el panel (Workers Builds)
1. Workers & Pages → Create → Import a repository → `coram`, rama `claude/coram-cloudflare-copy`.
2. Build command: `npm run build` · Deploy command: `npx wrangler deploy`.
3. Añade las variables de la tabla como *Build variables* y como *Variables and Secrets* del Worker.

## Después del primer despliegue
- Supabase → Authentication → URL Configuration: añade la URL nueva (`https://coram.<tu-subdominio>.workers.dev`) a *Site URL / Redirect URLs*.
- Login con Google: añade la misma URL en las URIs de redirección autorizadas si aplica.
- Pon `VITE_CORAM_AUTH_REDIRECT_ORIGIN` con esa URL y vuelve a compilar.
