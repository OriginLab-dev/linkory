import { productDetailPath, receiptDetailPath, supplierDetailPath } from './workspace-routes'
import { WorkspaceNotFound } from './WorkspaceNotFound'
import { StockAdjustment } from './StockAdjustment'
import { WorkspacePagination } from './WorkspacePagination'
import { useWorkspacePage } from './auth'
import { AccessDenied } from './WorkerOverview'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { workspaceMutation, workspaceRequest } from './auth'
import type { Workspace } from './auth'
import { navigateWithSuccess, notifySuccess } from './toast'
import './Operations.css'

type Location = { id: string; name: string }
type Sku = {
  _id: string
  productId: string
  skuCode: string
  variantLabel?: string
  barcode?: string
  sellingPriceMinor: number
  costPriceMinor?: number
  taxRateBps?: number
  hsn?: string
  reorderLevel: number
  isArchived: boolean
  quantity: number
  openingAvailable?: boolean
  status?: 'out' | 'low' | 'in_stock'
  productName?: string
  category?: string
  unit?: string
}
type Product = {
  _id: string
  name: string
  category: string
  unit: string
  description?: string
  attributes: Record<string, string>
  hasVariants: boolean
  isArchived: boolean
  skus: Sku[]
}
type Supplier = {
  _id: string
  name: string
  contactName?: string
  phone?: string
  email?: string
  category?: string
  address?: string
  gstin?: string
  notes?: string
  isArchived: boolean
}
type Movement = {
  _id: string
  skuId: string
  type: string
  quantityDelta: number
  damagedQuantity?: number
  countedQuantity?: number
  balanceAfter: number
  sourceType: string
  sourceId: string
  sourceRef: string
  saleId?: string
  actorName: string
  locationName: string
  createdAt: string
  note?: string
  skuCode?: string
  productName?: string
}
type ReceiptItem = {
  skuId: string
  skuCode: string
  productName: string
  variantLabel?: string
  quantity: number
  unitCostMinor?: number
}
type Receipt = {
  _id: string
  receiptNumber: string
  supplierId: string
  supplierName: string
  supplierReference?: string
  receivedAt: string
  notes?: string
  items: ReceiptItem[]
  totalQuantity: number
  totalCostMinor?: number
  actorUserId: string
}
type Remote<T> = { data: T | null; loading: boolean; error: string; refresh: () => void }

function useRemote<T>(route: string | null): Remote<T> {
  const [version, setVersion] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; data: T | null; error: string } | null>(null)
  const key = route === null ? '' : `${route}\u0000${version}`

  useEffect(() => {
    if (route === null) return
    let active = true
    workspaceRequest<T>(route).then((result) => {
      if (active) setSnapshot({ key, data: result, error: '' })
    }).catch((failure: unknown) => {
      if (active) setSnapshot({
        key,
        data: null,
        error: failure instanceof Error ? failure.message : 'Could not load this page.',
      })
    })
    return () => { active = false }
  }, [route, version, key])

  if (route === null) {
    return {
      data: null,
      loading: false,
      error: '',
      refresh: () => setVersion((currentVersion) => currentVersion + 1),
    }
  }
  const current = snapshot?.key === key ? snapshot : null
  return {
    data: current?.data ?? null,
    loading: current === null,
    error: current?.error ?? '',
    refresh: () => setVersion((currentVersion) => currentVersion + 1),
  }
}

function useAction() {
  const lock = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function run(action: () => Promise<unknown>) {
    if (lock.current) return false
    lock.current = true
    setPending(true)
    setError('')
    setMessage('')
    try {
      await action()
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your changes.')
      return false
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  return { pending, error, message, setMessage, run }
}

function FeaturePage({ title, intro, actions, children }: { title?: string; intro?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="operation-page">
      <header className="operation-heading">
        <div>{title && <h2>{title}</h2>}{intro && <p>{intro}</p>}</div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

function ErrorNotice({ message, retry }: { message?: string; retry?: () => void }) {
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message && !retry) notice.current?.focus()
  }, [message, retry])
  return message ? <div>
    <p className="form-status" role="alert" tabIndex={-1} ref={notice}>{message}</p>
    {retry && <button className="button cancel-sign-in" type="button" onClick={retry}>Try again</button>}
  </div> : null
}

function LoadingNotice() {
  return <p className="operation-notice" role="status">Loading…</p>
}

function EmptyNotice({ children }: { children: ReactNode }) {
  return <p className="operation-notice">{children}</p>
}


function money(minor: number | undefined) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format((minor ?? 0) / 100)
}

function withLocation(route: string, locationId: string) {
  if (!locationId) return route
  const separator = route.includes('?') ? '&' : '?'
  return `${route}${separator}locationId=${encodeURIComponent(locationId)}`
}

function dateLabel(date: string) {
  const value = new Date(date)
  return Number.isNaN(value.getTime()) ? '—' : new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(value)
}

function localDateValue() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function stockLabel(status: Sku['status']) {
  if (status === 'out') return 'Out of stock'
  if (status === 'low') return 'Low stock'
  return 'In stock'
}

function StockBadge({ status }: { status: Sku['status'] }) {
  return <span className={`stock-badge ${status ?? 'in_stock'}`}>{stockLabel(status)}</span>
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

function ProductList({ canManage, canSeeCosts, locationId }: { canManage: boolean; canSeeCosts: boolean; locationId: string }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('all')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [submitted, setSubmitted] = useState({ query: '', category: '', status: 'all' })
  const params = new URLSearchParams({ status: submitted.status })
  if (submitted.query) params.set('q', submitted.query)
  if (submitted.category) params.set('category', submitted.category)
  if (includeArchived) params.set('includeArchived', 'true')
  const remote = useWorkspacePage<{ products: Product[]; categories: string[]; location: Location }>(withLocation(`/products?${params}`, locationId))
  const categories = [...new Set([...(remote.data?.categories ?? []), category].filter(Boolean))]
  const rows = remote.data?.products.flatMap((product) => product.skus.map((sku) => ({ product, sku }))) ?? []

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted({ query: query.trim(), category, status })
  }

  return (
    <FeaturePage intro={`Catalog and sellable SKUs${remote.data ? ` · ${remote.data.location.name}` : ''}`} actions={canManage && <a className="button add" href="/app/products/new">+ Add product</a>}>
      <form className="operation-filters" onSubmit={search}>
        <div className="field"><label htmlFor="product-search">Search products</label><input id="product-search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, SKU, or barcode" /></div>
        <div className="field"><label htmlFor="product-category">Category</label><select id="product-category" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></div>
        <div className="field"><label htmlFor="product-status">Status</label><select id="product-status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All statuses</option><option value="in_stock">In stock</option><option value="low">Low stock</option><option value="out">Out of stock</option></select></div>
        <button className="button" type="submit">Apply filters</button>
        {canManage && <label className="operation-toggle"><input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} /> Show archived</label>}
      </form>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="products" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : rows.length ? (
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Price</th>{canSeeCosts && <th scope="col" role="columnheader">Cost</th>}<th scope="col" role="columnheader">On hand</th><th scope="col" role="columnheader">Status</th></tr></thead><tbody role="rowgroup">
          {rows.map(({ product, sku }) => (
            <tr role="row" key={sku._id}>
              <TableCell label="Product"><a href={`/app/products/${product._id}`}>{product.name}</a><small>{product.category} · {product.unit}</small></TableCell>
              <TableCell label="SKU">{sku.skuCode}{sku.variantLabel && <small>{sku.variantLabel}</small>}</TableCell>
              <TableCell label="Price">{money(sku.sellingPriceMinor)}</TableCell>
              {canSeeCosts && <TableCell label="Cost">{sku.costPriceMinor === undefined ? '—' : money(sku.costPriceMinor)}</TableCell>}
              <TableCell label="On hand">{sku.quantity}</TableCell>
              <TableCell label="Status">{product.isArchived || sku.isArchived ? <span className="stock-badge archived">Archived</span> : <StockBadge status={sku.status} />}</TableCell>
            </tr>
          ))}
        </tbody></TableFrame>
      ) : <EmptyNotice>{submitted.query || submitted.category || submitted.status !== 'all' ? 'No products match those filters. Try a different search or status.' : 'No products yet. Add a product to start tracking stock.'}</EmptyNotice>}
    </FeaturePage>
  )
}

