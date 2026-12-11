import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useAuthAction, workspaceMutation } from './auth'
import { SaleDialog } from './SalesUI'
import { stableRequest } from './sales-client'
import { notifySuccess } from './toast'

export function StockAdjustment({ skuId, label, locationId, onSaved, onHand }: {
  skuId: string; label: string; locationId: string; onSaved: () => void; onHand?: number
}) {
  const [open, setOpen] = useState(false)
  const counting = onHand !== undefined
  const title = `${counting ? 'Record physical count' : 'Adjust stock'} for ${label}`
  const action = useAuthAction()
  const request = useRef<{ key: string; id: string } | undefined>(undefined)
  const close = () => {
    action.setError('')
    setOpen(false)
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const payload = {
      skuId, locationId, reason: fields.get('reason'),
      ...(counting ? { countedQuantity: fields.get('quantity') } : { direction: fields.get('direction'), quantity: fields.get('quantity') }),
    }
    const pendingRequest = stableRequest(request.current, payload)
    request.current = pendingRequest
    void action.run(async () => {
      await workspaceMutation('/stock/adjustments', 'POST', { ...payload, requestId: pendingRequest.id })
      request.current = undefined
      close()
      notifySuccess(counting ? 'Physical count recorded.' : 'Stock adjustment recorded.')
      onSaved()
    })
  }
  return <>
    <button className="button" type="button" aria-label={title} onClick={() => setOpen(true)}>{counting ? 'Count stock' : 'Adjust stock'}</button>
    {open && <SaleDialog id={`${counting ? 'count' : 'adjust'}-stock-${skuId}`} title={title} onClose={() => { if (!action.pending) close() }}>
      <form className="sale-dialog-form" onSubmit={submit}>
        <fieldset className="form-fields" disabled={action.pending}>
          {counting ? <p>On hand: {onHand}. Posting sets the balance to the counted quantity.</p> : <label className="field">Change<select name="direction" data-initial-focus="">
            <option value="increase">Add stock</option><option value="decrease">Remove stock</option>
          </select></label>}
          <label className="field">{counting ? 'Counted quantity' : 'Quantity'}<input name="quantity" type="number" min={counting ? '0' : '0.001'} max={1000000000} step="0.001" required data-initial-focus={counting ? '' : undefined} /></label>
          <label className="field">Reason<textarea name="reason" maxLength={500} required /></label>
        </fieldset>
        {action.error && <p className="form-status" role="alert">{action.error}</p>}
        <div className="actions sale-actions">
          <button className="button" type="button" disabled={action.pending} onClick={close}>Cancel</button>
          <button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : counting ? 'Post count' : 'Post adjustment'}</button>
        </div>
      </form>
    </SaleDialog>}
  </>
}
