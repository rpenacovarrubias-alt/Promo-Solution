import { Prisma } from '@prisma/client'
import prisma from '../../routes/_db.js'
import { minQtyOf } from '../quotes.js'

// Julio (Telegram/WhatsApp) no conoce todavía al cliente cuando lista productos
// — el teléfono/email recién se piden dentro de crear_cotizacion, más adelante
// en la conversación (ver agent.js) — así que, igual que el catálogo público sin
// sesión (routes/public/products.js), cotiza con el mismo default que
// Client.markupPercent en el schema (33%), NO con Category.utilityPercent: ese
// campo ya no participa en ningún cálculo de precio y está en 0% en casi todas
// las categorías, lo que hacía que Julio cotizara casi el precio crudo del
// proveedor a cualquiera. Cuando se conecte Julio a la identidad real del
// cliente, este default pasa a ser el fallback y el markupPercent del cliente
// manda, igual que ya hace lib/quotes.js.
export const GUEST_MARKUP_PERCENT = 33

// Técnicas de impresión (Service) — las mismas que ofrece el sitio público
// (routes/public/services.js). El costo es por pieza y va encima del precio con utilidad.
export async function listarTecnicas() {
  const services = await prisma.service.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } })
  return services.map(s => ({
    tecnicaId: s.id,
    nombre: s.name,
    tipo: s.type,
    costoPorPieza: parseFloat(s.unitPrice),
    descripcion: s.description ?? '',
  }))
}

function calcFinalPrice(basePrice, utilityPercent) {
  return parseFloat((parseFloat(basePrice) * (1 + parseFloat(utilityPercent ?? 0) / 100)).toFixed(2))
}

const PRODUCT_INCLUDE = {
  images: { where: { isPrimary: true }, take: 1 },
  variants: { orderBy: { minQty: 'asc' } },
  colors: true,
}

// `markup`: % del cliente con sesión (chat web); sin él, el de invitado (33%).
export function mapProduct(p, markup = GUEST_MARKUP_PERCENT) {
  const tallas = [...new Set((p.variants ?? []).map(v => v.size).filter(Boolean))]
  const colores = (p.colors ?? []).map(c => c.colorName)
  return {
    productId: p.id,
    codigo: p.externalId,
    nombre: p.name,
    descripcion: p.description ?? '',
    precio: calcFinalPrice(p.basePrice, markup),
    imagenUrl: p.images[0]?.url ?? null,
    stock: p.stock ?? null,
    cantidadMinima: minQtyOf(p),
    // Opciones reales de la ficha: Julio solo puede ofrecer y cotizar estas (crear_cotizacion las valida).
    ...(colores.length && { colores: colores.slice(0, 12), ...(colores.length > 12 && { coloresMas: colores.length - 12 }) }),
    ...(tallas.length && { tallas }),
    ...(p.printArea && { areaImpresion: p.printArea }),
    ...(p.suggestedTechniques && { tecnicasSugeridas: p.suggestedTechniques }),
  }
}

// Ficha completa de un producto por id — para cuando el cliente toca el botón
// "Ver ficha completa" en la tarjeta que le mandamos por Telegram.
export async function obtenerFichaProducto(productId) {
  const p = await prisma.product.findUnique({ where: { id: productId }, include: PRODUCT_INCLUDE })
  if (!p || !p.isActive || !p.isVisible) return null
  return mapProduct(p)
}

// ─── buscar_productos_catalogo ─────────────────────────────────────────────────
// Catálogo real, nunca inventado. Aplica a CUALQUIER artículo (sin lista de palabras hardcodeada):
//   1. PALABRA COMPLETA, sin acentos: cada palabra de la búsqueda (menos "de", "para"...) debe aparecer
//      como palabra entera en nombre, descripción o categoría — con su singular/plural. Así "termos"
//      encuentra "Termo de acero" pero ya NO "Bolsa termosellada" (antes `contains` las confundía).
//   2. Si no hay nada, tolera errores de escritura ("gorraa", "termoo") comparando cada palabra con las
//      palabras del nombre/categoría por similitud de trigramas (pg_trgm), también palabra a palabra.
// Máximo 15 resultados; los que coinciden en el NOMBRE salen primero.

const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'sin', 'y', 'e', 'en', 'un', 'una', 'unos', 'unas', 'por', 'a', 'al', 'o'])

export const normText = (s) =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

export function queryWords(query) {
  const words = normText(query).split(/[^a-z0-9]+/).filter(w => w.length >= 2 && !STOPWORDS.has(w))
  return [...new Set(words)].slice(0, 5)
}

// Singular y plural probables de una palabra (termo/termos, mochila/mochilas, camisa/camisas, reloj/relojes).
export function wordForms(w) {
  const forms = new Set([w])
  if (w.length > 4 && w.endsWith('es')) forms.add(w.slice(0, -2))
  if (w.length > 3 && w.endsWith('s')) forms.add(w.slice(0, -1))
  if (!w.endsWith('s')) {
    forms.add(`${w}s`)
    if (!/[aeiou]$/.test(w)) forms.add(`${w}es`)
  }
  return [...forms]
}

const ACCENTS = Prisma.raw("'áéíóúüñ', 'aeiouun'")
const hayName = Prisma.sql`translate(lower(coalesce(p.name, '')), ${ACCENTS})`

