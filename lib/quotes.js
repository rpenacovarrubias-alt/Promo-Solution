// Lógica de creación de cotizaciones — única fuente de verdad para cotizaciones
// autogeneradas (cliente vía sitio público o vía Julio en WhatsApp/Telegram/chat).
// Usada por routes/public/quotes.js (HTTP) y por lib/julio/tools.js (tool-calling de Julio).
// El folio y el % de utilidad usan las mismas reglas que el resto del sistema
// (ver lib/folio.js y Client.markupPercent) para que no haya dos criterios distintos.
//
// Reglas de negocio que se validan AQUÍ (no en el prompt de Julio, que puede equivocarse):
//   - cantidad mínima del producto (ProductVariant.minQty) — bloquea
//   - color / talla elegidos deben existir en la ficha del producto — bloquea
//   - existencia (Product.stock) — NO bloquea: el stock de proveedor se queda viejo; avisa
//   - la misma cotización pedida dos veces seguidas no se duplica
//   - una cotización abierta se puede consultar y modificar por folio + datos del cliente

import prisma from '../routes/_db.js'
import { folio } from './folio.js'

const IVA_RATE = 0.16
const DEDUPE_WINDOW_MIN = 15
const CHANNELS = ['TELEGRAM', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'CHAT', 'EMAIL']

export class QuoteValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'QuoteValidationError'
  }
}

// Sin acentos, minúsculas, sin espacios dobles — para comparar "Rojo" con "rojo " o "Azúl".
const norm = (s) =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

const digits = (s) => String(s ?? '').replace(/\D/g, '')
const samePhone = (a, b) => {
  const x = digits(a), y = digits(b)
  return x.length >= 7 && y.length >= 7 && x.slice(-10) === y.slice(-10)
}

// Cantidad mínima de pedido: la menor `minQty` entre las variantes (los proveedores traen una por producto).
export function minQtyOf(product) {
  const mins = (product.variants ?? []).map(v => v.minQty).filter(n => Number.isFinite(n) && n > 0)
  return mins.length ? Math.min(...mins) : 1
}

function resolveChoice(valor, opciones, etiqueta, productName) {
  if (!valor) return null
  if (!opciones.length) return String(valor).trim() // la ficha no define opciones: se guarda tal cual
  const hit = opciones.find(o => norm(o) === norm(valor))
  if (!hit) {
    throw new QuoteValidationError(
      `"${productName}" no tiene ${etiqueta} "${valor}". Disponibles: ${opciones.join(', ')}`,
    )
  }
  return hit
}

// Valida y calcula las líneas. Devuelve { resolvedItems, avisos }.
async function resolveItems(items, clientMarkup) {
  for (const item of items) {
    if (!item.productId) throw new QuoteValidationError('Cada item debe tener productId')
    if (!item.quantity || item.quantity < 1) throw new QuoteValidationError('quantity >= 1 requerido')
  }

  const productIds = [...new Set(items.map(i => i.productId))]
  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, isActive: true, isVisible: true },
    include: { colors: true, variants: true },
  })
  const productMap = Object.fromEntries(products.map(p => [p.id, p]))
  const missing = productIds.filter(id => !productMap[id])
  if (missing.length > 0) throw new QuoteValidationError(`Productos no encontrados: ${missing.join(', ')}`)

  // Técnicas de impresión (Service) — opcional, un servicio por item. El costo se congela en printUnitCost.
  const serviceIds = [...new Set(items.filter(i => i.serviceId).map(i => i.serviceId))]
  const serviceMap = serviceIds.length
    ? Object.fromEntries(
        (await prisma.service.findMany({ where: { id: { in: serviceIds }, isActive: true } })).map(s => [s.id, s]),
      )
    : {}
  const missingServices = serviceIds.filter(id => !serviceMap[id])
  if (missingServices.length > 0) throw new QuoteValidationError(`Técnicas de impresión no encontradas: ${missingServices.join(', ')}`)

  const avisos = []
  const resolvedItems = items.map(item => {
    const product = productMap[item.productId]
    const service = item.serviceId ? serviceMap[item.serviceId] : null

    const min = minQtyOf(product)
    if (item.quantity < min) {
      throw new QuoteValidationError(
        `"${product.name}": el pedido mínimo es de ${min} piezas (se pidieron ${item.quantity}).`,
      )
    }
    if (product.stock != null && item.quantity > product.stock) {
      avisos.push(`"${product.name}": se piden ${item.quantity} piezas y la existencia reportada es ${product.stock}; ventas confirma disponibilidad.`)
    }

    const colorName = resolveChoice(item.color, product.colors.map(c => c.colorName), 'el color', product.name)
    const size = resolveChoice(item.size, [...new Set(product.variants.map(v => v.size).filter(Boolean))], 'la talla', product.name)

    const basePrice = parseFloat(product.basePrice)
    const finalUnitPrice = parseFloat((basePrice * (1 + clientMarkup / 100)).toFixed(2))
    const printUnitCost = service ? parseFloat(parseFloat(service.unitPrice).toFixed(2)) : 0
    return {
      productId: item.productId,
      serviceId: service?.id ?? null,
      quantity: item.quantity,
      unitPrice: finalUnitPrice,
      markup: clientMarkup,
      printTechnique: service?.name ?? null,
      printUnitCost,
      subtotal: parseFloat(((finalUnitPrice + printUnitCost) * item.quantity).toFixed(2)),
      colorName,
      size,
      notes: item.notes ? String(item.notes).trim().slice(0, 500) : null,
    }
  })
  return { resolvedItems, avisos }
}

