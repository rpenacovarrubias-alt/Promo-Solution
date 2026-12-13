// Pendientes que Julio le deja al equipo:
//   HUMAN → el cliente pide hablar con una persona, o Julio no puede resolver (queja, tema fuera de su alcance).
//   GAP   → pregunta que la base de conocimiento no supo contestar (para completarla).
// Se guardan en JulioEscalation (se ven y se resuelven desde el panel) y los HUMAN además llegan por correo.

import prisma from '../../routes/_db.js'
import { sendMail } from '../mail.js'

const TEAM_EMAIL = process.env.JULIO_NOTIFY_EMAIL || 'ventas@promosolution.com.mx'
const DEDUPE_MIN = 30
const ROLE_LABEL = { USER: 'Cliente', ASSISTANT: 'Julio' }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

async function transcriptOf(sessionId) {
  const rows = await prisma.julioMessage.findMany({
    where: { sessionId, role: { in: ['USER', 'ASSISTANT'] } },
    orderBy: { createdAt: 'desc' },
    take: 14,
  })
  return rows.reverse().map(r => `${ROLE_LABEL[r.role]}: ${r.content}`).join('\n').slice(-6000)
}

export async function registrarPendiente({ kind, sessionId, channel, summary, contact = {} }) {
  const resumen = String(summary ?? '').trim().slice(0, 1000)
  if (!resumen) return { ok: false, error: 'Falta el resumen' }
  const dbChannel = channel === 'CHAT' ? 'EMAIL' : channel // mismo criterio que memory.js

  // Julio a veces llama la tool dos veces seguidas: un solo pendiente abierto por sesión y tipo.
  const since = new Date(Date.now() - DEDUPE_MIN * 60 * 1000)
  const abierto = await prisma.julioEscalation.findFirst({
    where: { sessionId, kind, status: 'OPEN', createdAt: { gte: since } },
  })
  if (abierto) return { ok: true, id: abierto.id, repetido: true }

  const row = await prisma.julioEscalation.create({
    data: {
      kind, sessionId, channel: dbChannel, summary: resumen,
      contactName: contact.name?.trim() || null,
      contactPhone: contact.phone?.trim() || null,
      contactEmail: contact.email?.trim() || null,
      transcript: await transcriptOf(sessionId),
    },
  })

  if (kind === 'HUMAN') {
    sendMail({
      to: TEAM_EMAIL,
      subject: `[Julio] Un cliente necesita atención humana${contact.name ? ` — ${contact.name}` : ''}`,
      html: `
        <p><strong>Motivo:</strong> ${esc(resumen)}</p>
        <p>Canal: ${esc(channel)}<br>Nombre: ${esc(contact.name ?? '—')}<br>WhatsApp: ${esc(contact.phone ?? '—')}<br>Correo: ${esc(contact.email ?? '—')}</p>
        <p><strong>Conversación reciente:</strong></p>
        <pre style="white-space:pre-wrap;font-family:inherit">${esc(row.transcript)}</pre>
      `,
      account: 'ventas',
    }).catch(e => console.error('[escalation mail]', e))
  }
  return { ok: true, id: row.id }
}
