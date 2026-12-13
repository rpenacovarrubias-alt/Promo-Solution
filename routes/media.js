import { Router } from 'express'
import prisma from './_db.js'

// GET /api/media/:id — sirve una imagen subida desde el panel. Pública a propósito: la carga el
// navegador de cualquier visitante del sitio. El contenido ya se validó como imagen al subirlo.
const router = Router()

router.get('/:id', async (req, res) => {
  if (!/^[a-z0-9]{20,40}$/i.test(req.params.id)) return res.sendStatus(404)
  try {
    const m = await prisma.productMedia.findUnique({ where: { id: req.params.id } })
    if (!m) return res.sendStatus(404)
    res.setHeader('Content-Type', m.mimeType)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') // el id nunca cambia de contenido
    res.send(Buffer.from(m.data))
  } catch (e) {
    console.error('[media GET]', e)
    res.sendStatus(500)
  }
})

export default router
