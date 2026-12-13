import { StockAdjustment } from './StockAdjustment'
import { WorkspacePagination } from './WorkspacePagination'
import { AuthRequestError, useWorkspacePage } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, ReactNode } from 'react'
import { workspaceMutation, workspaceRequest } from './auth'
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
  hasPhoto?: boolean
  photoUrl?: string | null
  isArchived: boolean
  skus: Sku[]
}
type PhotoUploadGrant = {
  uploadId: string
  uploadUrl: string
  method: 'PUT'
  headers: Record<string, string>
  maxBytes: number
  expiresInSeconds: number
}
const allowedPhotoTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const maxPhotoBytes = 5 * 1024 * 1024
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

function stockLabel(status: Sku['status']) {
  if (status === 'out') return 'Out of stock'
  if (status === 'low') return 'Low stock'
  return 'In stock'
}

function StockBadge({ status }: { status: Sku['status'] }) {
  return <span className={`stock-badge ${status ?? 'in_stock'}`}>{stockLabel(status)}</span>
}

function PhotoPlaceholder({ label }: { label?: string }) {
  return (
    <span className="product-photo-placeholder" aria-hidden={!label}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="8.5" cy="10" r="1.5" />
        <path d="m21 15-4.5-4.5L7 19" />
      </svg>
      {label && <span>{label}</span>}
    </span>
  )
}

function ProductPhotoBox({
  src,
  alt,
  className,
  placeholderLabel,
}: {
  src?: string | null
  alt: string
  className: string
  placeholderLabel?: string
}) {
  const [failedSrc, setFailedSrc] = useState('')
  const showImage = Boolean(src && failedSrc !== src)
  return (
    <div className={className}>
      {showImage ? (
        <img
          src={src!}
          alt={alt}
          className="product-photo-img"
          onError={() => setFailedSrc(src!)}
        />
      ) : (
        <PhotoPlaceholder label={placeholderLabel} />
      )}
    </div>
  )
}

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