type SkuForm = { key: string; skuId?: string; skuCode: string; variantLabel: string; barcode: string; sellingPrice: string; costPrice: string; taxRate: string; hsn: string; reorderLevel: string; isArchived: boolean }
const emptySku = (key: number): SkuForm => ({ key: `draft-${key}`, skuCode: '', variantLabel: '', barcode: '', sellingPrice: '', costPrice: '', taxRate: '', hsn: '', reorderLevel: '0', isArchived: false })
const skuFormValue = (sku: Sku): SkuForm => ({
  key: sku._id, skuId: sku._id, skuCode: sku.skuCode, variantLabel: sku.variantLabel ?? '', barcode: sku.barcode ?? '',
  sellingPrice: String(sku.sellingPriceMinor / 100),
  costPrice: sku.costPriceMinor === undefined ? '' : String(sku.costPriceMinor / 100),
  taxRate: sku.taxRateBps === undefined ? '' : String(sku.taxRateBps / 100), hsn: sku.hsn ?? '',
  reorderLevel: String(sku.reorderLevel), isArchived: sku.isArchived,
})
const attributeFields = ['brand', 'modelNumber', 'packSize', 'warranty']

function ProductForm({ productId, locationId }: { productId?: string; locationId: string }) {
  const [editorLocation] = useState(locationId)
  const detail = useRemote<{ product: Product; skus: Sku[] }>(productId ? withLocation(`/products/${encodeURIComponent(productId)}`, editorLocation) : null)
  if (productId && detail.loading) return <LoadingNotice />
  if (productId && detail.error) return <ErrorNotice message={detail.error} retry={detail.refresh} />
  if (productId && detail.data) {
    if (detail.data.product.isArchived) {
      return (
        <FeaturePage title="Edit product" intro={detail.data.product.name} actions={<a className="button" href={`/app/products/${encodeURIComponent(productId)}`}>Back to product</a>}>
          <EmptyNotice>Restore this product before editing its details.</EmptyNotice>
        </FeaturePage>
      )
    }
    return <ProductEditor key={detail.data.product._id} product={detail.data.product} existingSkus={detail.data.skus} />
  }
  return <ProductEditor />
}

