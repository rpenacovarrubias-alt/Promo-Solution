import { Router } from 'express'
import * as XLSX from 'xlsx'
import prisma from './_db.js'
import {
  COLUMNS, OwnCatalogError, parseRow, fromForm, saveOwnProduct, prepareOwnProduct, persistOwnProduct, getOwnProvider, refreshProviderCount,
} from '../lib/adapters/ownCatalog.js'

// Catálogo propio de Promosolution (proveedor MANUAL): alta/edición a mano e importación desde Excel.
// Los productos viven en la misma tabla Product que los de los proveedores con API.
const router = Router()

const INCLUDE = {
  category: { select: { id: true, name: true, parentId: true, parent: { select: { name: true } } } },
  images: true, colors: true, variants: true,
  collections: { select: { collection: { select: { code: true, name: true } } } },
}

const asNumber = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d }

// ── Plantilla de Excel ────────────────────────────────────────────────────────
router.get('/template.xlsx', async (_req, res) => {
  try {
    const [cats, cols] = await Promise.all([
      prisma.category.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, parentId: true } }),
      prisma.collection.findMany({ orderBy: { sortOrder: 'asc' }, select: { code: true, name: true } }),
    ])
    const wb = XLSX.utils.book_new()

    const header = COLUMNS.map(c => c.col)
    const example = (n) => COLUMNS.map(c => (c.key === 'code' ? `EJEMPLO-${n}` : c.ej))
    const ws = XLSX.utils.aoa_to_sheet([header, example(1), example(2)])
    ws['!cols'] = COLUMNS.map(c => ({ wch: Math.min(Math.max(c.col.length + 2, 16), 38) }))
    XLSX.utils.book_append_sheet(wb, ws, 'Productos')

    const help = [
      ['Columna', 'Obligatoria', 'Formato y notas'],
      ...COLUMNS.map(c => [c.col, c.req ? 'Sí' : 'No', c.ayuda]),
      [],
      ['Reglas generales'],
      ['• Una fila = un producto. Borra las filas de ejemplo (código EJEMPLO-…; el importador las ignora de todos modos).'],
      ['• Si el código ya existe, la fila ACTUALIZA ese producto (reemplaza imágenes, colores, tallas y variantes).'],
      ['• Una celda vacía en Recomendaciones deja las que ya tenía; para quitar una, edítalo en el panel.'],
      ['• Antes de aplicar, el panel muestra una vista previa con los errores fila por fila: no se guarda nada hasta confirmar.'],
    ]
    const wh = XLSX.utils.aoa_to_sheet(help)
    wh['!cols'] = [{ wch: 22 }, { wch: 12 }, { wch: 110 }]
    XLSX.utils.book_append_sheet(wb, wh, 'Instrucciones')

    const byParent = new Map()
    for (const c of cats.filter(c => c.parentId)) byParent.set(c.parentId, [...(byParent.get(c.parentId) ?? []), c.name])
    const rows = [['Categoría', 'Subcategorías válidas']]
    for (const c of cats.filter(c => !c.parentId)) rows.push([c.name, (byParent.get(c.id) ?? []).join(' | ')])
    rows.push([], ['Código de recomendación', 'Nombre'], ...cols.map(c => [c.code, c.name]))
    const wc = XLSX.utils.aoa_to_sheet(rows)
    wc['!cols'] = [{ wch: 32 }, { wch: 90 }]
    XLSX.utils.book_append_sheet(wb, wc, 'Categorías y recomendaciones')

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla-catalogo-promosolution.xlsx"')
    res.send(buf)
  } catch (e) {
    console.error('[catalogo-propio template]', e)
    res.status(500).json({ error: 'No se pudo generar la plantilla' })
  }
})

// ── Datos para los selectores del formulario ──────────────────────────────────
router.get('/meta', async (_req, res) => {
  try {
    const [categories, collections] = await Promise.all([
      prisma.category.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, parentId: true } }),
      prisma.collection.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' }, select: { code: true, name: true } }),
    ])
    res.json({ categories, collections })
  } catch (e) {
    console.error('[catalogo-propio meta]', e)
    res.status(500).json({ error: 'Error al cargar datos' })
  }
})

// ── Listado ───────────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  const { search, page = '1', limit = '30' } = req.query
  const pageNum = asNumber(page, 1)
  const limitNum = Math.min(asNumber(limit, 30), 100)
  try {
    const provider = await getOwnProvider()
    const where = {
      providerId: provider.id,
      ...(search && {
        OR: [
          { name: { contains: String(search), mode: 'insensitive' } },
          { externalId: { contains: String(search), mode: 'insensitive' } },
        ],
      }),
    }
    const [data, total] = await Promise.all([
      prisma.product.findMany({ where, include: INCLUDE, orderBy: [{ updatedAt: 'desc' }], skip: (pageNum - 1) * limitNum, take: limitNum }),
      prisma.product.count({ where }),
    ])
    res.json({ data, pagination: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) } })
  } catch (e) {
    console.error('[catalogo-propio GET]', e)
    res.status(500).json({ error: 'Error al cargar el catálogo' })
  }
})

