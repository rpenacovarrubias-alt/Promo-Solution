/**
 * Adaptador: Catálogo propio Promosolution (proveedor "Promosolution", authType MANUAL).
 *
 * Promosolution es un proveedor más del sitio, con la misma ficha que los demás (Product +
 * imágenes + colores + variantes), pero en vez de sincronizarse por API se captura a mano en el
 * panel (Catálogo propio) o se importa desde Excel con el formato de aquí. routes/sync.js rechaza
 * a los proveedores MANUAL, así que "Sincronizar" nunca puede pisar este catálogo.
 *
 * Este archivo define el FORMATO (columnas, parseo de celdas, validación y guardado). Lo usan
 * routes/ownCatalog.js (API) y la plantilla de Excel que descarga el panel.
 */

import prisma from '../../routes/_db.js'

export const OWN_PROVIDER = { name: 'Promosolution', slug: 'promosolution' }
export const CODE_PREFIX = 'PS-'

export class OwnCatalogError extends Error {}

// Columnas del Excel, en orden. `req`: obligatoria. `ej`: ejemplo para la plantilla. `ayuda`: formato.
export const COLUMNS = [
  { key: 'code', col: 'Código', req: true, ej: 'PS-0001', ayuda: 'Identificador único. Si no empieza con PS- se agrega solo. No lo cambies después: es la llave para actualizar el producto.' },
  { key: 'name', col: 'Nombre', req: true, ej: 'Playera polo piqué bordada', ayuda: 'Nombre que ve el cliente.' },
  { key: 'description', col: 'Descripción', ej: 'Polo 100% algodón, cuello y puños tejidos.', ayuda: 'Texto de la ficha. Julio la usa para buscar: incluye material y usos.' },
  { key: 'category', col: 'Categoría', req: true, ej: 'Uniformes', ayuda: 'Debe existir en Categorías (ver hoja "Categorías y recomendaciones").' },
  { key: 'subcategory', col: 'Subcategoría', ej: 'Polos', ayuda: 'Opcional. Debe pertenecer a la categoría indicada.' },
  { key: 'basePrice', col: 'Precio base', req: true, ej: '185.00', ayuda: 'Precio de costo/lista por pieza, sin IVA y SIN utilidad: el sistema le suma el % del cliente (33% por defecto). Mayor a 0.' },
  { key: 'stock', col: 'Existencia', ej: '500', ayuda: 'Piezas disponibles. Vacío = sin dato (Julio dice "consultar con un asesor").' },
  { key: 'imageMain', col: 'Imagen principal', req: true, ej: 'https://tudominio.com/img/polo-0001.jpg', ayuda: 'URL pública (https://). Sin imagen el producto queda inactivo.' },
  { key: 'imagesExtra', col: 'Imágenes extra', ej: 'https://…/polo-espalda.jpg|https://…/polo-detalle.jpg', ayuda: 'URLs separadas por | (barra vertical).' },
  { key: 'colors', col: 'Colores', ej: 'Blanco=#FFFFFF|Azul marino=#1B2A49|Rojo', ayuda: 'Separados por |. Opcional: nombre=#hex. Julio solo cotiza colores de esta lista.' },
  { key: 'sizes', col: 'Tallas', ej: 'S|M|L|XL|XXL', ayuda: 'Separadas por |. Julio solo cotiza tallas de esta lista. Vacío si no aplica.' },
  { key: 'material', col: 'Material', ej: '100% algodón piqué', ayuda: 'Texto libre; aparece en la ficha técnica.' },
  { key: 'minQty', col: 'Cantidad mínima', ej: '12', ayuda: 'Pedido mínimo en piezas (por defecto 1). Julio NO cotiza menos de esto.' },
  { key: 'printArea', col: 'Área de impresión', ej: 'Pecho izquierdo 10x10 cm; espalda 30x40 cm', ayuda: 'Dónde y de qué tamaño se puede personalizar.' },
  { key: 'suggestedTechniques', col: 'Técnicas sugeridas', ej: 'Bordado, Vinil textil', ayuda: 'Texto libre con las técnicas de impresión recomendadas (los costos se manejan en Servicios).' },
  { key: 'collections', col: 'Recomendaciones', ej: 'REGRESO-A-CLASES|UNIFORMES-EMPRESA', ayuda: 'Códigos de recomendaciones (temas del menú del sitio), separados por |.' },
  { key: 'isActive', col: 'Activo', ej: 'Sí', ayuda: 'Sí/No (por defecto Sí). Aunque pongas Sí, sin precio o sin imagen queda inactivo.' },
  { key: 'isFeatured', col: 'Destacado', ej: 'No', ayuda: 'Sí/No (por defecto No).' },
]