function ProductEditor({ product, existingSkus }: { product?: Product; existingSkus?: Sku[] }) {
  const action = useAction()
  const [name, setName] = useState(() => product?.name ?? '')
  const [category, setCategory] = useState(() => product?.category ?? '')
  const [unit, setUnit] = useState(() => product?.unit ?? 'piece')
  const [description, setDescription] = useState(() => product?.description ?? '')
  const [hasVariants, setHasVariants] = useState(() => product?.hasVariants ?? false)
  const [attributes, setAttributes] = useState<Record<string, string>>(() => product?.attributes ?? {})
  const [skus, setSkus] = useState<SkuForm[]>(() => existingSkus?.map(skuFormValue) ?? [emptySku(0)])
  const nextSkuKey = useRef(1)
  const activeCount = skus.filter((sku) => !sku.isArchived).length
  const productId = product?._id

  function updateSku(key: string, changes: Partial<SkuForm>) {
    setSkus((current) => current.map((sku) => sku.key === key ? { ...sku, ...changes } : sku))
  }

  function removeDraft(sku: SkuForm, index: number) {
    const next = skus[index + 1] ?? skus[index - 1]
    setSkus((current) => current.filter(({ key }) => key !== sku.key))
    if (next) requestAnimationFrame(() => document.getElementById(`sku-code-${next.key}`)?.focus())
  }

  function addVariant() {
    const draft = emptySku(nextSkuKey.current++)
    setSkus((current) => [...current, draft])
    requestAnimationFrame(() => document.getElementById(`sku-code-${draft.key}`)?.focus())
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const originals = new Map(existingSkus?.map((sku) => [sku._id, JSON.stringify(skuFormValue(sku))]))
    const rows = skus.filter((sku) => !sku.skuId || JSON.stringify(sku) !== originals.get(sku.skuId))
    const body = {
      name, category, unit, description, hasVariants, attributes,
      ...(rows.length > 0 && { skus: rows.map((sku) => ({
        ...(sku.skuId && { skuId: sku.skuId }),
        skuCode: sku.skuCode, variantLabel: sku.variantLabel, barcode: sku.barcode,
        sellingPrice: Number(sku.sellingPrice), costPrice: sku.costPrice === '' ? '' : Number(sku.costPrice),
        taxRateBps: sku.taxRate === '' ? null : Math.round(Number(sku.taxRate) * 100), hsn: sku.hsn,
        reorderLevel: Number(sku.reorderLevel), ...(sku.skuId && { isArchived: sku.isArchived }),
      })) }),
    }
    const success = await action.run(() => productId
      ? workspaceMutation(`/products/${encodeURIComponent(productId)}`, 'PATCH', body)
      : workspaceMutation('/products', 'POST', body))
    if (success) navigateWithSuccess(productId ? `/app/products/${encodeURIComponent(productId)}` : '/app/products', productId ? 'Product and variants saved.' : 'Product added.')
  }

  return (
    <FeaturePage title={productId ? 'Edit product' : 'Add product'} intro="Product details and pricing are shared across your shop locations. Opening stock is recorded separately.">
      <form className="operation-form" onSubmit={submit} aria-busy={action.pending}>
        <div className="operation-form-grid">
          <div className="field"><label htmlFor="product-name">Product name</label><input id="product-name" required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div className="field"><label htmlFor="product-category-input">Category</label><input id="product-category-input" required maxLength={80} value={category} onChange={(event) => setCategory(event.target.value)} /></div>
          <div className="field"><label htmlFor="product-unit">Unit</label><input id="product-unit" required maxLength={40} value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="piece, kg, pack…" /></div>
          <div className="field"><label htmlFor="product-description">Description</label><input id="product-description" maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} /></div>
        </div>
        <fieldset className="operation-attributes">
          <legend>Product attributes</legend>
          <div className="operation-form-grid">{attributeFields.map((field) => (
            <div className="field" key={field}><label htmlFor={`attribute-${field}`}>{field === 'modelNumber' ? 'Model number' : field === 'packSize' ? 'Pack size' : field[0]!.toUpperCase() + field.slice(1)}</label><input id={`attribute-${field}`} maxLength={200} value={attributes[field] ?? ''} onChange={(event) => setAttributes((current) => ({ ...current, [field]: event.target.value }))} /></div>
          ))}</div>
        </fieldset>
        <label className="operation-toggle"><input type="checkbox" checked={hasVariants} disabled={action.pending || (hasVariants && activeCount > 1)} onChange={(event) => setHasVariants(event.target.checked)} /> This product has variants</label>
        {hasVariants && <p className="operation-hint">{activeCount > 1 ? 'Remove draft variants or archive saved variants before switching to a single SKU.' : 'Keep at least one active variant. Archive changes take effect when you save.'}</p>}
        <div className="operation-sku-list">
          {skus.map((sku, index) => (
            <fieldset className="operation-sku-card" key={sku.key} disabled={action.pending}>
              <legend>{hasVariants || sku.isArchived ? `Variant ${index + 1}` : 'Sellable SKU'}</legend>
              <div className="operation-form-grid">
                <div className="field"><label htmlFor={`sku-code-${sku.key}`}>SKU code</label><input id={`sku-code-${sku.key}`} required maxLength={80} value={sku.skuCode} onChange={(event) => updateSku(sku.key, { skuCode: event.target.value })} /></div>
                {hasVariants && <div className="field"><label htmlFor={`variant-${sku.key}`}>Variant label</label><input id={`variant-${sku.key}`} required={!sku.isArchived} maxLength={120} value={sku.variantLabel} onChange={(event) => updateSku(sku.key, { variantLabel: event.target.value })} placeholder="Size M · Blue" /></div>}
                <div className="field"><label htmlFor={`barcode-${sku.key}`}>Barcode (optional)</label><input id={`barcode-${sku.key}`} maxLength={120} value={sku.barcode} onChange={(event) => updateSku(sku.key, { barcode: event.target.value })} /></div>
                <div className="field"><label htmlFor={`price-${sku.key}`}>Selling price (₹)</label><input id={`price-${sku.key}`} type="number" min="0" step="0.01" required value={sku.sellingPrice} onChange={(event) => updateSku(sku.key, { sellingPrice: event.target.value })} /></div>
                <div className="field"><label htmlFor={`cost-${sku.key}`}>Cost price (₹, optional)</label><input id={`cost-${sku.key}`} type="number" min="0" step="0.01" value={sku.costPrice} onChange={(event) => updateSku(sku.key, { costPrice: event.target.value })} /></div>
                <div className="field"><label htmlFor={`tax-rate-${sku.key}`}>Tax rate (%, optional)</label><input id={`tax-rate-${sku.key}`} type="number" min="0" max="100" step="0.01" placeholder="Shop rate" value={sku.taxRate} onChange={(event) => updateSku(sku.key, { taxRate: event.target.value })} /></div>
                <div className="field"><label htmlFor={`hsn-${sku.key}`}>HSN code (optional)</label><input id={`hsn-${sku.key}`} inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8} value={sku.hsn} onChange={(event) => updateSku(sku.key, { hsn: event.target.value })} /></div>
                <div className="field"><label htmlFor={`reorder-${sku.key}`}>Reorder level</label><input id={`reorder-${sku.key}`} type="number" min="0" step="0.001" value={sku.reorderLevel} onChange={(event) => updateSku(sku.key, { reorderLevel: event.target.value })} /></div>
              </div>
              {(hasVariants || sku.isArchived) && <div className="operation-line-footer">
                <span className={sku.isArchived ? 'stock-badge archived' : 'operation-hint'} role="status">
                  {sku.isArchived ? 'Archived · stock and history are kept' : sku.skuId ? 'Active variant' : 'Unsaved variant'}
                </span>
                {hasVariants && sku.skuId && <button className={`button ${sku.isArchived ? 'add' : 'remove'}`} type="button"
                  aria-label={`${sku.isArchived ? 'Unarchive' : 'Archive'} variant ${index + 1}`}
                  disabled={!sku.isArchived && activeCount <= 1} onClick={() => updateSku(sku.key, { isArchived: !sku.isArchived })}>{sku.isArchived ? 'Unarchive variant' : 'Archive variant'}</button>}
                {hasVariants && !sku.skuId && activeCount > 1 && <button className="button remove" type="button" aria-label={`Remove variant ${index + 1}`} onClick={() => removeDraft(sku, index)}>Remove variant</button>}
              </div>}
            </fieldset>
          ))}
        </div>
        {hasVariants && <button className="button add" type="button" onClick={addVariant} disabled={action.pending || skus.length >= 100}>+ Add variant SKU</button>}
        <ErrorNotice message={action.error} />
        <div className="actions operation-form-actions"><a className="button" href={productId ? `/app/products/${encodeURIComponent(productId)}` : '/app/products'}>Cancel</a><button className="button primary" type="submit" disabled={action.pending || !activeCount}>{action.pending ? 'Saving…' : 'Save product'}</button></div>
      </form>
    </FeaturePage>
  )
}

function OpeningStockForm({ sku, locationId, onSaved }: { sku: Sku; locationId: string; onSaved: () => void }) {
  const action = useAction()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const result = await action.run(() => workspaceMutation('/stock/opening', 'POST', {
      skuId: sku._id, locationId, quantity: values.get('quantity'), note: values.get('note'),
    }))
    if (result) {
      action.setMessage('Opening stock recorded.')
      notifySuccess('Opening stock recorded.')
      onSaved()
    }
  }
  return (
    <form className="operation-inline-form" onSubmit={submit}>
      <div className="field"><label htmlFor={`opening-quantity-${sku._id}`}>Opening quantity</label><input id={`opening-quantity-${sku._id}`} name="quantity" type="number" min="0.001" step="0.001" required /></div>
      <div className="field"><label htmlFor={`opening-note-${sku._id}`}>Note (optional)</label><input id={`opening-note-${sku._id}`} name="note" maxLength={500} /></div>
      <button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : 'Record opening stock'}</button>
      <ErrorNotice message={action.error} />
      {action.message && <p role="status" className="workspace-note">{action.message}</p>}
    </form>
  )
}

