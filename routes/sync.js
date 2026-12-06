import { Router } from 'express'
import prisma from './_db.js'
import { sync as syncPromoOption, testConnection as testPromoOption } from '../lib/adapters/promoOption.js'
import { sync as syncInnovation, testConnection as testInnovation } from '../lib/adapters/innovation.js'
import { sync as syncFourPromotional, testConnection as testFourPromotional } from '../lib/adapters/fourPromotional.js'
import { sync as syncDobleVela, testConnection as testDobleVela } from '../lib/adapters/dobleVela.js'

const router = Router()

function getAdapter(slug) {
  switch (slug) {
    case 'promo-option':  return { sync: syncPromoOption,     test: testPromoOption }
    case 'innovation':    return { sync: syncInnovation,       test: testInnovation }
    case '4promotional':  return { sync: syncFourPromotional,  test: testFourPromotional }
    case 'doble-vela':    return { sync: syncDobleVela,        test: testDobleVela }
    default:              return null
  }
}

const categoryIdCache = new Map()

async function resolveCategoryId(rawCategory) {
  if (!rawCategory) return null
  if (categoryIdCache.has(rawCategory)) return categoryIdCache.get(rawCategory)
  const category = await prisma.category.upsert({
    where: { name: rawCategory },
    update: {},
    create: { name: rawCategory },
  })
  categoryIdCache.set(rawCategory, category.id)
  return category.id
}

// Procesa `items` con `fn` de a `size` en paralelo (la BD está lejos de Vercel: una consulta
// por producto en serie no alcanza a terminar un catálogo de miles dentro de los 300 s).
async function inChunks(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn))
}

async function upsertProducts(providerId, normalizedProducts) {
  let added = 0, updated = 0

  // Una sola consulta con todo lo existente del proveedor, en vez de un findUnique por producto.
  const existingRows = await prisma.product.findMany({
    where: { providerId },
    select: {
      id: true, externalId: true, name: true, description: true, categoryId: true, basePrice: true, stock: true, isActive: true,
      category: { select: { parentId: true } },
      _count: { select: { images: true } },
    },
  })
  const existingByExternalId = new Map(existingRows.map(e => [e.externalId, e]))

  const toUpdate = []
  const toCreate = []

  // Un proveedor puede repetir una clave: se queda la última (antes la segunda fila actualizaba a la primera).
  const unique = [...new Map(normalizedProducts.map(p => [p.externalId, p])).values()]

  for (const p of unique) {
    const existing = existingByExternalId.get(p.externalId)

    // Si el producto ya está clasificado en una SUBCATEGORÍA (lib/subcategoryRules.js), la sincronización
    // no lo regresa a la categoría cruda del proveedor.
    const keepCategory = !!existing?.category?.parentId
    const categoryId = keepCategory ? existing.categoryId : await resolveCategoryId(p.rawCategory)
    // Regla de calidad: sin precio o sin imagen => inactivo (admin y sitio público).
    const hasImage = existing ? existing._count.images > 0 || !!p.images?.length : !!p.images?.length
    const isActive = (p.isActive ?? true) && Number(p.basePrice) > 0 && hasImage
    const data = { name: p.name, description: p.description, categoryId, basePrice: p.basePrice, stock: p.stock, isActive }

    if (!existing) { toCreate.push({ p, data }); continue }

    // Solo se escribe lo que cambió: en una sincronización normal casi todo el catálogo queda igual.
    const changed =
      existing.name !== data.name ||
      (existing.description ?? null) !== (data.description ?? null) ||
      existing.categoryId !== data.categoryId ||
      Number(existing.basePrice).toFixed(2) !== Number(data.basePrice).toFixed(2) ||
      (existing.stock ?? null) !== (data.stock ?? null) ||
      existing.isActive !== data.isActive
    if (changed) toUpdate.push({ id: existing.id, data })
    updated++
  }

  await inChunks(toUpdate, 20, ({ id, data }) => prisma.product.update({ where: { id }, data }))

  await inChunks(toCreate, 10, async ({ p, data }) => {
    const created = await prisma.product.create({ data: { providerId, externalId: p.externalId, ...data } })
    if (p.images?.length) await prisma.productImage.createMany({ data: p.images.map(img => ({ productId: created.id, url: img.url, isPrimary: img.isPrimary })) })
    if (p.colors?.length) await prisma.productColor.createMany({ data: p.colors.map(c => ({ productId: created.id, colorName: c.colorName, hex: c.hex })) })
    if (p.variants?.length) await prisma.productVariant.createMany({ data: p.variants.map(v => ({ productId: created.id, size: v.size, material: v.material, minQty: v.minQty })) })
    added++
  })

  return { added, updated }
}