function totalsOf(resolvedItems) {
  const subtotal = parseFloat(resolvedItems.reduce((sum, i) => sum + i.subtotal, 0).toFixed(2))
  const iva = parseFloat((subtotal * IVA_RATE).toFixed(2))
  return { subtotal, iva, total: parseFloat((subtotal + iva).toFixed(2)) }
}

const QUOTE_INCLUDE = {
  client: true,
  items: { include: { product: { select: { id: true, name: true } }, service: { select: { id: true, name: true } } } },
}

function formatQuote(quote, extra = {}) {
  return {
    quoteId: quote.id,
    folio: folio(quote.id),
    clientId: quote.clientId,
    status: quote.status,
    subtotal: Number(quote.subtotal),
    iva: Number(quote.iva),
    total: Number(quote.total),
    items: quote.items.map(item => ({
      productId: item.productId,
      productName: item.product?.name ?? '',
      serviceId: item.serviceId,
      printTechnique: item.printTechnique,
      quantity: item.quantity,
      unitPrice: parseFloat(item.unitPrice),
      printUnitCost: parseFloat(item.printUnitCost),
      markup: parseFloat(item.markup),
      subtotal: parseFloat(item.subtotal),
      color: item.colorName ?? null,
      size: item.size ?? null,
      notes: item.notes ?? null,
    })),
    createdAt: quote.createdAt.toISOString(),
    ...extra,
  }
}

const itemSignature = (i) =>
  [i.productId, i.quantity, i.serviceId ?? '', norm(i.colorName ?? i.color), norm(i.size), norm(i.notes)].join('|')