function ProductDetail({ productId, canManage, canAdjust, canSeeCosts, canReceive, locationId }: { productId: string; canManage: boolean; canAdjust: boolean; canSeeCosts: boolean; canReceive: boolean; locationId: string }) {
  const remote = useWorkspacePage<{ product: Product; skus: Sku[]; movements: Movement[] }>(withLocation(`/products/${encodeURIComponent(productId)}`, locationId))
  const action = useAction()
  const product = remote.data?.product
  async function archive() {
    if (!product || !window.confirm(`${product.isArchived ? 'Restore' : 'Archive'} ${product.name}? Historical records will be preserved.`)) return
    const nextArchived = !product.isArchived
    const success = await action.run(() => workspaceMutation(`/products/${encodeURIComponent(productId)}`, 'PATCH', { isArchived: nextArchived }))
    if (success) {
      notifySuccess(nextArchived ? 'Product archived.' : 'Product restored.')
      remote.refresh()
    }
  }

  return (
    <FeaturePage title={product?.name ?? 'Product'} intro={product ? `${product.category} · ${product.unit}${product.isArchived ? ' · Archived' : ''}` : undefined}
      actions={product && canManage && <>{!product.isArchived && <a className="button" href={`/app/products/${encodeURIComponent(productId)}/edit`}>Edit</a>}<button className={`button ${product.isArchived ? 'add' : 'remove'}`} type="button" disabled={action.pending} onClick={() => void archive()}>{action.pending ? 'Saving…' : product.isArchived ? 'Restore product' : 'Archive product'}</button></>}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      {remote.loading ? <LoadingNotice /> : product && remote.data ? <>
        {product.description && <p className="operation-description">{product.description}</p>}
        {Object.keys(product.attributes ?? {}).length > 0 && <dl className="operation-attributes-list">{Object.entries(product.attributes).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
        <h3 className="operation-subheading">Sellable SKUs</h3>
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Barcode</th><th scope="col" role="columnheader">Price</th>{canSeeCosts && <th scope="col" role="columnheader">Cost</th>}<th scope="col" role="columnheader">On hand</th><th scope="col" role="columnheader">Status</th>{canAdjust && <th scope="col" role="columnheader">Stock actions</th>}</tr></thead><tbody role="rowgroup">
          {remote.data.skus.map((sku) => <tr role="row" key={sku._id}>
            <TableCell label="SKU">{sku.skuCode}{sku.variantLabel && <small>{sku.variantLabel}</small>}{sku.isArchived && <small>Archived</small>}</TableCell>
            <TableCell label="Barcode">{sku.barcode || '—'}</TableCell><TableCell label="Price">{money(sku.sellingPriceMinor)}</TableCell>{canSeeCosts && <TableCell label="Cost">{sku.costPriceMinor === undefined ? '—' : money(sku.costPriceMinor)}</TableCell>}<TableCell label="On hand">{sku.quantity}</TableCell>
            <TableCell label="Status"><StockBadge status={sku.quantity <= 0 ? 'out' : sku.quantity <= sku.reorderLevel ? 'low' : 'in_stock'} /></TableCell>
            {canAdjust && <TableCell label="Stock actions">{!product.isArchived && !sku.isArchived && <>
              {sku.openingAvailable && <OpeningStockForm sku={sku} locationId={locationId} onSaved={remote.refresh} />}
              <StockAdjustment skuId={sku._id} label={sku.skuCode} locationId={locationId} onSaved={remote.refresh} />
            </>}</TableCell>}
          </tr>)}
        </tbody></TableFrame>
        <h3 className="operation-subheading">Movement history</h3>
        <MovementTable movements={remote.data.movements} canReadReceipts={canReceive} />
        <WorkspacePagination navigation={remote.pagination} items="product movements" />
        <ErrorNotice message={action.error} />
      </> : null}
    </FeaturePage>
  )
}

type StockSummary = { totalUnits: number; lowCount: number; outCount: number; activeProducts: number; activeSkus: number }

function StockPage({ canAdjust, canCount, canReceive, locationId }: { canAdjust: boolean; canCount: boolean; canReceive: boolean; locationId: string }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('all')
  const [submitted, setSubmitted] = useState({ query: '', category: '', status: 'all' })
  const params = new URLSearchParams({ status: submitted.status })
  if (submitted.query) params.set('q', submitted.query)
  if (submitted.category) params.set('category', submitted.category)
  const remote = useWorkspacePage<{ stock: Sku[]; categories: string[]; summary?: StockSummary; location: Location }>(withLocation(`/stock?${params}`, locationId))
  const categories = [...new Set([...(remote.data?.categories ?? []), category].filter(Boolean))]
  const summary = remote.data?.summary
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted({ query: query.trim(), category, status })
  }
  return (
    <FeaturePage intro={`On-hand quantities${remote.data ? ` · ${remote.data.location.name}` : ''}`}
      actions={<><a className="button" href="/app/movements">Movement history</a>{canReceive && <a className="button add" href="/app/receipts/new">+ Receive stock</a>}</>}>
      {summary && (
        <div className="operation-kpis">
          <div className="operation-kpi-card"><div className="operation-kpi-label">Units on hand</div><div className="operation-kpi-value">{summary.totalUnits}</div><div className="operation-kpi-meta">{summary.activeSkus} active SKUs</div></div>
          <div className="operation-kpi-card warn"><div className="operation-kpi-label">Low stock</div><div className="operation-kpi-value">{summary.lowCount}</div><div className="operation-kpi-meta">At or below reorder level</div></div>
          <div className="operation-kpi-card danger"><div className="operation-kpi-label">Out of stock</div><div className="operation-kpi-value">{summary.outCount}</div><div className="operation-kpi-meta">Unavailable for sale</div></div>
          <div className="operation-kpi-card"><div className="operation-kpi-label">Active products</div><div className="operation-kpi-value">{summary.activeProducts}</div><div className="operation-kpi-meta">{categories.length} categories</div></div>
        </div>
      )}
      <form className="operation-filters" onSubmit={search}>
        <div className="field"><label htmlFor="stock-search">Search stock</label><input id="stock-search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Product, SKU, or barcode" /></div>
        <div className="field"><label htmlFor="stock-category">Category</label><select id="stock-category" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></div>
        <div className="field"><label htmlFor="stock-status">Status</label><select id="stock-status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All stock</option><option value="low">Low stock</option><option value="out">Out of stock</option></select></div>
        <button className="button" type="submit">Apply filters</button>
      </form>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="SKUs" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : remote.data?.stock.length ? (
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">On hand</th><th scope="col" role="columnheader">Reorder at</th><th scope="col" role="columnheader">Status</th><th scope="col" role="columnheader">History</th>{canAdjust && <th scope="col" role="columnheader">Stock actions</th>}</tr></thead><tbody role="rowgroup">
          {remote.data.stock.map((sku) => <tr role="row" key={sku._id}>
            <TableCell label="Product"><a href={`/app/products/${sku.productId}`}>{sku.productName}</a><small>{sku.category}{sku.unit ? ` · ${sku.unit}` : ''}</small></TableCell>
            <TableCell label="SKU">{sku.skuCode}{sku.variantLabel && <small>{sku.variantLabel}</small>}</TableCell><TableCell label="On hand">{sku.quantity}</TableCell><TableCell label="Reorder at">{sku.reorderLevel}</TableCell>
            <TableCell label="Status"><StockBadge status={sku.status} /></TableCell><TableCell label="History"><a href={`/app/movements?skuId=${encodeURIComponent(sku._id)}`}>View movements</a></TableCell>
            {canAdjust && <TableCell label="Stock actions">
              {sku.openingAvailable && <OpeningStockForm sku={sku} locationId={locationId} onSaved={remote.refresh} />}
              <StockAdjustment skuId={sku._id} label={sku.skuCode} locationId={locationId} onSaved={remote.refresh} />
              {canCount && <StockAdjustment skuId={sku._id} label={sku.skuCode} locationId={locationId} onHand={sku.quantity} onSaved={remote.refresh} />}
            </TableCell>}
          </tr>)}
        </tbody></TableFrame>
      ) : <EmptyNotice>No stock records match those filters.</EmptyNotice>}
    </FeaturePage>
  )
}

