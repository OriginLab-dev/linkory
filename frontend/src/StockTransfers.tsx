import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useAuthAction, useWorkspacePage, useWorkspaceQuery, workspaceMutation } from './auth'
import type { Workspace } from './auth'
import { formatSaleDate, stableRequest } from './sales-client'
import { SalesLoad } from './SalesUI'
import { navigateWithSuccess } from './toast'
import { WorkspacePagination } from './WorkspacePagination'
import { transferDetailPath } from './workspace-routes'

type Location = { id: string; name: string }
type Stock = { _id: string; skuCode: string; productName: string; quantity: number }
type Item = { skuId: string; skuCode: string; productName: string; quantityMilli: number }
type Transfer = {
  _id: string; sourceLocationId: string; destinationLocationId: string
  sourceLocationName: string; destinationLocationName: string
  status: 'draft' | 'dispatched' | 'received'; items: Item[]; createdAt: string; note?: string
}
type Detail = {
  transfer: Transfer
  movements: { _id: string; locationId: string; skuId: string; type: 'transfer_out' | 'transfer_in'
    quantityDelta: number; balanceAfter: number; createdAt: string }[]
}

const statuses = { draft: 'Draft', dispatched: 'Dispatched', received: 'Received' }
const units = (milli: number) => milli / 1000
const transferUrl = (id: string) => `/app/transfers/${id}`

function Status({ status }: { status: Transfer['status'] }) {
  return <span className={`stock-badge ${status === 'received' ? 'in_stock' : status === 'dispatched' ? 'low' : ''}`}>{statuses[status]}</span>
}

function TransferList({ locationId, owner }: { locationId: string; owner: boolean }) {
  const params = new URLSearchParams(locationId ? { locationId } : {})
  const remote = useWorkspacePage<{ transfers: Transfer[] }>(`/transfers?${params}`)
  return <section className="staff-stack" aria-label="Stock transfers">
    {owner && <div className="actions"><a className="button primary" href="/app/transfers/new">New transfer</a></div>}
    <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
    {remote.data && !remote.data.transfers.length && <p className="operation-notice">No transfers for this location yet.</p>}
    {remote.data?.transfers.map((transfer) => <article className="workspace-card" key={transfer._id}>
      <h2><a href={transferUrl(transfer._id)}>{transfer.sourceLocationName} → {transfer.destinationLocationName}</a></h2>
      <p><Status status={transfer.status} /> · {units(transfer.items.reduce((sum, item) => sum + item.quantityMilli, 0))} units · {formatSaleDate(transfer.createdAt)}</p>
    </article>)}
    <WorkspacePagination navigation={remote.pagination} items="Transfers" />
  </section>
}