export function ProductList({ canManage, canSeeCosts, locationId }: { canManage: boolean; canSeeCosts: boolean; locationId: string }) {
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
              <TableCell label="Product">
                <div className="product-list-item">
                  <ProductPhotoBox src={product.photoUrl} alt="" className="product-photo-thumb" />
                  <div><a href={`/app/products/${product._id}`}>{product.name}</a><small>{product.category} · {product.unit}</small></div>
                </div>
              </TableCell>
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

export function ProductForm({ productId, locationId }: { productId?: string; locationId: string }) {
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
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [removePhoto, setRemovePhoto] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [pendingUpload, setPendingUpload] = useState<{ file: File; uploadId: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewUrlRef = useRef('')
  const nextSkuKey = useRef(1)
  const activeCount = skus.filter((sku) => !sku.isArchived).length
  const productId = product?._id

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
  }, [])

  function clearSelectedPhoto() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
    setPreviewUrl('')
    setSelectedFile(null)
    setPendingUpload(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    if (!allowedPhotoTypes.has(file.type)) {
      setPhotoError('Choose a JPEG, PNG, or WebP image.')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    if (file.size < 1 || file.size > maxPhotoBytes) {
      setPhotoError('Product photo must be 5 MB or smaller.')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    const nextPreview = URL.createObjectURL(file)
    previewUrlRef.current = nextPreview
    setPreviewUrl(nextPreview)
    setSelectedFile(file)
    setRemovePhoto(false)
    setPhotoError('')
    setPendingUpload(null)
  }

  function handleRemovePhoto() {
    setPhotoError('')
    if (selectedFile) {
      clearSelectedPhoto()
      return
    }
    if (product?.hasPhoto) {
      setRemovePhoto(true)
    }
  }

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
    const success = await action.run(async () => {
      let photoUploadId: string | undefined
      if (selectedFile) {
        if (pendingUpload && pendingUpload.file === selectedFile) {
          photoUploadId = pendingUpload.uploadId
        } else {
          const grant = await workspaceMutation<PhotoUploadGrant>('/products/photo-upload', 'POST', {
            contentType: selectedFile.type,
            size: selectedFile.size,
          })
          const putResponse = await fetch(grant.uploadUrl, {
            method: grant.method,
            headers: grant.headers,
            body: selectedFile,
          }).catch(() => {
            throw new Error('Could not upload the photo to storage. Check your connection and try again.')
          })
          if (!putResponse.ok) {
            throw new Error('Could not upload the photo to storage. Try again.')
          }
          photoUploadId = grant.uploadId
          setPendingUpload({ file: selectedFile, uploadId: grant.uploadId })
        }
      }

      const body = {
        name, category, unit, description, hasVariants, attributes,
        ...(photoUploadId && { photoUploadId }),
        ...(productId && !photoUploadId && removePhoto && product?.hasPhoto && { removePhoto: true }),
        ...(rows.length > 0 && { skus: rows.map((sku) => ({
          ...(sku.skuId && { skuId: sku.skuId }),
          skuCode: sku.skuCode, variantLabel: sku.variantLabel, barcode: sku.barcode,
          sellingPrice: Number(sku.sellingPrice), costPrice: sku.costPrice === '' ? '' : Number(sku.costPrice),
          taxRateBps: sku.taxRate === '' ? null : Math.round(Number(sku.taxRate) * 100), hsn: sku.hsn,
          reorderLevel: Number(sku.reorderLevel), ...(sku.skuId && { isArchived: sku.isArchived }),
        })) }),
      }

      try {
        if (productId) {
          await workspaceMutation(`/products/${encodeURIComponent(productId)}`, 'PATCH', body)
        } else {
          await workspaceMutation('/products', 'POST', body)
        }
      } catch (failure) {
        if (failure instanceof AuthRequestError &&
          (failure.code === 'PHOTO_UPLOAD_USED' || failure.code === 'PHOTO_UPLOAD_NOT_FOUND' || failure.code === 'PHOTO_UPLOAD_MISSING')) {
          setPendingUpload(null)
        }
        throw failure
      }
    })
    if (success) navigateWithSuccess(productId ? `/app/products/${encodeURIComponent(productId)}` : '/app/products', productId ? 'Product and variants saved.' : 'Product added.')
  }

  const displayedPhoto = previewUrl || (!removePhoto ? product?.photoUrl : null)
  const canRemovePhoto = Boolean(selectedFile || (!removePhoto && product?.hasPhoto))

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
          <legend>Product photo (optional)</legend>
          <div className="product-photo-field">
            <ProductPhotoBox
              src={displayedPhoto}
              alt={displayedPhoto ? `${name || product?.name || 'Product'} preview` : ''}
              className="product-photo-preview"
              placeholderLabel="No photo"
            />
            <div className="product-photo-controls">
              <input
                ref={fileInputRef}
                id="product-photo-input"
                aria-label="Choose photo"
                className="visually-hidden"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={action.pending}
                onChange={handlePhotoChange}
              />
              <div className="product-photo-actions">
                <button
                  className="button"
                  type="button"
                  disabled={action.pending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose photo
                </button>
                {canRemovePhoto && (
                  <button
                    className="button remove"
                    type="button"
                    disabled={action.pending}
                    onClick={handleRemovePhoto}
                  >
                    Remove photo
                  </button>
                )}
                {removePhoto && product?.hasPhoto && !selectedFile && (
                  <button
                    className="button"
                    type="button"
                    disabled={action.pending}
                    onClick={() => setRemovePhoto(false)}
                  >
                    Keep existing photo
                  </button>
                )}
              </div>
              <p className="operation-hint">
                {selectedFile
                  ? `Selected: ${selectedFile.name}`
                  : removePhoto && product?.hasPhoto
                    ? 'Current photo will be removed when you save.'
                    : 'JPEG, PNG, or WebP up to 5 MB.'}
              </p>
              {photoError && <p className="form-status" role="alert">{photoError}</p>}
            </div>
          </div>
        </fieldset>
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

export function OpeningStockForm({ sku, locationId, onSaved }: { sku: Sku; locationId: string; onSaved: () => void }) {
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

export function ProductDetail({ productId, canManage, canAdjust, canSeeCosts, canReceive, locationId }: { productId: string; canManage: boolean; canAdjust: boolean; canSeeCosts: boolean; canReceive: boolean; locationId: string }) {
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
        <div className="product-detail-overview">
          <ProductPhotoBox
            src={product.photoUrl}
            alt={product.photoUrl ? product.name : ''}
            className="product-photo-detail"
            placeholderLabel="No photo"
          />
          <div className="product-detail-summary">
            {product.description && <p className="operation-description">{product.description}</p>}
            {Object.keys(product.attributes ?? {}).length > 0 && <dl className="operation-attributes-list">{Object.entries(product.attributes).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
          </div>
        </div>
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