function MovementTable({ movements, canReadReceipts = true }: { movements: Movement[]; canReadReceipts?: boolean }) {
  if (!movements.length) return <EmptyNotice>No stock movements yet.</EmptyNotice>
  return <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Item</th><th scope="col" role="columnheader">Change</th><th scope="col" role="columnheader">Balance</th><th scope="col" role="columnheader">Source</th><th scope="col" role="columnheader">By</th></tr></thead><tbody role="rowgroup">
    {movements.map((movement) => <tr role="row" key={movement._id}>
      <TableCell label="Date">{dateLabel(movement.createdAt)}</TableCell>
      <TableCell label="Item">{movement.productName}<small>{movement.skuCode} · {movement.locationName}</small></TableCell>
      <TableCell label="Change" className={movement.quantityDelta < 0 ? 'quantity-negative' : 'quantity-positive'}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta}{movement.damagedQuantity !== undefined && <small>{movement.damagedQuantity} damaged</small>}{movement.type === 'adjustment' && <small>{movement.countedQuantity === undefined ? 'Adjustment' : <>Physical count: {movement.countedQuantity}</>}</small>}{movement.type === 'transfer_out' && <small>Transfer out</small>}{movement.type === 'transfer_in' && <small>Transfer in</small>}</TableCell>
      <TableCell label="Balance">{movement.balanceAfter}</TableCell>
      <TableCell label="Source">{movement.saleId ? <a href={`/app/sales/${movement.saleId}`}>{movement.sourceRef}</a> :
        movement.sourceType === 'stockReceipt' && canReadReceipts ? <a href={`/app/receipts/${movement.sourceId}`}>{movement.sourceRef}</a> : movement.sourceRef}{movement.note && <small>{movement.note}</small>}</TableCell>
      <TableCell label="By">{movement.actorName}</TableCell>
    </tr>)}
  </tbody></TableFrame>
}

function MovementsPage({ locationId, canReceive, showTransfers }: { locationId: string; canReceive: boolean; showTransfers: boolean }) {
  const current = new URLSearchParams(window.location.search)
  const skuId = current.get('skuId') ?? ''
  const [type, setType] = useState('')
  const [submitted, setSubmitted] = useState('')
  const params = new URLSearchParams()
  if (skuId) params.set('skuId', skuId)
  if (submitted) params.set('type', submitted)
  const remote = useWorkspacePage<{ movements: Movement[] }>(withLocation(`/movements${params.size ? `?${params}` : ''}`, locationId))
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted(type)
  }
  return (
    <FeaturePage intro="Every stock change is recorded with its source and actor.">
      <form className="operation-filters" onSubmit={filter}>
        <div className="field"><label htmlFor="movement-type">Movement type</label><select id="movement-type" value={type} onChange={(event) => setType(event.target.value)}><option value="">All movements</option><option value="opening_stock">Opening stock</option><option value="receipt">Stock receipt</option><option value="sale">Sale</option><option value="return">Sellable return</option><option value="damaged_return">Damaged return</option><option value="adjustment">Stock adjustment</option>{showTransfers && <><option value="transfer_out">Transfer out</option><option value="transfer_in">Transfer in</option></>}</select></div>
        <button className="button" type="submit">Apply filter</button>
      </form>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="movements" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : <MovementTable movements={remote.data?.movements ?? []} canReadReceipts={canReceive} />}
    </FeaturePage>
  )
}

function ReceiptList({ canSeeCosts, locationId }: { canSeeCosts: boolean; locationId: string }) {
  const remote = useWorkspacePage<{ receipts: Receipt[] }>(withLocation('/receipts', locationId))
  return (
    <FeaturePage intro="Posted supplier deliveries and their stock movements." actions={<a className="button add" href="/app/receipts/new">+ Receive stock</a>}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="receipts" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : remote.data?.receipts.length ? (
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Receipt</th><th scope="col" role="columnheader">Supplier</th><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Items</th><th scope="col" role="columnheader">Total units</th>{canSeeCosts && <th scope="col" role="columnheader">Total cost</th>}</tr></thead><tbody role="rowgroup">
          {remote.data.receipts.map((receipt) => <tr role="row" key={receipt._id}>
            <TableCell label="Receipt"><a href={`/app/receipts/${receipt._id}`}>{receipt.receiptNumber}</a></TableCell><TableCell label="Supplier">{receipt.supplierName}</TableCell><TableCell label="Date">{dateLabel(receipt.receivedAt)}</TableCell><TableCell label="Items">{receipt.items.length}</TableCell><TableCell label="Total units">{receipt.totalQuantity}</TableCell>{canSeeCosts && <TableCell label="Total cost">{receipt.totalCostMinor === undefined ? '—' : money(receipt.totalCostMinor)}</TableCell>}
          </tr>)}
        </tbody></TableFrame>
      ) : <EmptyNotice>No supplier deliveries yet.</EmptyNotice>}
    </FeaturePage>
  )
}