router.get('/', async (req, res) => {
  try {
    const logs = await prisma.syncLog.findMany({
      include: { provider: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
      take: 20,
    })
    return res.json(logs)
  } catch (e) {
    console.error('[sync GET]', e)
    return res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/', async (req, res) => {
  const { providerId, action = 'sync' } = req.body
  if (!providerId) return res.status(400).json({ error: 'providerId requerido' })

  try {
    const provider = await prisma.provider.findUnique({ where: { id: providerId } })
    if (!provider)          return res.status(404).json({ error: 'Proveedor no encontrado' })
    if (!provider.isActive) return res.status(400).json({ error: 'Proveedor inactivo' })
    if (provider.authType === 'MANUAL') return res.status(400).json({ error: 'Este proveedor usa importación manual.' })

    const adapter = getAdapter(provider.slug)
    if (!adapter) return res.status(400).json({ error: `Sin adaptador para slug: ${provider.slug}` })

    // ── Test de conexión ───────────────────────────────────────────────────
    if (action === 'test') {
      let result
      switch (provider.slug) {
        case 'promo-option':  result = await testPromoOption(provider.apiUser, provider.apiPassword); break
        case 'innovation':    result = await testInnovation(provider.apiUser, provider.apiPassword); break
        case '4promotional':  result = await testFourPromotional(provider.apiKey, provider.accountId); break
        case 'doble-vela':    result = await testDobleVela(provider.apiKey); break
        default:              result = { ok: false, message: 'Sin adaptador' }
      }
      return res.json(result)
    }

    // ── Sincronización completa ─────────────────────────────────────────────
    const logEntry = await prisma.syncLog.create({ data: { providerId, status: 'SYNCING' } })
    await prisma.provider.update({ where: { id: providerId }, data: { syncStatus: 'SYNCING' } })

    try {
      const normalized = await adapter.sync(prisma, provider)
      const { added, updated } = await upsertProducts(providerId, normalized)
      const total = await prisma.product.count({ where: { providerId } })

      await prisma.syncLog.update({
        where: { id: logEntry.id },
        data: { status: 'SUCCESS', productsAdded: added, productsUpdated: updated, productsTotal: total, finishedAt: new Date(), message: `${added} nuevos, ${updated} actualizados` },
      })
      await prisma.provider.update({
        where: { id: providerId },
        data: { syncStatus: 'SUCCESS', syncMessage: `${added} nuevos, ${updated} actualizados`, lastSync: new Date(), totalProducts: total },
      })

      return res.json({ success: true, productsAdded: added, productsUpdated: updated, productsTotal: total, syncedAt: new Date().toISOString() })
    } catch (syncError) {
      const msg = syncError.message || 'Error desconocido'
      await prisma.syncLog.update({ where: { id: logEntry.id }, data: { status: 'ERROR', message: msg, finishedAt: new Date() } })
      await prisma.provider.update({ where: { id: providerId }, data: { syncStatus: 'ERROR', syncMessage: msg } })
      throw syncError
    }
  } catch (e) {
    console.error('[sync]', e)
    return res.status(500).json({ error: e.message || 'Sync falló' })
  }
})

export default router
