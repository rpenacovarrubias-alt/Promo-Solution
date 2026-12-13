import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { CheckCircle2, UserRound, HelpCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'

// Lo que Julio le deja al equipo: clientes que piden a una persona (HUMAN) y preguntas que la
// base de conocimiento no supo contestar (GAP). Ver lib/julio/escalation.js.

interface Pendiente {
  id: string
  kind: 'HUMAN' | 'GAP'
  status: 'OPEN' | 'RESOLVED'
  channel: string
  summary: string
  contactName: string | null
  contactPhone: string | null
  contactEmail: string | null
  transcript: string | null
  createdAt: string
}

const CHANNEL: Record<string, string> = { TELEGRAM: 'Telegram', WHATSAPP: 'WhatsApp', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', EMAIL: 'Chat web' }

export default function PendientesJulio() {
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN')
  const [rows, setRows] = useState<Pendiente[]>([])
  const [abiertos, setAbiertos] = useState(0)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/julio-pendientes?status=${status}`)
      if (!res.ok) throw new Error()
      const json = await res.json()
      setRows(json.data)
      setAbiertos(json.abiertos)
    } catch {
      toast.error('Error al cargar los pendientes')
    } finally {
      setLoading(false)
    }
  }, [status])

  useEffect(() => { setLoading(true); load() }, [load])

  const resolver = async (id: string) => {
    const res = await fetch(`/api/julio-pendientes/${id}/resolver`, { method: 'PUT' })
    if (!res.ok) return toast.error('No se pudo marcar como resuelto')
    toast.success('Marcado como resuelto')
    load()
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Pendientes de Julio</h1>
        <p className="text-muted-foreground">Clientes que necesitan a una persona y preguntas que Julio no supo responder.</p>
      </div>

      <div className="flex gap-2">
        <Button variant={status === 'OPEN' ? 'default' : 'outline'} size="sm" onClick={() => setStatus('OPEN')}>
          Abiertos{abiertos > 0 && ` (${abiertos})`}
        </Button>
        <Button variant={status === 'RESOLVED' ? 'default' : 'outline'} size="sm" onClick={() => setStatus('RESOLVED')}>Resueltos</Button>
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl border bg-muted/30" />
      ) : rows.length === 0 ? (
        <div className="rounded-xl border bg-card py-14 text-center text-sm text-muted-foreground">
          {status === 'OPEN' ? 'Nada pendiente.' : 'Todavía no hay pendientes resueltos.'}
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map(p => {
            const Icon = p.kind === 'HUMAN' ? UserRound : HelpCircle
            const contacto = [p.contactName, p.contactPhone, p.contactEmail].filter(Boolean).join(' · ')
            return (
              <li key={p.id} className="rounded-xl border bg-card p-4">
                <div className="flex items-start gap-3">
                  <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${p.kind === 'HUMAN' ? 'bg-amber-50 text-amber-700' : 'bg-sky-50 text-sky-700'}`}>
                    <Icon className="h-4 w-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-muted-foreground">
                      {p.kind === 'HUMAN' ? 'Pide atención humana' : 'Pregunta sin respuesta'} · {CHANNEL[p.channel] ?? p.channel} · {new Date(p.createdAt).toLocaleString('es-MX')}
                    </div>
                    <p className="mt-1 text-sm font-medium">{p.summary}</p>
                    {contacto && <p className="mt-1 text-sm text-muted-foreground">{contacto}</p>}
                    {p.transcript && (
                      <details className="mt-2 text-sm">
                        <summary className="cursor-pointer text-muted-foreground">Ver conversación</summary>
                        <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 font-sans text-xs">{p.transcript}</pre>
                      </details>
                    )}
                  </div>
                  {p.status === 'OPEN' && (
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => resolver(p.id)}>
                      <CheckCircle2 className="mr-1.5 h-4 w-4" />Resuelto
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