type ReceiptLineForm = { key: number; skuId: string; skuLabel?: string; quantity: string; unitCost: string }
function ReceiptForm({ canManage, canSeeCosts, locationId }: { canManage: boolean; canSeeCosts: boolean; locationId: string }) {
  const [supplierSearch, setSupplierSearch] = useState({ query: '', applied: '' })
  const [skuSearch, setSkuSearch] = useState({ query: '', applied: '' })
  const [selectedSupplier, setSelectedSupplier] = useState({ id: '', label: '' })
  const suppliers = useWorkspacePage<{ suppliers: Supplier[] }>(`/suppliers?${new URLSearchParams({ q: supplierSearch.applied })}`)
  const stock = useWorkspacePage<{ stock: Sku[]; location: Location }>(withLocation(`/stock?${new URLSearchParams({ q: skuSearch.applied })}`, locationId))
  const action = useAction()
  const nextLineKey = useRef(1)
  const [lines, setLines] = useState<ReceiptLineForm[]>([{ key: 0, skuId: '', quantity: '', unitCost: '' }])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const body = {
      supplierId: values.get('supplierId'),
      locationId,
      supplierReference: values.get('supplierReference'),
      receivedAt: values.get('receivedAt'),
      notes: values.get('notes'),
      items: lines.map((line) => ({
        skuId: line.skuId, quantity: Number(line.quantity),
        ...(canSeeCosts && line.unitCost !== '' && { unitCostMinor: Math.round(Number(line.unitCost) * 100) }),
      })),
    }
    await action.run(async () => {
      const { receipt } = await workspaceMutation<{ receipt: Receipt }>('/receipts', 'POST', body)
      navigateWithSuccess(`/app/receipts/${receipt._id}`, 'Stock receipt posted.')
    })
  }
  const items = stock.data?.stock ?? []
  const supplierOptions = suppliers.data?.suppliers ?? []
  return (
    <FeaturePage title="Receive stock" intro="Post a delivery to update on-hand quantities and record its movement history.">
        <form className="operation-form" onSubmit={submit} aria-busy={action.pending}>
          {stock.data && <p className="operation-hint">Receiving at <strong>{stock.data.location.name}</strong></p>}
          <div className="operation-filters">
            <div className="field">
              <label htmlFor="receipt-supplier-search">Find a supplier</label>
              <input id="receipt-supplier-search" value={supplierSearch.query} maxLength={120} onChange={(event) => setSupplierSearch({ ...supplierSearch, query: event.target.value })} onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); setSupplierSearch({ ...supplierSearch, applied: supplierSearch.query.trim() }) }
              }} />
            </div>
            <button className="button" type="button" onClick={() => setSupplierSearch({ ...supplierSearch, applied: supplierSearch.query.trim() })}>Search suppliers</button>
          </div>
          <ErrorNotice message={suppliers.error} retry={suppliers.refresh} />
          {suppliers.loading && <LoadingNotice />}
          <WorkspacePagination navigation={suppliers.pagination} items="suppliers" />
          <div className="operation-form-grid">
            <div className="field"><label htmlFor="receipt-supplier">Supplier</label><select id="receipt-supplier" name="supplierId" required value={selectedSupplier.id} onChange={(event) => setSelectedSupplier({ id: event.target.value, label: event.target.selectedOptions[0]?.text ?? '' })}>
              <option value="" disabled>Select a supplier</option>
              {selectedSupplier.id && !supplierOptions.some(({ _id }) => _id === selectedSupplier.id) && <option value={selectedSupplier.id}>{selectedSupplier.label}</option>}
              {supplierOptions.map((supplier) => <option value={supplier._id} key={supplier._id}>{supplier.name}</option>)}
            </select>{suppliers.data && !supplierOptions.length && <small>{supplierSearch.applied ? 'No suppliers match this search.' :
              canManage ? <><a href="/app/suppliers/new">Add a supplier</a> first.</> : 'Ask your shop owner to add a supplier.'}</small>}</div>
            <div className="field"><label htmlFor="receipt-date">Delivery date</label><input id="receipt-date" name="receivedAt" type="date" defaultValue={localDateValue()} required /></div>
            <div className="field"><label htmlFor="receipt-reference">Supplier reference</label><input id="receipt-reference" name="supplierReference" maxLength={120} /></div>
            <div className="field"><label htmlFor="receipt-notes">Notes</label><input id="receipt-notes" name="notes" maxLength={1000} /></div>
          </div>
          <h3 className="operation-subheading">Delivery items</h3>
          <div className="operation-filters">
            <div className="field">
              <label htmlFor="receipt-item-search">Find a product or SKU</label>
              <input id="receipt-item-search" value={skuSearch.query} maxLength={120} onChange={(event) => setSkuSearch({ ...skuSearch, query: event.target.value })} onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); setSkuSearch({ ...skuSearch, applied: skuSearch.query.trim() }) }
              }} placeholder="Name, SKU, or barcode" />
            </div>
            <button className="button" type="button" onClick={() => setSkuSearch({ ...skuSearch, applied: skuSearch.query.trim() })}>Search items</button>
          </div>
          <ErrorNotice message={stock.error} retry={stock.refresh} />
          {stock.loading && <LoadingNotice />}
          <WorkspacePagination navigation={stock.pagination} items="SKUs" />
          {stock.data && !items.length && <EmptyNotice>{skuSearch.applied ? 'No SKUs match this search.' : 'Add an active product before receiving stock.'}</EmptyNotice>}
          <div className="operation-sku-list">{lines.map((line, index) => {
            const parsedQuantity = Number(line.quantity)
            const parsedUnitCost = line.unitCost === '' ? NaN : Number(line.unitCost)
            const lineTotalMinor = Number.isFinite(parsedQuantity) && parsedQuantity > 0 && Number.isFinite(parsedUnitCost) && parsedUnitCost >= 0
              ? Math.round(parsedQuantity * Math.round(parsedUnitCost * 100))
              : undefined
            return (
              <fieldset className="operation-sku-card" key={line.key}>
                <legend>Item {index + 1}</legend>
                <div className="operation-form-grid">
                  <div className="field"><label htmlFor={`receipt-sku-${line.key}`}>SKU</label><select id={`receipt-sku-${line.key}`} required value={line.skuId} onChange={(event) => {
                    const skuId = event.target.value
                    const skuLabel = event.target.selectedOptions[0]?.text
                    setLines((current) => current.map((item) => item.key === line.key ? { ...item, skuId, skuLabel } : item))
                  }}><option value="" disabled>Select an item</option>
                    {line.skuId && !items.some(({ _id }) => _id === line.skuId) && <option value={line.skuId}>{line.skuLabel}</option>}
                    {items.map((sku) => <option value={sku._id} key={sku._id} disabled={lines.some((other) => other.key !== line.key && other.skuId === sku._id)}>{sku.productName} · {sku.skuCode}{sku.variantLabel ? ` · ${sku.variantLabel}` : ''}</option>)}
                  </select></div>
                  <div className="field"><label htmlFor={`receipt-quantity-${line.key}`}>Quantity</label><input id={`receipt-quantity-${line.key}`} type="number" min="0.001" step="0.001" required value={line.quantity} onChange={(event) => setLines((current) => current.map((item, at) => at === index ? { ...item, quantity: event.target.value } : item))} /></div>
                  {canSeeCosts && <div className="field"><label htmlFor={`receipt-cost-${line.key}`}>Unit cost (₹)</label><input id={`receipt-cost-${line.key}`} type="number" min="0" step="0.01" value={line.unitCost} onChange={(event) => setLines((current) => current.map((item, at) => at === index ? { ...item, unitCost: event.target.value } : item))} /></div>}
                </div>
                <div className="operation-line-footer">
                  {canSeeCosts && <span className="operation-line-total">{lineTotalMinor === undefined ? 'Line total: —' : `Line total: ${money(lineTotalMinor)}`}</span>}
                  {lines.length > 1 && <button className="button remove" type="button" aria-label={`Remove item ${index + 1}`} disabled={action.pending} onClick={() => {
                    const next = lines[index + 1] ?? lines[index - 1]
                    setLines((current) => current.filter(({ key }) => key !== line.key))
                    if (next) requestAnimationFrame(() => document.getElementById(`receipt-sku-${next.key}`)?.focus())
                  }}>Remove item</button>}
                </div>
              </fieldset>
            )
          })}</div>
          <div className="operation-receipt-summary">
            <span>Total units: {Math.round(lines.reduce((total, line) => total + (Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0 ? Number(line.quantity) : 0), 0) * 1000) / 1000}</span>
            {canSeeCosts && (
              <span>
                Total cost:{' '}
                {lines.every((line) => line.unitCost !== '' && Number.isFinite(Number(line.unitCost)) && Number(line.unitCost) >= 0 && Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0)
                  ? money(lines.reduce((total, line) => total + Math.round(Number(line.quantity) * Math.round(Number(line.unitCost) * 100)), 0))
                  : '—'}
              </span>
            )}
          </div>
          <button className="button add" type="button" onClick={() => {
            const key = nextLineKey.current++
            setLines((current) => [...current, { key, skuId: '', quantity: '', unitCost: '' }])
            requestAnimationFrame(() => document.getElementById(`receipt-sku-${key}`)?.focus())
          }} disabled={action.pending || lines.length >= 100}>+ Add another item</button>
          <ErrorNotice message={action.error} />
          <div className="actions operation-form-actions"><a className="button" href="/app/receipts">Cancel</a><button className="button add" type="submit" disabled={action.pending || !stock.data}>{action.pending ? 'Posting receipt…' : 'Post receipt'}</button></div>
        </form>
    </FeaturePage>
  )
}