export async function createQuote({ customer, channel, items, notes } = {}) {
  if (!customer?.name || !customer?.phone)
    throw new QuoteValidationError('customer.name y customer.phone son requeridos')
  if (!channel || !CHANNELS.includes(channel))
    throw new QuoteValidationError('channel debe ser TELEGRAM, WHATSAPP, FACEBOOK, INSTAGRAM, CHAT o EMAIL')
  if (!Array.isArray(items) || items.length === 0)
    throw new QuoteValidationError('Se requiere al menos un item')

  // Upsert cliente por teléfono
  let client = await prisma.client.findFirst({ where: { phone: customer.phone } })
  if (!client && customer.email) client = await prisma.client.findUnique({ where: { email: customer.email } })
  if (!client) {
    const emailFallback = customer.email || `bot_${customer.phone}@promosolution.mx`
    try {
      // markupPercent no se especifica aquí a propósito: toma el default del
      // schema (33%) — el mismo % de aumento de bienvenida para cualquier
      // cliente nuevo, sea cual sea el canal por el que llegó.
      client = await prisma.client.create({
        data: { name: customer.name.trim(), email: emailFallback, phone: customer.phone, company: customer.company?.trim() ?? null },
      })
    } catch (e) {
      if (e.code === 'P2002') client = await prisma.client.findUnique({ where: { email: customer.email || `bot_${customer.phone}@promosolution.mx` } })
      else throw e
    }
  }

  // El precio siempre sale de basePrice + Client.markupPercent (Category.utilityPercent ya no participa).
  const { resolvedItems, avisos } = await resolveItems(items, parseFloat(client.markupPercent))

  // Anti-duplicado: el mismo cliente pidiendo exactamente lo mismo en los últimos minutos recibe la que ya existe.
  const since = new Date(Date.now() - DEDUPE_WINDOW_MIN * 60 * 1000)
  const recientes = await prisma.quote.findMany({
    where: { clientId: client.id, createdAt: { gte: since }, status: { in: ['DRAFT', 'SENT'] } },
    include: QUOTE_INCLUDE,
    orderBy: { createdAt: 'desc' },
  })
  const firma = resolvedItems.map(itemSignature).sort().join(';')
  const igual = recientes.find(q => q.items.map(itemSignature).sort().join(';') === firma)
  if (igual) return formatQuote(igual, { channel, duplicada: true, avisos })

  const { subtotal, iva, total } = totalsOf(resolvedItems)
  const channelEnum = channel === 'CHAT' ? 'EMAIL' : channel
  const notesText = [notes, `Origen: ${channel}`, customer.company ? `Empresa: ${customer.company}` : null].filter(Boolean).join('\n')

  const quote = await prisma.quote.create({
    data: {
      clientId: client.id,
      channels: [channelEnum],
      subtotal, iva, total,
      status: 'SENT',
      notes: notesText,
      items: { create: resolvedItems },
    },
    include: QUOTE_INCLUDE,
  })
  return formatQuote(quote, { channel, avisos, duplicada: false })
}

// ─── Consultar / modificar por folio ───────────────────────────────────────────
// El folio solo son 6 caracteres: NUNCA basta por sí solo. Hay que dar además el
// correo o el teléfono con que se cotizó, así nadie ve cotizaciones ajenas.

async function findOwnedQuote(folioText, { email, phone } = {}) {
  const suffix = String(folioText ?? '').replace(/^COT-/i, '').trim().toLowerCase()
  if (suffix.length < 4) throw new QuoteValidationError('Folio inválido')
  if (!email && !phone) throw new QuoteValidationError('Para consultar una cotización confirma el correo o el teléfono con que se hizo')

  const candidatas = await prisma.quote.findMany({
    where: { id: { endsWith: suffix } },
    include: QUOTE_INCLUDE,
  })
  const quote = candidatas.find(q =>
    (email && q.client.email && q.client.email.toLowerCase() === String(email).trim().toLowerCase()) ||
    (phone && samePhone(q.client.phone, phone)),
  )
  if (!quote) throw new QuoteValidationError('No encontré una cotización con ese folio para esos datos de contacto')
  return quote
}

export async function consultQuote(folioText, contact) {
  return formatQuote(await findOwnedQuote(folioText, contact))
}

// Reemplaza las líneas de una cotización abierta (DRAFT/SENT) y recalcula totales con el % vigente del cliente.
export async function updateQuoteItems(folioText, contact, items, notes) {
  if (!Array.isArray(items) || items.length === 0) throw new QuoteValidationError('Se requiere al menos un item')
  const quote = await findOwnedQuote(folioText, contact)
  if (!['DRAFT', 'SENT'].includes(quote.status))
    throw new QuoteValidationError(`La cotización ${folio(quote.id)} ya está ${quote.status === 'ACCEPTED' ? 'aceptada' : 'cerrada'}; para cambiarla escribe a ventas@promosolution.com.mx`)

  const { resolvedItems, avisos } = await resolveItems(items, parseFloat(quote.client.markupPercent))
  const { subtotal, iva, total } = totalsOf(resolvedItems)
  const fecha = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })
  const nota = [quote.notes, `Modificada por el cliente vía Julio (${fecha})${notes ? `: ${notes}` : ''}`].filter(Boolean).join('\n')

  const updated = await prisma.$transaction(async tx => {
    await tx.quoteItem.deleteMany({ where: { quoteId: quote.id } })
    return tx.quote.update({
      where: { id: quote.id },
      data: { subtotal, iva, total, notes: nota, status: 'SENT', items: { create: resolvedItems } },
      include: QUOTE_INCLUDE,
    })
  })
  return formatQuote(updated, { avisos, modificada: true })
}