// ── Alta / edición ────────────────────────────────────────────────────────────
async function guardar(req, res, { creating }) {
  try {
    const provider = await getOwnProvider()
    const data = fromForm(req.body ?? {})
    if (!creating) {
      const current = await prisma.product.findFirst({ where: { id: req.params.id, providerId: provider.id }, select: { externalId: true } })
      if (!current) return res.status(404).json({ error: 'Producto no encontrado en el catálogo propio' })
      data.code = current.externalId // el código no se cambia al editar
    } else {
      const dup = await prisma.product.findUnique({ where: { providerId_externalId: { providerId: provider.id, externalId: data.code } }, select: { id: true } })
      if (dup) return res.status(409).json({ error: `Ya existe un producto con el código ${data.code}` })
    }
    const { product, created, warnings } = await saveOwnProduct(data, provider)
    await refreshProviderCount(provider)
    const full = await prisma.product.findUnique({ where: { id: product.id }, include: INCLUDE })
    res.status(created ? 201 : 200).json({ product: full, warnings })
  } catch (e) {
    if (e instanceof OwnCatalogError) return res.status(400).json({ error: e.message })
    console.error('[catalogo-propio save]', e)
    res.status(500).json({ error: 'Error al guardar el producto' })
  }
}
router.post('/', (req, res) => guardar(req, res, { creating: true }))
router.put('/:id', (req, res) => guardar(req, res, { creating: false }))

// Con cotizaciones históricas no se borra (rompería el detalle de esas cotizaciones): se desactiva.
router.delete('/:id', async (req, res) => {
  try {
    const provider = await getOwnProvider()
    const p = await prisma.product.findFirst({ where: { id: req.params.id, providerId: provider.id }, select: { id: true, _count: { select: { quoteItems: true } } } })
    if (!p) return res.status(404).json({ error: 'Producto no encontrado en el catálogo propio' })
    if (p._count.quoteItems > 0) {
      await prisma.product.update({ where: { id: p.id }, data: { isActive: false } })
      return res.json({ deleted: false, deactivated: true, message: 'Tiene cotizaciones; se desactivó en lugar de borrarse.' })
    }
    await prisma.product.delete({ where: { id: p.id } })
    await refreshProviderCount(provider)
    res.json({ deleted: true })
  } catch (e) {
    console.error('[catalogo-propio DELETE]', e)
    res.status(500).json({ error: 'Error al eliminar' })
  }
})

// ── Importar Excel ────────────────────────────────────────────────────────────
// Body: { file: <xlsx en base64>, dryRun: boolean }. dryRun valida TODO sin guardar (vista previa).
router.post('/import', async (req, res) => {
  const { file, dryRun = true } = req.body ?? {}
  if (typeof file !== 'string' || !file) return res.status(400).json({ error: 'Falta el archivo' })
  try {
    const wb = XLSX.read(Buffer.from(file, 'base64'), { type: 'buffer' })
    const sheet = wb.Sheets['Productos'] ?? wb.Sheets[wb.SheetNames[0]]
    if (!sheet) return res.status(400).json({ error: 'El archivo no tiene hojas' })
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false })

    const provider = await getOwnProvider()
    const result = { total: 0, created: 0, updated: 0, errors: [], warnings: [], dryRun: !!dryRun }
    const seen = new Set()

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2 // fila real en Excel (1 = encabezados)
      const d = parseRow(rows[i])
      if (!d.code && !d.name) continue // fila vacía
      if (d.code.startsWith('PS-EJEMPLO')) continue
      result.total++
      if (seen.has(d.code)) { result.errors.push({ row: line, code: d.code, message: 'Código repetido en el archivo' }); continue }
      seen.add(d.code)
      try {
        // Vista previa: prepare valida todo (categorías, recomendaciones…) sin escribir; aplicar = prepare + persist.
        const plan = await prepareOwnProduct(d, provider)
        if (!dryRun) await persistOwnProduct(plan)
        plan.existing ? result.updated++ : result.created++
        plan.warnings.forEach(w => result.warnings.push({ row: line, code: d.code, message: w }))
      } catch (e) {
        if (e instanceof OwnCatalogError) result.errors.push({ row: line, code: d.code, message: e.message })
        else throw e
      }
    }
    if (!dryRun) await refreshProviderCount(provider)
    res.json(result)
  } catch (e) {
    console.error('[catalogo-propio import]', e)
    res.status(400).json({ error: 'No se pudo leer el archivo. ¿Es un .xlsx con el formato de la plantilla?' })
  }
})

export default router
