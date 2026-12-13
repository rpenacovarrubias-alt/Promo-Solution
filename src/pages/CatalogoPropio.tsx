import { useState, useEffect, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { Plus, Pencil, Trash2, Search, FileDown, FileUp, ImagePlus, Package, AlertTriangle, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'

// Catálogo propio de Promosolution: proveedor MANUAL con la misma ficha que los proveedores con API,
// capturado a mano o importado desde Excel (ver lib/adapters/ownCatalog.js para el formato).

interface Cat { id: string; name: string; parentId: string | null }
interface Meta { categories: Cat[]; collections: { code: string; name: string }[] }
interface OwnProduct {
  id: string
  externalId: string
  name: string
  description: string | null
  basePrice: string
  stock: number | null
  isActive: boolean
  isFeatured: boolean
  printArea: string | null
  suggestedTechniques: string | null
  category: { id: string; name: string; parentId: string | null; parent: { name: string } | null } | null
  images: { url: string; isPrimary: boolean }[]
  colors: { colorName: string; hex: string | null }[]
  variants: { size: string | null; material: string | null; minQty: number }[]
  collections: { collection: { code: string; name: string } }[]
}

interface FormState {
  code: string; name: string; description: string
  category: string; subcategory: string
  basePrice: string; stock: string
  imageMain: string; imagesExtra: string
  colors: string; sizes: string; material: string; minQty: string
  printArea: string; suggestedTechniques: string
  collections: string[]
  isActive: boolean; isFeatured: boolean
}

const EMPTY: FormState = {
  code: '', name: '', description: '', category: '', subcategory: '', basePrice: '', stock: '',
  imageMain: '', imagesExtra: '', colors: '', sizes: '', material: '', minQty: '1',
  printArea: '', suggestedTechniques: '', collections: [], isActive: true, isFeatured: false,
}

const money = (v: string | number) => `$${parseFloat(String(v)).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean)
const list = (s: string) => s.split(/[,|\n]/).map(x => x.trim()).filter(Boolean)

function toForm(p: OwnProduct): FormState {
  const parent = p.category?.parent?.name
  const minQty = Math.min(...p.variants.map(v => v.minQty), Infinity)
  return {
    code: p.externalId, name: p.name, description: p.description ?? '',
    category: parent ?? p.category?.name ?? '', subcategory: parent ? (p.category?.name ?? '') : '',
    basePrice: String(parseFloat(p.basePrice)), stock: p.stock == null ? '' : String(p.stock),
    imageMain: p.images.find(i => i.isPrimary)?.url ?? '',
    imagesExtra: p.images.filter(i => !i.isPrimary).map(i => i.url).join('\n'),
    colors: p.colors.map(c => (c.hex ? `${c.colorName}=${c.hex}` : c.colorName)).join('\n'),
    sizes: [...new Set(p.variants.map(v => v.size).filter(Boolean))].join(', '),
    material: p.variants.find(v => v.material)?.material ?? '',
    minQty: String(Number.isFinite(minQty) ? minQty : 1),
    printArea: p.printArea ?? '', suggestedTechniques: p.suggestedTechniques ?? '',
    collections: p.collections.map(c => c.collection.code),
    isActive: p.isActive, isFeatured: p.isFeatured,
  }
}

const fieldClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'

function Field({ label, hint, children, required }: { label: string; hint?: string; children: React.ReactNode; required?: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}{required && <span className="text-destructive"> *</span>}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export default function CatalogoPropio() {
  const [products, setProducts] = useState<OwnProduct[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [meta, setMeta] = useState<Meta>({ categories: [], collections: [] })

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<OwnProduct | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<OwnProduct | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [imagesOpen, setImagesOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/catalogo-propio?page=${page}&limit=30${query ? `&search=${encodeURIComponent(query)}` : ''}`)
      if (!res.ok) throw new Error()
      const json = await res.json()
      setProducts(json.data)
      setTotal(json.pagination.total)
      setPages(json.pagination.totalPages || 1)
    } catch {
      toast.error('Error al cargar el catálogo propio')
    } finally {
      setLoading(false)
    }
  }, [page, query])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/catalogo-propio/meta').then(r => r.json()).then(setMeta).catch(() => toast.error('No se pudieron cargar categorías'))
  }, [])

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm(f => ({ ...f, [k]: v }))
  const mainCats = meta.categories.filter(c => !c.parentId)
  const subCats = meta.categories.filter(c => c.parentId === mainCats.find(m => m.name === form.category)?.id)

  const openCreate = () => { setEditing(null); setForm(EMPTY); setFormOpen(true) }
  const openEdit = (p: OwnProduct) => { setEditing(p); setForm(toForm(p)); setFormOpen(true) }

  const save = async () => {
    setSaving(true)
    try {
      const body = {
        ...form,
        imagesExtra: lines(form.imagesExtra),
        colors: lines(form.colors),
        sizes: list(form.sizes),
      }
      const res = await fetch(editing ? `/api/catalogo-propio/${editing.id}` : '/api/catalogo-propio', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error)
      toast.success(editing ? 'Producto actualizado' : 'Producto creado')
      ;(json.warnings ?? []).forEach((w: string) => toast.warning(w))
      setFormOpen(false)
      load()
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : 'Error al guardar')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!deleting) return
    try {
      const res = await fetch(`/api/catalogo-propio/${deleting.id}`, { method: 'DELETE' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error)
      toast.success(json.deactivated ? 'Tiene cotizaciones: se desactivó en lugar de borrarse' : 'Producto eliminado')
      setDeleting(null)
      load()
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : 'Error al eliminar')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Catálogo propio</h1>
          <p className="text-muted-foreground">
            Productos de Promosolution con la misma ficha que los de proveedores. Se capturan aquí o se importan desde Excel.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <a href="/api/catalogo-propio/template.xlsx" download>
              <FileDown className="mr-2 h-4 w-4" />Plantilla Excel
            </a>
          </Button>
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            <FileUp className="mr-2 h-4 w-4" />Importar Excel
          </Button>
          <Button variant="outline" onClick={() => setImagesOpen(true)}>
            <ImagePlus className="mr-2 h-4 w-4" />Subir imágenes
          </Button>
          <Button onClick={openCreate}>
            <Plus className="mr-2 h-4 w-4" />Nuevo producto
          </Button>
        </div>
      </div>

      <form className="relative max-w-md" onSubmit={e => { e.preventDefault(); setPage(1); setQuery(search.trim()) }}>
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-9" placeholder="Buscar por nombre o código…" value={search} onChange={e => setSearch(e.target.value)} />
      </form>

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl border bg-muted/30" />
      ) : products.length === 0 ? (
        <div className="rounded-xl border bg-card py-14 text-center text-sm text-muted-foreground">
          <Package className="mx-auto mb-3 h-8 w-8 opacity-40" strokeWidth={1.5} />
          {query ? 'Sin resultados para esa búsqueda.' : 'Aún no hay productos propios. Crea uno o importa tu Excel.'}
        </div>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {products.map(p => {
            const img = p.images.find(i => i.isPrimary)?.url ?? p.images[0]?.url
            const cat = [p.category?.parent?.name, p.category?.name].filter(Boolean).join(' › ')
            return (
              <li key={p.id} className="flex items-center gap-3 p-3 sm:gap-4 sm:p-4">
                {img
                  ? <img src={img} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-lg border object-cover" />
                  : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground"><Package className="h-5 w-5" strokeWidth={1.5} /></span>}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{p.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {p.externalId}{cat && ` · ${cat}`}{p.colors.length > 0 && ` · ${p.colors.length} colores`}
                  </div>
                </div>
                <div className="hidden text-right sm:block">
                  <div className="text-sm font-semibold tabular-nums">{money(p.basePrice)}</div>
                  <div className="text-xs text-muted-foreground">{p.stock == null ? 'sin existencia' : `${p.stock} pzas`}</div>
                </div>
                <span className={`hidden rounded-full px-2 py-0.5 text-xs font-medium md:inline ${p.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                  {p.isActive ? 'Activo' : 'Inactivo'}
                </span>
                <div className="flex shrink-0">
                  <Button size="icon" variant="ghost" className="h-10 w-10" aria-label={`Editar ${p.name}`} onClick={() => openEdit(p)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" className="h-10 w-10 text-destructive" aria-label={`Eliminar ${p.name}`} onClick={() => setDeleting(p)}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>{total} productos</span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Anterior</Button>
            <span>{page} / {pages}</span>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Siguiente</Button>
          </div>
        </div>
      )}

      {/* Alta / edición */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? 'Editar producto' : 'Nuevo producto'}</DialogTitle>
            <DialogDescription>Los campos marcados con * son obligatorios. Sin imagen o sin precio el producto queda inactivo.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Código" required hint={editing ? 'No se puede cambiar.' : 'Único por producto, ej. PS-0001.'}>
              <Input value={form.code} onChange={e => set('code', e.target.value)} disabled={!!editing} placeholder="PS-0001" />
            </Field>
            <Field label="Nombre" required>
              <Input value={form.name} onChange={e => set('name', e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Descripción" hint="Julio busca también aquí: menciona material y usos.">
                <Textarea rows={3} value={form.description} onChange={e => set('description', e.target.value)} />
              </Field>
            </div>
            <Field label="Categoría" required>
              <select className={fieldClass} value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value, subcategory: '' }))}>
                <option value="">Selecciona…</option>
                {mainCats.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Subcategoría">
              <select className={fieldClass} value={form.subcategory} onChange={e => set('subcategory', e.target.value)} disabled={!subCats.length}>
                <option value="">{subCats.length ? 'Sin subcategoría' : '—'}</option>
                {subCats.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Precio base (MXN)" required hint="Por pieza, sin IVA y sin utilidad.">
              <Input inputMode="decimal" value={form.basePrice} onChange={e => set('basePrice', e.target.value)} placeholder="185.00" />
            </Field>
            <Field label="Existencia" hint="Vacío = sin dato.">
              <Input inputMode="numeric" value={form.stock} onChange={e => set('stock', e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Imagen principal (URL)" required>
                <Input value={form.imageMain} onChange={e => set('imageMain', e.target.value)} placeholder="https://…" />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Imágenes extra" hint="Una URL por línea.">
                <Textarea rows={2} value={form.imagesExtra} onChange={e => set('imagesExtra', e.target.value)} />
              </Field>
            </div>
            <Field label="Colores" hint="Uno por línea. Opcional nombre=#hex. Julio solo cotiza estos.">
              <Textarea rows={3} value={form.colors} onChange={e => set('colors', e.target.value)} placeholder={'Blanco=#FFFFFF\nAzul marino=#1B2A49'} />
            </Field>
            <div className="space-y-4">
              <Field label="Tallas" hint="Separadas por coma. Julio solo cotiza estas.">
                <Input value={form.sizes} onChange={e => set('sizes', e.target.value)} placeholder="S, M, L, XL" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Material"><Input value={form.material} onChange={e => set('material', e.target.value)} /></Field>
                <Field label="Cant. mínima"><Input inputMode="numeric" value={form.minQty} onChange={e => set('minQty', e.target.value)} /></Field>
              </div>
            </div>
            <Field label="Área de impresión" hint="Dónde y de qué tamaño se personaliza.">
              <Input value={form.printArea} onChange={e => set('printArea', e.target.value)} placeholder="Pecho 10x10 cm; espalda 30x40 cm" />
            </Field>
            <Field label="Técnicas sugeridas" hint="Los costos se manejan en Servicios.">
              <Input value={form.suggestedTechniques} onChange={e => set('suggestedTechniques', e.target.value)} placeholder="Bordado, Vinil textil" />
            </Field>
            {meta.collections.length > 0 && (
              <div className="sm:col-span-2">
                <Field label="Recomendaciones">
                  <div className="flex flex-wrap gap-1.5">
                    {meta.collections.map(c => {
                      const on = form.collections.includes(c.code)
                      return (
                        <button
                          key={c.code}
                          type="button"
                          aria-pressed={on}
                          onClick={() => set('collections', on ? form.collections.filter(x => x !== c.code) : [...form.collections, c.code])}
                          className={`min-h-9 rounded-full border px-3 text-xs transition-colors ${on ? 'border-navy bg-navy text-white' : 'hover:bg-muted'}`}
                        >{c.name}</button>
                      )
                    })}
                  </div>
                </Field>
              </div>
            )}
            <div className="flex items-center gap-6 sm:col-span-2">
              <label className="flex items-center gap-2 text-sm font-medium"><Switch checked={form.isActive} onCheckedChange={v => set('isActive', v)} />Activo</label>
              <label className="flex items-center gap-2 text-sm font-medium"><Switch checked={form.isFeatured} onCheckedChange={v => set('isFeatured', v)} />Destacado</label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)}>Cancelar</Button>
            <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : editing ? 'Actualizar' : 'Crear'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Eliminar */}
      <Dialog open={!!deleting} onOpenChange={o => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Eliminar producto</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            ¿Eliminar <strong>{deleting?.name}</strong>? Si ya aparece en cotizaciones se desactiva en lugar de borrarse.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>Cancelar</Button>
            <Button variant="destructive" onClick={remove}>Eliminar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {imagesOpen && <ImagesDialog onClose={() => setImagesOpen(false)} onDone={load} />}
      {importOpen && <ImportDialog onClose={() => setImportOpen(false)} onDone={() => { setPage(1); load() }} />}
    </div>
  )
}

// ── Importar Excel: primero vista previa (no guarda), luego aplicar ─────────────
interface ImportResult {
  total: number; created: number; updated: number
  errors: { row: number; code: string; message: string }[]
  warnings: { row: number; code: string; message: string }[]
  dryRun: boolean
}

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ImportResult | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const run = async (dryRun: boolean, b64 = file) => {
    if (!b64) return
    setBusy(true)
    try {
      const res = await fetch('/api/catalogo-propio/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: b64, dryRun }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error)
      setResult(json)
      if (!dryRun) {
        toast.success(`${json.created} creados · ${json.updated} actualizados`)
        onDone()
        onClose()
      }
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : 'Error al importar')
    } finally {
      setBusy(false)
    }
  }

  const pick = (f?: File) => {
    if (!f) return
    if (f.size > 1.4 * 1024 * 1024) return toast.error('El archivo pesa más de 1.4 MB: divídelo en varios')
    const reader = new FileReader()
    reader.onload = () => {
      const b64 = String(reader.result).split(',')[1] ?? ''
      setFile(b64); setName(f.name); setResult(null)
      run(true, b64)
    }
    reader.readAsDataURL(f)
  }

  const valid = result ? result.created + result.updated : 0

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Importar productos desde Excel</DialogTitle>
          <DialogDescription>Usa la plantilla. Se muestra una vista previa y no se guarda nada hasta que confirmes.</DialogDescription>
        </DialogHeader>

        <input ref={input} type="file" accept=".xlsx,.xls" className="hidden" onChange={e => pick(e.target.files?.[0])} />
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="flex min-h-24 w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-sm text-muted-foreground transition-colors hover:bg-muted/50"
        >
          <FileUp className="h-5 w-5" strokeWidth={1.5} />
          {name || 'Elegir archivo .xlsx'}
        </button>

        {busy && !result && <p className="text-sm text-muted-foreground">Revisando el archivo…</p>}

        {result && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <Stat n={result.created} label="Nuevos" />
              <Stat n={result.updated} label="Actualizan" />
              <Stat n={result.errors.length} label="Con error" bad={result.errors.length > 0} />
            </div>
            {result.errors.length > 0 && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-destructive"><AlertTriangle className="h-4 w-4" />Corrige estas filas en el Excel (o impórtalas sin ellas)</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
                  {result.errors.map(e => <li key={e.row}><strong>Fila {e.row}</strong>{e.code && ` (${e.code})`}: {e.message}</li>)}
                </ul>
              </div>
            )}
            {result.warnings.length > 0 && (
              <ul className="space-y-1 text-xs text-amber-700">
                {result.warnings.slice(0, 8).map((w, i) => <li key={i}>Fila {w.row} ({w.code}): {w.message}</li>)}
              </ul>
            )}
            {valid > 0 && result.errors.length === 0 && (
              <p className="flex items-center gap-1.5 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4" />Todo en orden, listo para aplicar.</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button disabled={busy || !result || valid === 0} onClick={() => run(false)}>
            {busy && result ? 'Importando…' : result?.errors.length ? `Importar ${valid} válidos` : 'Aplicar importación'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Stat({ n, label, bad }: { n: number; label: string; bad?: boolean }) {
  return (
    <div className="rounded-lg border p-3">
      <div className={`text-xl font-semibold tabular-nums ${bad ? 'text-destructive' : ''}`}>{n}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  )
}

// ── Subir imágenes desde una carpeta del equipo ─────────────────────────────────
// El nombre de cada archivo dice a qué producto va: CODIGO.jpg = principal, CODIGO_2.jpg = extra.
// Cada foto se reduce aquí en el navegador (máx. 1600 px, JPEG) antes de enviarla.
interface ImgResult { status: 'asignada' | 'sin_producto' | 'error'; file: string; message?: string; code?: string; role?: string; product?: string; activated?: boolean }

const MAX_SIDE = 1600

async function compress(file: File): Promise<string> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * k)
  canvas.height = Math.round(bmp.height * k)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff' // los PNG con fondo transparente quedarían negros en JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  const blob: Blob = await new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('No se pudo reducir'))), 'image/jpeg', 0.85))
  return new Promise((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).split(',')[1] ?? '')
    r.onerror = () => no(new Error('No se pudo leer'))
    r.readAsDataURL(blob)
  })
}

function ImagesDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [results, setResults] = useState<ImgResult[]>([])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const busy = progress !== null && progress.done < progress.total

  const run = async (files: File[]) => {
    const imgs = files.filter(f => f.type.startsWith('image/'))
    if (!imgs.length) return toast.error('No elegiste imágenes')
    setResults([]); setProgress({ done: 0, total: imgs.length })
    for (const f of imgs) {
      let r: ImgResult
      try {
        const data = await compress(f)
        const res = await fetch('/api/catalogo-propio/media', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: f.name, data }),
        })
        const json = await res.json().catch(() => ({}))
        r = res.ok || json.status ? { file: f.name, ...json } : { file: f.name, status: 'error', message: json.error ?? 'Error al subir' }
      } catch {
        r = { file: f.name, status: 'error', message: 'No se pudo procesar el archivo' }
      }
      setResults(prev => [...prev, r])
      setProgress(p => (p ? { ...p, done: p.done + 1 } : p))
    }
    onDone()
  }

  const ok = results.filter(r => r.status === 'asignada').length
  const bad = results.length - ok

  return (
    <Dialog open onOpenChange={o => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Subir imágenes desde tu computadora</DialogTitle>
          <DialogDescription>
            Nombra cada archivo con el código del producto: <code>MCLSU0104.jpg</code> es la imagen principal y <code>MCLSU0104_2.jpg</code>, <code>_3</code>… son extras.
            Un producto inactivo que reciba su imagen principal y tenga precio se activa solo.
          </DialogDescription>
        </DialogHeader>

        <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={e => { const f = Array.from(e.target.files ?? []); e.target.value = ''; run(f) }} />
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          className="flex min-h-24 w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-sm text-muted-foreground transition-colors hover:bg-muted/50 disabled:opacity-60"
        >
          <ImagePlus className="h-5 w-5" strokeWidth={1.5} />
          {busy ? `Subiendo ${progress!.done + 1} de ${progress!.total}…` : 'Elegir imágenes (puedes seleccionar varias con Ctrl+A en la carpeta)'}
        </button>

        {results.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm">
              <span className="font-medium text-emerald-700">{ok} asignadas</span>
              {bad > 0 && <span className="ml-3 font-medium text-destructive">{bad} con problema</span>}
            </p>
            <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border p-3 text-xs">
              {results.map((r, i) => (
                <li key={i} className={r.status === 'asignada' ? '' : 'text-destructive'}>
                  <strong>{r.file}</strong>{' → '}
                  {r.status === 'asignada'
                    ? `${r.product} (${r.role}${r.activated ? ', producto activado' : ''})`
                    : r.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>{results.length ? 'Cerrar' : 'Cancelar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