const ALIASES = { 'precio unitario': 'basePrice', categorias: 'category', 'tecnica de impresion': 'suggestedTechniques', codigo: 'code' }

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const KEY_BY_HEADER = Object.fromEntries([...COLUMNS.map(c => [norm(c.col), c.key]), ...Object.entries(ALIASES)])

const splitList = (v) => String(v ?? '').split('|').map(x => x.trim()).filter(Boolean)
const str = (v) => { const t = String(v ?? '').trim(); return t || null }
const yesNo = (v, dflt) => {
  const t = norm(v)
  if (!t) return dflt
  if (['si', 's', '1', 'true', 'x', 'activo', 'yes'].includes(t)) return true
  if (['no', 'n', '0', 'false', 'inactivo'].includes(t)) return false
  return dflt
}

// Fila cruda del Excel (encabezados con o sin acento/mayúsculas) → datos normalizados.
export function parseRow(raw) {
  const r = {}
  for (const [header, value] of Object.entries(raw)) {
    const key = KEY_BY_HEADER[norm(header)]
    if (key) r[key] = value
  }
  return fromForm({
    code: r.code, name: r.name, description: r.description,
    category: r.category, subcategory: r.subcategory,
    basePrice: r.basePrice, stock: r.stock,
    imageMain: r.imageMain, imagesExtra: splitList(r.imagesExtra),
    colors: splitList(r.colors),
    sizes: splitList(r.sizes), material: r.material, minQty: r.minQty,
    printArea: r.printArea, suggestedTechniques: r.suggestedTechniques,
    collections: splitList(r.collections),
    isActive: yesNo(r.isActive, true), isFeatured: yesNo(r.isFeatured, false),
  })
}

// Datos "de formulario" (también los que manda el panel por JSON) → forma canónica.
// `colors`: ["Rojo=#FF0000", "Azul"] o [{colorName, hex}].
export function fromForm(d) {
  let code = String(d.code ?? '').trim().toUpperCase().replace(/\s+/g, '-')
  if (code && !code.startsWith(CODE_PREFIX)) code = CODE_PREFIX + code
  const price = parseFloat(String(d.basePrice ?? '').replace(/[^0-9.]/g, ''))
  const stockN = String(d.stock ?? '').replace(/[^0-9]/g, '')
  const minQty = parseInt(String(d.minQty ?? '').replace(/[^0-9]/g, ''), 10)
  return {
    code,
    name: String(d.name ?? '').trim(),
    description: str(d.description),
    category: str(d.category),
    subcategory: str(d.subcategory),
    basePrice: Number.isFinite(price) ? price : 0,
    stock: stockN === '' ? null : parseInt(stockN, 10),
    imageMain: str(d.imageMain),
    imagesExtra: (d.imagesExtra ?? []).map(u => String(u).trim()).filter(Boolean),
    colors: (d.colors ?? []).map(c => {
      if (typeof c === 'object') return { colorName: String(c.colorName ?? '').trim(), hex: str(c.hex) }
      const [name, hex] = String(c).split('=')
      return { colorName: name.trim(), hex: str(hex) }
    }).filter(c => c.colorName),
    sizes: (d.sizes ?? []).map(s => String(s).trim()).filter(Boolean),
    material: str(d.material),
    minQty: Number.isFinite(minQty) && minQty > 0 ? minQty : 1,
    printArea: str(d.printArea),
    suggestedTechniques: str(d.suggestedTechniques),
    collections: (d.collections ?? []).map(c => String(c).trim().toUpperCase()).filter(Boolean),
    isActive: d.isActive !== false,
    isFeatured: d.isFeatured === true,
  }
}

const isUrl = (u) => /^https?:\/\/\S+$/i.test(u)