function ReceiptDetail({ receiptId, canSeeCosts }: { receiptId: string; canSeeCosts: boolean }) {
  const remote = useRemote<{ receipt: Receipt; movements: Movement[] }>(`/receipts/${encodeURIComponent(receiptId)}`)
  const receipt = remote.data?.receipt
  return (
    <FeaturePage title={receipt?.receiptNumber ?? 'Stock receipt'} intro={receipt ? `${receipt.supplierName} · ${dateLabel(receipt.receivedAt)}` : undefined}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      {remote.loading ? <LoadingNotice /> : receipt && remote.data ? <>
        <dl className="operation-summary">
          <div><dt>Supplier</dt><dd><a href={`/app/suppliers/${receipt.supplierId}`}>{receipt.supplierName}</a></dd></div>
          <div><dt>Supplier reference</dt><dd>{receipt.supplierReference || '—'}</dd></div>
          <div><dt>Total units</dt><dd>{receipt.totalQuantity}</dd></div>
          {canSeeCosts && <div><dt>Total cost</dt><dd>{receipt.totalCostMinor === undefined ? '—' : money(receipt.totalCostMinor)}</dd></div>}
          {receipt.notes && <div><dt>Notes</dt><dd>{receipt.notes}</dd></div>}
        </dl>
        <h3 className="operation-subheading">Received items</h3>
        <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Product</th><th scope="col" role="columnheader">SKU</th><th scope="col" role="columnheader">Quantity</th>{canSeeCosts && <th scope="col" role="columnheader">Unit cost</th>}</tr></thead><tbody role="rowgroup">
          {receipt.items.map((item) => <tr role="row" key={item.skuId}><TableCell label="Product">{item.productName}</TableCell><TableCell label="SKU">{item.skuCode}{item.variantLabel && <small>{item.variantLabel}</small>}</TableCell><TableCell label="Quantity">{item.quantity}</TableCell>{canSeeCosts && <TableCell label="Unit cost">{item.unitCostMinor === undefined ? '—' : money(item.unitCostMinor)}</TableCell>}</tr>)}
        </tbody></TableFrame>
        <h3 className="operation-subheading">Related movements</h3><MovementTable movements={remote.data.movements} />
      </> : null}
    </FeaturePage>
  )
}

function SupplierList({ canManage }: { canManage: boolean }) {
  const [query, setQuery] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [includeArchived, setIncludeArchived] = useState(false)
  const params = new URLSearchParams()
  if (submitted) params.set('q', submitted)
  if (includeArchived) params.set('includeArchived', 'true')
  const remote = useWorkspacePage<{ suppliers: Supplier[] }>(`/suppliers${params.size ? `?${params}` : ''}`)
  return (
    <FeaturePage intro="Supplier contacts and their delivery history." actions={canManage && <a className="button add" href="/app/suppliers/new">+ Add supplier</a>}>
      <form className="operation-filters" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()) }}>
        <div className="field"><label htmlFor="supplier-search">Search suppliers</label><input id="supplier-search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} /></div><button className="button" type="submit">Search</button>
        {canManage && <label className="operation-toggle"><input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} /> Show archived</label>}
      </form>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <WorkspacePagination navigation={remote.pagination} items="suppliers" />
      {remote.loading ? <LoadingNotice /> : remote.error ? null : remote.data?.suppliers.length ? <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Supplier</th><th scope="col" role="columnheader">Contact</th><th scope="col" role="columnheader">Phone</th><th scope="col" role="columnheader">Email</th></tr></thead><tbody role="rowgroup">
        {remote.data.suppliers.map((supplier) => <tr role="row" key={supplier._id}><TableCell label="Supplier"><a href={`/app/suppliers/${supplier._id}`}>{supplier.name}</a><small>{supplier.isArchived ? 'Archived' : supplier.category || 'Supplier'}</small></TableCell><TableCell label="Contact">{supplier.contactName || '—'}</TableCell><TableCell label="Phone">{supplier.phone || '—'}</TableCell><TableCell label="Email">{supplier.email || '—'}</TableCell></tr>)}
      </tbody></TableFrame> : <EmptyNotice>{submitted ? 'No suppliers match that search.' : canManage ? 'Add a supplier before posting a delivery.' : 'No suppliers are available yet.'}</EmptyNotice>}
    </FeaturePage>
  )
}

function SupplierForm({ supplierId }: { supplierId?: string }) {
  const remote = useRemote<{ supplier: Supplier }>(supplierId ? `/suppliers/${encodeURIComponent(supplierId)}` : null)
  if (supplierId && remote.loading) return <LoadingNotice />
  if (supplierId && remote.error) return <ErrorNotice message={remote.error} retry={remote.refresh} />
  if (supplierId && remote.data) {
    if (remote.data.supplier.isArchived) {
      return (
        <FeaturePage title="Edit supplier" intro={remote.data.supplier.name} actions={<a className="button" href={`/app/suppliers/${encodeURIComponent(supplierId)}`}>Back to supplier</a>}>
          <EmptyNotice>Restore this supplier before editing its details.</EmptyNotice>
        </FeaturePage>
      )
    }
    return <SupplierEditor key={supplierId} supplier={remote.data.supplier} />
  }
  return <SupplierEditor />
}