export async function buscarProductos(query, markup = GUEST_MARKUP_PERCENT) {
  const words = queryWords(query)
  if (!words.length) return []

  const hayAll = Prisma.sql`translate(lower(coalesce(p.name, '') || ' ' || coalesce(p.description, '') || ' ' || coalesce(c.name, '')), ${ACCENTS})`
  const patterns = words.map(w => `\\m(${wordForms(w).join('|')})\\M`)

  const exactos = await prisma.$queryRaw`
    SELECT p.id
    FROM promo_panel."Product" p
    LEFT JOIN promo_panel."Category" c ON c.id = p."categoryId"
    WHERE p."isActive" = true AND p."isVisible" = true
      AND ${Prisma.join(patterns.map(pt => Prisma.sql`${hayAll} ~ ${pt}`), ' AND ')}
    ORDER BY (${Prisma.join(patterns.map(pt => Prisma.sql`(CASE WHEN ${hayName} ~ ${pt} THEN 1 ELSE 0 END)`), ' + ')}) DESC, p.name ASC
    LIMIT 15
  `
  if (exactos.length > 0) return cargarProductos(exactos.map(r => r.id), markup)

  // Fallback por errores de escritura: cada palabra debe parecerse a alguna palabra entera del nombre o la categoría.
  const hayTokens = Prisma.sql`string_to_array(translate(lower(coalesce(p.name, '') || ' ' || coalesce(c.name, '')), ${ACCENTS}), ' ')`
  const similares = await prisma.$queryRaw`
    SELECT p.id
    FROM promo_panel."Product" p
    LEFT JOIN promo_panel."Category" c ON c.id = p."categoryId"
    WHERE p."isActive" = true AND p."isVisible" = true
      AND ${Prisma.join(
        words.map(w => Prisma.sql`EXISTS (SELECT 1 FROM unnest(${hayTokens}) t WHERE length(t) > 2 AND similarity(t, ${w}) > 0.55)`),
        ' AND ',
      )}
    ORDER BY p.name ASC
    LIMIT 15
  `
  if (similares.length === 0) return []
  return cargarProductos(similares.map(r => r.id), markup)
}

async function cargarProductos(ids, markup) {
  const productos = await prisma.product.findMany({ where: { id: { in: ids } }, include: PRODUCT_INCLUDE })
  productos.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  return productos.map(p => mapProduct(p, markup))
}

// ─── handle_objection ───────────────────────────────────────────────────────────
// Port directo de la lógica de V13 (Vendedor_Automatico_JulioV13.json) — sin IA,
// detección de keywords contra un diccionario de respuestas con Labeling (Voss)
// + argumento de valor + prueba social + reframe.

const PATRONES = {
  precio:      ['caro', 'precio', 'cost', 'barato', 'económico', 'presupuesto'],
  tiempo:      ['tiempo', 'rápido', 'urgente', 'demora', 'cuanto tarda', 'cuando'],
  calidad:     ['calidad', 'bueno', 'resistente', 'durable', 'garantía'],
  competencia: ['otro', 'competencia', 'mejor', 'amazon', 'mercado libre', 'alibaba'],
  confianza:   ['confianza', 'segur', 'fraud', 'estafa', 'real', 'verdad'],
  duda:        ['no sé', 'dudo', 'tal vez', 'pensarlo', 'después'],
  necesidad:   ['necesito', 'no necesito', 'realmente', 'vale la pena'],
}

const RESPUESTAS = {
  precio: {
    respuesta: 'Parece que te preocupa la inversión...',
    argumento: 'Nuestros precios son competitivos porque somos fabricantes Y distribuidores. Sin intermediarios = mejor precio.',
    reframe: 'Más que un gasto, es una inversión en la imagen de tu marca.',
  },
  tiempo: {
    respuesta: 'Suena como que tienes urgencia...',
    argumento: 'Nuestros tiempos son competitivos porque hacemos todo internamente, sin depender de terceros.',
    reframe: 'Un día más de espera asegura que recibes exactamente lo que necesitas, bien hecho.',
  },
  calidad: {
    respuesta: 'Parece que has tenido malas experiencias antes...',
    argumento: 'Somos fabricantes. Controlamos el proceso de inicio a fin.',
    reframe: 'La calidad no es suerte, es proceso. Y nosotros controlamos el proceso completo.',
  },
  competencia: {
    respuesta: 'Entiendo que quieras comparar opciones...',
    argumento: 'Somos fabricantes + distribuidores. Diseño, producción y personalización en un solo lugar.',
    reframe: 'Puedes comprar más barato en otro lado, pero ¿a qué costo?',
  },
  confianza: {
    respuesta: 'Es normal tener dudas al comprar en línea...',
    argumento: 'Llevamos años en el mercado, con clientes recurrentes, pagos seguros y factura.',
    reframe: 'La mejor prueba de confianza son nuestros clientes que regresan.',
  },
  duda: {
    respuesta: 'Es natural querer pensarlo antes de decidir...',
    argumento: '¿Qué es específicamente lo que te detiene? ¿Precio, tiempo, o no estás seguro del producto?',
    reframe: 'Mientras lo piensas, tus competidores ya están poniendo su marca en manos de sus clientes.',
  },
  necesidad: {
    respuesta: 'Parece que no estás convencido de que lo necesitas...',
    argumento: 'La imagen de marca no es un lujo. Tus clientes juzgan tu profesionalismo por detalles.',
    reframe: 'No se trata de necesitar, se trata de destacar.',
  },
}

export function handleObjection(texto) {
  const t = (texto || '').toLowerCase()
  const detectadas = Object.keys(PATRONES).filter(tipo => PATRONES[tipo].some(p => t.includes(p)))

  if (detectadas.length === 0) {
    return { tipo: 'sin_objecion_detectada', respuesta: 'No detecto una objeción clara. Pregunta directamente qué le detiene.' }
  }

  const tipo = detectadas[0]
  const r = RESPUESTAS[tipo]
  return {
    tipo,
    multiple: detectadas.length > 1,
    respuesta: `${r.respuesta} ${r.argumento} ${r.reframe}`,
  }
}
