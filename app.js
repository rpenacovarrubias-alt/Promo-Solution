/**
 * Promo Solution — Express app
 * Monta todos los routers (admin + públicos). Usado por:
 *   - server.js  → servidor persistente (local / Docker)
 *   - api/index.js → función serverless única en Vercel
 */

import express         from 'express'
import cors            from 'cors'
import path            from 'path'
import { fileURLToPath } from 'url'

// ── Rutas admin ──────────────────────────────────────────────────────────────
import dashboardRouter   from './routes/dashboard.js'
import categoriesRouter  from './routes/categories.js'
import clientsRouter     from './routes/clients.js'
import collectionsRouter from './routes/collections.js'
import configRouter      from './routes/config.js'
import pagesRouter       from './routes/pages.js'
import productsRouter    from './routes/products.js'
import providersRouter   from './routes/providers.js'
import julioPendientesRouter from './routes/julioPendientes.js'
import ownCatalogRouter from './routes/ownCatalog.js'
import mediaRouter from './routes/media.js'
import quotesRouter      from './routes/quotes.js'
import servicesRouter    from './routes/services.js'
import syncRouter        from './routes/sync.js'
import usersRouter       from './routes/users.js'

// ── Rutas públicas (para n8n / bots) ─────────────────────────────────────────
import { requireApiKey }        from './routes/public/auth.js'
import publicProductsRouter     from './routes/public/products.js'
import publicCategoriesRouter   from './routes/public/categories.js'
import publicProvidersRouter    from './routes/public/providers.js'
import publicCollectionsRouter  from './routes/public/collections.js'
import publicServicesRouter     from './routes/public/services.js'
import publicQuotesRouter       from './routes/public/quotes.js'
import publicCustomerAuthRouter from './routes/public/customerAuth.js'
import publicContactRouter      from './routes/public/contact.js'
import publicChatRouter         from './routes/public/chat.js'

// ── Webhooks (Julio — agente de ventas IA) ───────────────────────────────────
import telegramWebhookRouter    from './routes/webhooks/telegram.js'
import facebookWebhookRouter    from './routes/webhooks/facebook.js'

// ────────────────────────────────────────────────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app       = express()
const isProd    = process.env.NODE_ENV === 'production'

// ── Middleware global ────────────────────────────────────────────────────────
app.use(cors({
  origin: isProd ? ['https://promosolution.com.mx', 'https://admin.promosolution.com.mx'] : '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
}))
// `verify` guarda el body crudo antes de parsear — lo necesita el webhook de
// Meta (routes/webhooks/facebook.js) para validar X-Hub-Signature-256, la
// firma se calcula sobre los bytes exactos que Meta envió, no sobre el JSON
// ya parseado/re-serializado (podría no ser byte-a-byte idéntico).
app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf } }))
app.use(express.urlencoded({ extended: false }))

// ── Health check ─────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'promo-solution-admin', timestamp: new Date().toISOString() })
})

// ── Imágenes subidas desde el panel: públicas (las carga el navegador del visitante) ──
app.use('/api/media', mediaRouter)

// ── Rutas API pública (requieren X-API-Key) ───────────────────────────────────
app.use('/api/public/products',   requireApiKey, publicProductsRouter)
app.use('/api/public/categories', requireApiKey, publicCategoriesRouter)
app.use('/api/public/providers',  requireApiKey, publicProvidersRouter)
app.use('/api/public/collections', requireApiKey, publicCollectionsRouter)
app.use('/api/public/services',   requireApiKey, publicServicesRouter)
app.use('/api/public/quotes',     requireApiKey, publicQuotesRouter)
app.use('/api/public/auth',       requireApiKey, publicCustomerAuthRouter)
app.use('/api/public/contact',    requireApiKey, publicContactRouter)
app.use('/api/public/chat',       requireApiKey, publicChatRouter)

// ── Webhooks — sin X-API-Key, se autentican con su propio secret de plataforma ─
app.use('/api/webhooks/telegram', telegramWebhookRouter)
app.use('/api/webhooks/facebook', facebookWebhookRouter)

// ── Rutas API admin ───────────────────────────────────────────────────────────
app.use('/api/dashboard',   dashboardRouter)
app.use('/api/categories',  categoriesRouter)
app.use('/api/clients',     clientsRouter)
app.use('/api/collections', collectionsRouter)
app.use('/api/config',      configRouter)
app.use('/api/pages',       pagesRouter)
app.use('/api/products',    productsRouter)
app.use('/api/providers',   providersRouter)
app.use('/api/julio-pendientes', julioPendientesRouter)
app.use('/api/catalogo-propio', ownCatalogRouter)
app.use('/api/quotes',      quotesRouter)
app.use('/api/services',    servicesRouter)
app.use('/api/sync',        syncRouter)
app.use('/api/users',       usersRouter)

// ── Servir frontend React (Vite build) — solo relevante en Docker/local;      ──
// ── en Vercel estas rutas nunca llegan aquí (las sirve el CDN directamente). ──
const distPath = path.join(__dirname, 'dist')
app.use(express.static(distPath))
app.get('*', (req, res) => {
  res.sendFile(path.join(distPath, 'index.html'))
})

// ── Manejo global de errores ─────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[server error]', err)
  res.status(500).json({ error: 'Internal server error' })
})

export default app