function SupplierEditor({ supplier }: { supplier?: Supplier }) {
  const action = useAction()
  const [values, setValues] = useState(() => ({
    name: supplier?.name ?? '', contactName: supplier?.contactName ?? '', phone: supplier?.phone ?? '',
    email: supplier?.email ?? '', category: supplier?.category ?? '', address: supplier?.address ?? '',
    gstin: supplier?.gstin ?? '', notes: supplier?.notes ?? '',
  }))
  const supplierId = supplier?._id
  const fields: Array<[keyof typeof values, string, string]> = [
    ['name', 'Supplier name', '120'], ['contactName', 'Contact name', '120'], ['phone', 'Phone', '40'],
    ['email', 'Email', '254'], ['category', 'Category', '80'], ['gstin', 'GSTIN', '32'],
    ['address', 'Address', '400'], ['notes', 'Notes', '1000'],
  ]
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const success = await action.run(() => supplierId
      ? workspaceMutation(`/suppliers/${encodeURIComponent(supplierId)}`, 'PATCH', values)
      : workspaceMutation('/suppliers', 'POST', values))
    if (success) navigateWithSuccess(supplierId ? `/app/suppliers/${encodeURIComponent(supplierId)}` : '/app/suppliers', supplierId ? 'Supplier updated.' : 'Supplier added.')
  }
  return (
    <FeaturePage title={supplierId ? 'Edit supplier' : 'Add supplier'} intro="Supplier details are available to authorized receiving staff.">
      <form className="operation-form" onSubmit={submit}>
        <div className="operation-form-grid">{fields.map(([key, label, max]) => <div className="field" key={key}>
          <label htmlFor={`supplier-${key}`}>{label}{key === 'name' ? '' : ' (optional)'}</label>
          {key === 'address' || key === 'notes'
            ? <textarea id={`supplier-${key}`} maxLength={Number(max)} rows={key === 'notes' ? 3 : 2} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} />
            : <input id={`supplier-${key}`} maxLength={Number(max)} required={key === 'name'} type={key === 'email' ? 'email' : 'text'} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} />}
        </div>)}</div>
        <ErrorNotice message={action.error} />
        <div className="actions operation-form-actions"><a className="button" href={supplierId ? `/app/suppliers/${encodeURIComponent(supplierId)}` : '/app/suppliers'}>Cancel</a><button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : 'Save supplier'}</button></div>
      </form>
    </FeaturePage>
  )
}

function SupplierDetail({ supplierId, canManage, canSeeCosts, locationId }: { supplierId: string; canManage: boolean; canSeeCosts: boolean; locationId: string }) {
  const remote = useWorkspacePage<{ supplier: Supplier; receipts: Receipt[] }>(withLocation(`/suppliers/${encodeURIComponent(supplierId)}`, locationId))
  const action = useAction()
  const supplier = remote.data?.supplier
  async function archive() {
    if (!supplier || !window.confirm(`${supplier.isArchived ? 'Restore' : 'Archive'} ${supplier.name}? Past receipts will remain linked.`)) return
    const nextArchived = !supplier.isArchived
    const success = await action.run(() => workspaceMutation(`/suppliers/${encodeURIComponent(supplierId)}`, 'PATCH', { isArchived: nextArchived }))
    if (success) {
      notifySuccess(nextArchived ? 'Supplier archived.' : 'Supplier restored.')
      remote.refresh()
    }
  }
  return (
    <FeaturePage title={supplier?.name ?? 'Supplier'} intro={supplier?.isArchived ? 'Archived supplier' : 'Supplier profile'}
      actions={canManage && supplier && <>{!supplier.isArchived && <a className="button" href={`/app/suppliers/${encodeURIComponent(supplierId)}/edit`}>Edit</a>}<button className={`button ${supplier.isArchived ? 'add' : 'remove'}`} type="button" disabled={action.pending} onClick={() => void archive()}>{action.pending ? 'Saving…' : supplier.isArchived ? 'Restore supplier' : 'Archive supplier'}</button></>}>
      <ErrorNotice message={remote.error} retry={remote.refresh} />
      <ErrorNotice message={action.error} />
      {remote.loading ? <LoadingNotice /> : supplier && remote.data ? <>
        <dl className="operation-summary">
          <div><dt>Contact</dt><dd>{supplier.contactName || '—'}</dd></div><div><dt>Phone</dt><dd>{supplier.phone || '—'}</dd></div>
          <div><dt>Email</dt><dd>{supplier.email || '—'}</dd></div><div><dt>Category</dt><dd>{supplier.category || '—'}</dd></div>
          <div><dt>GSTIN</dt><dd>{supplier.gstin || '—'}</dd></div><div><dt>Address</dt><dd>{supplier.address || '—'}</dd></div>
          {supplier.notes && <div><dt>Notes</dt><dd>{supplier.notes}</dd></div>}
        </dl>
        <h3 className="operation-subheading">Past deliveries</h3>
        <WorkspacePagination navigation={remote.pagination} items="supplier deliveries" />
        {remote.data.receipts.length ? <TableFrame><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Receipt</th><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader">Items</th><th scope="col" role="columnheader">Units</th>{canSeeCosts && <th scope="col" role="columnheader">Total cost</th>}</tr></thead><tbody role="rowgroup">
          {remote.data.receipts.map((receipt) => <tr role="row" key={receipt._id}><TableCell label="Receipt"><a href={`/app/receipts/${receipt._id}`}>{receipt.receiptNumber}</a></TableCell><TableCell label="Date">{dateLabel(receipt.receivedAt)}</TableCell><TableCell label="Items">{receipt.items.length}</TableCell><TableCell label="Units">{receipt.totalQuantity}</TableCell>{canSeeCosts && <TableCell label="Total cost">{receipt.totalCostMinor === undefined ? '—' : money(receipt.totalCostMinor)}</TableCell>}</tr>)}
        </tbody></TableFrame> : <EmptyNotice>No deliveries from this supplier yet.</EmptyNotice>}
      </> : null}
    </FeaturePage>
  )
}

export default function OperationsPage({ path, session, locationId }: { path: string; session: Workspace; locationId: string }) {
  const isOwner = session.membership.role === 'owner'
  const canReceive = isOwner || session.membership.permissions.receiveStock === true
  const canSeeCosts = isOwner || session.membership.permissions.viewCosts === true
  const canAdjust = session.membership.permissions.adjustStock === true
  if (path === '/app/products') return <ProductList canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} />
  if (path === '/app/products/new') return isOwner ? <ProductForm locationId={locationId} /> : <AccessDenied />
  if (path === '/app/stock') return <StockPage canCount={isOwner || canAdjust} canAdjust={canAdjust} canReceive={canReceive} locationId={locationId} />
  if (path === '/app/movements') return <MovementsPage locationId={locationId} canReceive={canReceive} showTransfers={session.shop.locationCount > 1 && (canReceive || canAdjust)} />
  if (path === '/app/receipts') return canReceive ? <ReceiptList canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  if (path === '/app/receipts/new') return canReceive ? <ReceiptForm canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  if (path === '/app/suppliers') return canReceive || isOwner ? <SupplierList canManage={isOwner} /> : <AccessDenied />
  if (path === '/app/suppliers/new') return isOwner ? <SupplierForm /> : <AccessDenied />
  const productMatch = productDetailPath.exec(path)
  if (productMatch) {
    if (productMatch[2] === 'edit') return isOwner ? <ProductForm productId={productMatch[1]} locationId={locationId} /> : <AccessDenied />
    return <ProductDetail productId={productMatch[1]!} canManage={isOwner} canAdjust={canAdjust} canSeeCosts={canSeeCosts} canReceive={canReceive} locationId={locationId} />
  }
  const receiptMatch = receiptDetailPath.exec(path)
  if (receiptMatch) return canReceive ? <ReceiptDetail receiptId={receiptMatch[1]!} canSeeCosts={canSeeCosts} /> : <AccessDenied />
  const supplierMatch = supplierDetailPath.exec(path)
  if (supplierMatch) {
    if (supplierMatch[2] === 'edit') return isOwner ? <SupplierForm supplierId={supplierMatch[1]} /> : <AccessDenied />
    return canReceive || isOwner ? <SupplierDetail supplierId={supplierMatch[1]!} canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  }
  return <WorkspaceNotFound />
}

