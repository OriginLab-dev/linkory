import { WorkspacePagination } from './WorkspacePagination'
import { useWorkspacePage } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { workspaceMutation, workspaceRequest } from './auth'
import { navigateWithSuccess, notifySuccess } from './toast'
import './Operations.css'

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
type Receipt = {
  _id: string
  receiptNumber: string
  supplierId: string
  supplierName: string
  supplierReference?: string
  receivedAt: string
  notes?: string
  items: { skuId: string; skuCode: string; productName: string; variantLabel?: string; quantity: number; unitCostMinor?: number }[]
  totalQuantity: number
  totalCostMinor?: number
  actorUserId: string
}

function useRemote<T>(route: string | null) {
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

function TableFrame({ children }: { children: ReactNode }) {
  return <div className="operation-table-scroll"><table className="operation-table" role="table">{children}</table></div>
}

function TableCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <td role="cell" className={className}><span className="operation-cell-label" aria-hidden="true">{label}</span><div>{children}</div></td>
}

export function SupplierList({ canManage }: { canManage: boolean }) {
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

export function SupplierForm({ supplierId }: { supplierId?: string }) {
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

export function SupplierDetail({ supplierId, canManage, canSeeCosts, locationId }: { supplierId: string; canManage: boolean; canSeeCosts: boolean; locationId: string }) {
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