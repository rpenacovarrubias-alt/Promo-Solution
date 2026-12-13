// Entrega de cotizaciones: carga completa, PDF y correo al cliente.
// Una sola implementación para el botón "Enviar" del panel (routes/quotes.js) y para Julio
// (lib/julio/agent.js) — antes Julio creaba la cotización y nadie la recibía a menos que
// un humano la mandara desde el panel.

import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import prisma from '../routes/_db.js'
import { QuotePdfDocument } from './pdf/quotePdf.js'
import { sendMail } from './mail.js'
import { folio } from './folio.js'

const TEAM_EMAIL = process.env.JULIO_NOTIFY_EMAIL || 'ventas@promosolution.com.mx'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const mxn = (n) => Number(n).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })

export async function loadQuoteFull(id) {
  return prisma.quote.findUnique({
    where: { id },
    include: {
      client: true,
      seller: { select: { name: true } },
      items: {
        include: {
          product: {
            include: {
              images: { orderBy: { isPrimary: 'desc' }, take: 1 },
              provider: { select: { name: true } },
            },
          },
          service: true,
        },
      },
    },
  })
}

export async function loadPdfLogo() {
  const configRows = await prisma.config.findMany({
    where: { key: { in: ['logos.principal', 'logos.secundario', 'logos.uso.pdf'] } },
  })
  const cfg = Object.fromEntries(configRows.map((r) => [r.key, r.value]))
  return (cfg['logos.uso.pdf'] === 'Secundario' ? cfg['logos.secundario'] : cfg['logos.principal']) || null
}

export async function renderQuotePdf(quote) {
  const logoUrl = await loadPdfLogo()
  return renderToBuffer(React.createElement(QuotePdfDocument, { quote, logoUrl }))
}

// Los clientes sin correo se guardan con bot_<tel>@promosolution.mx (ver lib/quotes.js): no es una bandeja real.
export const hasRealEmail = (email) => !!email && !/^bot_.*@promosolution\.mx$/i.test(email)

// Manda el PDF al correo del cliente. Devuelve true/false; no cambia el estado de la cotización.
export async function emailQuoteToClient(quote, pdfBuffer, { modified = false } = {}) {
  const f = folio(quote.id)
  return sendMail({
    to: quote.client.email,
    subject: `Cotización ${f}${modified ? ' (actualizada)' : ''} — Promo Solution`,
    html: `
      <p>Hola ${esc(quote.client.name)},</p>
      <p>Adjuntamos tu cotización <strong>${f}</strong>${modified ? ' actualizada' : ''} por un total de ${mxn(quote.total)}.</p>
      <p>Cualquier duda, responde este correo y con gusto te apoyamos.</p>
    `,
    account: 'ventas',
    attachments: [{ filename: `${f}.pdf`, content: pdfBuffer }],
  })
}

async function notifyTeam(quote, pdfBuffer, { channel, modified }) {
  const f = folio(quote.id)
  const lineas = quote.items.map(i => {
    const extra = [i.colorName && `color ${i.colorName}`, i.size && `talla ${i.size}`, i.printTechnique, i.notes].filter(Boolean).join(' · ')
    return `<li>${i.quantity} × ${esc(i.product?.name ?? 'Item')}${extra ? ` — ${esc(extra)}` : ''}</li>`
  }).join('')
  return sendMail({
    to: TEAM_EMAIL,
    subject: `[Julio] Cotización ${f}${modified ? ' modificada' : ''} — ${quote.client.name} (${mxn(quote.total)})`,
    html: `
      <p>Julio ${modified ? 'modificó' : 'generó'} la cotización <strong>${f}</strong> por ${channel}.</p>
      <p><strong>${esc(quote.client.name)}</strong><br>${esc(quote.client.company ?? '')}<br>WhatsApp: ${esc(quote.client.phone)}<br>Correo: ${esc(quote.client.email)}</p>
      <ul>${lineas}</ul>
      <p>Total con IVA: <strong>${mxn(quote.total)}</strong></p>
    `,
    account: 'ventas',
    attachments: [{ filename: `${f}.pdf`, content: pdfBuffer }],
  })
}

// Entrega lo que Julio acaba de crear/modificar: PDF + correo al cliente + aviso al equipo.
// NUNCA lanza: si algo falla la cotización ya existe y Julio lo sabe por `emailed`/`pdf`.
export async function deliverQuote(quoteId, { channel, modified = false } = {}) {
  try {
    const quote = await loadQuoteFull(quoteId)
    if (!quote) return { emailed: false, pdf: null }
    const buffer = await renderQuotePdf(quote)

    const emailed = hasRealEmail(quote.client.email) ? await emailQuoteToClient(quote, buffer, { modified }) : false
    await notifyTeam(quote, buffer, { channel, modified }).catch(e => console.error('[deliverQuote notifyTeam]', e))

    if (emailed && !quote.channels.includes('EMAIL')) {
      await prisma.quote.update({ where: { id: quote.id }, data: { channels: [...quote.channels, 'EMAIL'] } })
    }
    return { emailed, pdf: { filename: `${folio(quote.id)}.pdf`, buffer } }
  } catch (e) {
    console.error('[deliverQuote]', e)
    return { emailed: false, pdf: null }
  }
}