// Errores que impiden guardar (no toca la BD).
export function validate(d) {
  const e = []
  if (!d.code || d.code === CODE_PREFIX) e.push('Falta el código')
  if (!d.name) e.push('Falta el nombre')
  if (!d.category) e.push('Falta la categoría')
  if (!(d.basePrice > 0)) e.push('El precio base debe ser mayor a 0')
  if (d.imageMain && !isUrl(d.imageMain)) e.push('La imagen principal debe ser una URL http(s)')
  for (const u of d.imagesExtra) if (!isUrl(u)) e.push(`Imagen extra no es URL válida: ${u}`)
  for (const c of d.colors) if (c.hex && !/^#[0-9a-f]{3,8}$/i.test(c.hex)) e.push(`Color "${c.colorName}": el hex debe verse como #RRGGBB`)
  return e
}

export async function getOwnProvider() {
  const found = await prisma.provider.findFirst({
    where: { OR: [{ slug: OWN_PROVIDER.slug }, { name: { equals: OWN_PROVIDER.name, mode: 'insensitive' } }] },
  })
  if (found) return found
  return prisma.provider.create({ data: { ...OWN_PROVIDER, authType: 'MANUAL', isActive: true } })
}

// Valida y resuelve todo lo que el guardado necesita (categorías, recomendaciones, si ya existe) SIN escribir nada.
// La vista previa de la importación usa solo esto; guardar = prepare + persist.
export async function prepareOwnProduct(d, provider) {
  const errors = validate(d)
  if (errors.length) throw new OwnCatalogError(errors.join('; '))

  // Categoría (y subcategoría) deben existir: el árbol se administra en "Categorías", no se inventa aquí.
  const cats = await prisma.category.findMany({ select: { id: true, name: true, parentId: true } })
  const cat = cats.find(c => !c.parentId && norm(c.name) === norm(d.category)) ?? cats.find(c => norm(c.name) === norm(d.category))
  if (!cat) throw new OwnCatalogError(`La categoría "${d.category}" no existe (créala en Categorías)`)
  let categoryId = cat.id
  if (d.subcategory) {
    const sub = cats.find(c => c.parentId === cat.id && norm(c.name) === norm(d.subcategory))
    if (!sub) throw new OwnCatalogError(`La subcategoría "${d.subcategory}" no existe dentro de "${cat.name}"`)
    categoryId = sub.id
  }

  let collectionIds = []
  if (d.collections.length) {
    const found = await prisma.collection.findMany({ where: { code: { in: d.collections } }, select: { id: true, code: true } })
    const missing = d.collections.filter(c => !found.some(f => f.code === c))
    if (missing.length) throw new OwnCatalogError(`Recomendación inexistente: ${missing.join(', ')}`)
    collectionIds = found.map(f => f.id)
  }

  // Mismo criterio de calidad que routes/sync.js: sin precio o sin imagen no puede estar activo.
  const warnings = []
  let isActive = d.isActive
  if (isActive && !d.imageMain) { isActive = false; warnings.push('Sin imagen principal: quedó inactivo') }

  const images = [
    ...(d.imageMain ? [{ url: d.imageMain, isPrimary: true }] : []),
    ...d.imagesExtra.map(url => ({ url, isPrimary: false })),
  ]
  const variants = d.sizes.length
    ? d.sizes.map(size => ({ size, material: d.material, minQty: d.minQty }))
    : (d.material || d.minQty > 1 ? [{ size: null, material: d.material, minQty: d.minQty }] : [])

  const scalar = {
    name: d.name, description: d.description, categoryId, basePrice: d.basePrice, stock: d.stock,
    isActive, isFeatured: d.isFeatured, printArea: d.printArea, suggestedTechniques: d.suggestedTechniques,
  }
  const existing = await prisma.product.findUnique({
    where: { providerId_externalId: { providerId: provider.id, externalId: d.code } },
    select: { id: true },
  })

  return { scalar, images, colors: d.colors, variants, collectionIds, existing, providerId: provider.id, code: d.code, warnings }

}

export async function persistOwnProduct(plan) {
  const { scalar, images, colors, variants, collectionIds, existing, providerId, code, warnings } = plan
  const product = await prisma.$transaction(async tx => {
    if (existing) {
      await Promise.all([
        tx.productImage.deleteMany({ where: { productId: existing.id } }),
        tx.productColor.deleteMany({ where: { productId: existing.id } }),
        tx.productVariant.deleteMany({ where: { productId: existing.id } }),
      ])
      if (collectionIds.length) await tx.productCollection.deleteMany({ where: { productId: existing.id } })
    }
    const data = {
      ...scalar,
      images: { create: images },
      colors: { create: colors },
      variants: { create: variants },
      ...(collectionIds.length && { collections: { create: collectionIds.map(collectionId => ({ collectionId })) } }),
    }
    return existing
      ? tx.product.update({ where: { id: existing.id }, data })
      : tx.product.create({ data: { providerId, externalId: code, isVisible: true, ...data } })
  })
  return { product, created: !existing, warnings }
}

// Guarda (crea o actualiza por código). Devuelve { product, created, warnings }.
export async function saveOwnProduct(d, provider) {
  return persistOwnProduct(await prepareOwnProduct(d, provider))
}

export async function refreshProviderCount(provider) {
  const totalProducts = await prisma.product.count({ where: { providerId: provider.id } })
  await prisma.provider.update({ where: { id: provider.id }, data: { totalProducts } })
}

// El catálogo propio no se sincroniza por API (ver routes/sync.js)
export async function sync() {
  throw new Error('El catálogo propio se captura en el panel (Catálogo propio) o se importa desde Excel')
}

export async function testConnection() {
  return { ok: true, message: 'Catálogo propio — captura manual / importación desde Excel' }
}
