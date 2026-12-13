import { Router } from 'express'
import prisma from './_db.js'

// Pendientes que Julio deja al equipo (ver lib/julio/escalation.js):
// HUMAN = cliente que necesita a una persona · GAP = pregunta sin respuesta en la base de conocimiento.
const router = Router()

router.get('/', async (req, res) => {
  const status = req.query.status === 'RESOLVED' ? 'RESOLVED' : 'OPEN'
  try {
    const [data, abiertos] = await Promise.all([
      prisma.julioEscalation.findMany({ where: { status }, orderBy: { createdAt: 'desc' }, take: 200 }),
      prisma.julioEscalation.count({ where: { status: 'OPEN' } }),
    ])
    res.json({ data, abiertos })
  } catch (e) {
    console.error('[julio-pendientes GET]', e)
    res.status(500).json({ error: 'Error al cargar los pendientes' })
  }
})

router.put('/:id/resolver', async (req, res) => {
  try {
    const row = await prisma.julioEscalation.update({
      where: { id: req.params.id },
      data: { status: 'RESOLVED', resolvedAt: new Date() },
    })
    res.json(row)
  } catch (e) {
    if (e.code === 'P2025') return res.status(404).json({ error: 'Pendiente no encontrado' })
    console.error('[julio-pendientes PUT]', e)
    res.status(500).json({ error: 'Error al resolver el pendiente' })
  }
})

export default router