function NewTransfer({ locations, locationId }: { locations: Location[]; locationId: string }) {
  const [source, setSource] = useState(locationId)
  const [destination, setDestination] = useState('')
  const [search, setSearch] = useState('')
  const [skuId, setSkuId] = useState('')
  const [items, setItems] = useState<Item[]>([])
  const request = useRef<{ key: string; id: string } | undefined>(undefined)
  const action = useAuthAction()
  const params = new URLSearchParams({ locationId: source, q: search, available: 'true', pageSize: '25' })
  const stock = useWorkspacePage<{ stock: Stock[] }>(source ? `/stock?${params}` : null)
  const choices = stock.data?.stock.filter((sku) => sku.quantity > 0 && !items.some((item) => item.skuId === sku._id)) ?? []
  const selected = choices.find((sku) => sku._id === skuId)

  function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const amount = Number(new FormData(event.currentTarget).get('quantity'))
    if (amount <= 0 || amount > selected.quantity) return
    setItems([...items, { skuId: selected._id, skuCode: selected.skuCode, productName: selected.productName, quantityMilli: Math.round(amount * 1000) }])
    event.currentTarget.reset()
    setSkuId('')
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const payload = {
      sourceLocationId: source, destinationLocationId: destination, note: new FormData(event.currentTarget).get('note'),
      items: items.map(({ skuId, quantityMilli }) => ({ skuId, quantityMilli })),
    }
    const key = stableRequest(request.current, payload)
    request.current = key
    void action.run(async () => {
      const transfer = await workspaceMutation<Transfer>('/transfers', 'POST', { ...payload, requestId: key.id })
      navigateWithSuccess(transferUrl(transfer._id), 'Transfer draft saved.')
    })
  }

  return <section className="staff-stack" aria-label="New transfer">
    <div className="actions"><a className="button" href="/app/transfers">Back to transfers</a></div>
    <div className="workspace-card">
      <div className="form-fields">
        <label className="field">Source location<select value={source} disabled={action.pending} onChange={(event) => {
          const next = event.target.value
          setSource(next)
          if (next === destination) setDestination('')
          setSkuId('')
          setItems([])
        }}>
          {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>
        <label className="field">Destination location<select value={destination} disabled={action.pending} onChange={(event) => setDestination(event.target.value)}>
          <option value="">Choose a location</option>
          {locations.filter(({ id }) => id !== source).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>
        <label className="field">Search source stock<input type="search" maxLength={120} value={search} onChange={(event) => {
          setSearch(event.target.value)
          setSkuId('')
        }} /></label>
      </div>
      <SalesLoad loading={stock.loading} error={stock.error} retry={stock.refresh} />
      {stock.data && <form className="operation-filters" onSubmit={addItem}>
        <div className="field"><label htmlFor="transfer-sku">SKU</label><select id="transfer-sku" required value={selected?._id ?? ''} onChange={(event) => setSkuId(event.target.value)}>
          <option value="">{choices.length ? 'Choose a SKU' : 'No available SKUs on this page'}</option>
          {choices.map((sku) => <option key={sku._id} value={sku._id}>{sku.productName} · {sku.skuCode} · {sku.quantity} available</option>)}
        </select></div>
        <label className="field">Quantity<input key={skuId} name="quantity" type="number" min="0.001" step="0.001" max={Math.min(selected?.quantity ?? 0, 1_000_000_000)} required disabled={!selected} /></label>
        <button className="button" type="submit" disabled={!selected || action.pending || items.length >= 100}>Add item</button>
      </form>}
      <WorkspacePagination navigation={stock.pagination} items="Source stock" />
    </div>
    <form className="workspace-card staff-stack" onSubmit={create}>
      <h2>Transfer items</h2>
      <p>Dispatch removes these quantities from the source. Receipt adds them at the destination.</p>
      {items.length > 0 && <ul className="location-list">
        {items.map((item) => <li key={item.skuId}>
          {item.productName} · {item.skuCode} · {units(item.quantityMilli)} units{' '}
          <button className="button" type="button" disabled={action.pending} aria-label={`Remove ${item.skuCode}`} onClick={() => setItems(items.filter(({ skuId }) => skuId !== item.skuId))}>Remove</button>
        </li>)}
      </ul>}
      <label className="field">Note (optional)<textarea name="note" maxLength={500} disabled={action.pending} /></label>
      {action.error && <p className="form-status" role="alert">{action.error}</p>}
      <div className="actions"><button className="button primary" type="submit" disabled={!source || !destination || !items.length || action.pending}>
        {action.pending ? 'Saving…' : 'Save draft'}
      </button></div>
    </form>
  </section>
}

function TransferDetail({ id, step, session }: { id: string; step: string | undefined; session: Workspace }) {
  const remote = useWorkspaceQuery<Detail>(`/transfers/${id}`)
  const action = useAuthAction()
  const [requestId] = useState(() => crypto.randomUUID())
  const { data } = remote
  const { role, permissions, assignedLocationIds } = session.membership
  const canPost = (location: string) => role === 'owner' || assignedLocationIds.includes(location)

  return <section className="staff-stack" aria-label="Transfer detail">
    <div className="actions"><a className="button" href="/app/transfers">Back to transfers</a></div>
    <SalesLoad loading={remote.loading} error={remote.error} retry={remote.refresh} />
    {data && (() => {
      const { transfer, movements } = data
      const { sourceLocationName, destinationLocationName } = transfer
      const allowedStep = transfer.status === 'draft' && (role === 'owner' || permissions.receiveStock || permissions.adjustStock) &&
        canPost(transfer.sourceLocationId) ? 'dispatch' :
        transfer.status === 'dispatched' && (role === 'owner' || permissions.receiveStock) &&
        canPost(transfer.destinationLocationId) ? 'receive' : undefined
      const actionLabel = allowedStep === 'dispatch' ? 'Dispatch transfer' : 'Receive transfer'
      return <>
        <section className="workspace-card staff-stack">
          <h2>{sourceLocationName} → {destinationLocationName}</h2>
          <p><Status status={transfer.status} /> · {formatSaleDate(transfer.createdAt)}</p>
          {transfer.note && <p>{transfer.note}</p>}
          <h3>Stock impact</h3>
          <ul className="location-list">{transfer.items.map((item) => <li key={item.skuId}>
            {item.productName} · {item.skuCode} · −{units(item.quantityMilli)} at {sourceLocationName} on dispatch · +{units(item.quantityMilli)} at {destinationLocationName} on receipt
          </li>)}</ul>
          {step && step !== allowedStep && <p className="operation-notice">This transfer cannot be {step === 'dispatch' ? 'dispatched' : 'received'} from this account or status.</p>}
          {allowedStep && <div className="actions">{step === allowedStep ?
            <button type="button" className="button primary" disabled={action.pending} onClick={() => void action.run(async () => {
              await workspaceMutation(`/transfers/${id}/${allowedStep}`, 'POST', { requestId })
              navigateWithSuccess(transferUrl(id), allowedStep === 'dispatch' ? 'Transfer dispatched.' : 'Transfer received.')
            })}>{action.pending ? 'Posting…' : `Confirm ${allowedStep === 'dispatch' ? 'dispatch' : 'receipt'}`}</button> :
            <a className="button primary" href={`${transferUrl(id)}/${allowedStep}`}>{actionLabel}</a>}
          </div>}
          {action.error && <p className="form-status" role="alert">{action.error} <button className="button" type="button" onClick={remote.refresh}>Refresh status</button></p>}
        </section>
        <section className="workspace-card">
          <h2>Movement history</h2>
          {movements.length ? <ul className="location-list">{movements.map((movement) => <li key={movement._id}>
            {movement.type === 'transfer_out' ? sourceLocationName : destinationLocationName} · {transfer.items.find(({ skuId }) => skuId === movement.skuId)?.skuCode} · {movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta} · Balance {movement.balanceAfter} · {formatSaleDate(movement.createdAt)}
          </li>)}</ul> : <p>No movements to show for this transfer.</p>}
        </section>
      </>
    })()}
  </section>
}

export function TransfersPage({ path, session, locations, locationId }: {
  path: string; session: Workspace; locations: Location[]; locationId: string
}) {
  const visibleLocations = session.membership.role === 'owner'
    ? locations
    : locations.filter(({ id }) => session.membership.assignedLocationIds.includes(id))
  if (path === '/app/transfers/new') return <NewTransfer locations={visibleLocations} locationId={locationId} />
  const match = transferDetailPath.exec(path)
  if (match) return <TransferDetail id={match[1]} step={match[2]} session={session} />
  return <TransferList locationId={locationId} owner={session.membership.role === 'owner'} />
}
