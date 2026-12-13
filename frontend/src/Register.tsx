import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { authPost, useAuthAction } from './auth'
import type { Workspace } from './auth'
import { AccountLayout, Field, AuthError, SuccessDialog, Icon } from './auth-ui'

export default function Register() {
  const [shopDetails, setShopDetails] = useState(false)
  const [shopType, setShopType] = useState('')
  const [success, setSuccess] = useState<Workspace | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const ownerForm = useRef<HTMLFormElement>(null)
  const action = useAuthAction()

  function changeStep(showShopDetails: boolean) {
    flushSync(() => {
      setShopDetails(showShopDetails)
      action.setError('')
    })
    heading.current?.focus()
  }

  function continueToShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const { ownerName, email, password } = Object.fromEntries(new FormData(event.currentTarget))
    if (!String(ownerName).trim()) {
      action.setError('Enter your full name.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      action.setError('Enter a valid email address.')
      return
    }
    if (Array.from(String(password)).length < 15) {
      action.setError('Use at least 15 characters for your password.')
      return
    }
    changeStep(true)
  }

  function createShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ownerForm.current) return
    const values = { ...Object.fromEntries(new FormData(ownerForm.current)), ...Object.fromEntries(new FormData(event.currentTarget)) }
    void action.run(async () => {
      const session = await authPost<Workspace>('register', values)
      if (session.type !== 'workspace' || !session.shop?.shopCode) throw new Error('Could not confirm registration. Try signing in.')
      setSuccess(session)
    })
  }

  if (success) return <AccountLayout><SuccessDialog shopCode={success.shop.shopCode ?? ''} /></AccountLayout>

  return (
    <AccountLayout>
      <h1 tabIndex={-1} ref={heading}>{shopDetails ? 'Set up your shop' : 'Create your owner account'}</h1>
      <p className="account-intro">{shopDetails ? 'Step 2 of 2 · Business details' : 'Step 1 of 2 · Owner details'}</p>
      <form hidden={shopDetails} ref={ownerForm} onSubmit={continueToShop}>
        <Field id="owner-name" name="ownerName" label="Full name" autoComplete="name" maxLength={120} required />
        <Field id="owner-email" name="email" label="Email address" type="email" autoComplete="email" maxLength={254} required />
        <Field id="owner-password" name="password" label="Password" type="password" autoComplete="new-password" minLength={15} maxLength={256} hint="Use at least 15 characters." required />
        <button className="button primary full" type="submit"><Icon name="arrow" />Continue to shop details</button>
      </form>
      <form hidden={!shopDetails} onSubmit={createShop} aria-busy={action.pending}>
        <fieldset className="form-fields" disabled={action.pending}>
          <div className="field-grid">
            <Field id="business-name" name="businessName" label="Business name" autoComplete="organization" maxLength={120} required />
            <Field id="shop-name" name="shopName" label="Shop display name" maxLength={120} required />
            <div className="field">
              <label htmlFor="shop-type">Shop type</label>
              <select id="shop-type" name="shopType" value={shopType} onChange={(event) => setShopType(event.target.value)} required>
                <option value="" disabled>Select a shop type</option>
                <option>Grocery &amp; general retail</option>
                <option>Electrical &amp; electronics</option>
                <option>Clothing</option>
                <option>Footwear</option>
                <option>Other</option>
              </select>
            </div>
            <Field id="business-phone" name="phone" label="Business phone (optional)" type="tel" autoComplete="tel" maxLength={40} />
          </div>
          {shopType === 'Other' && <Field id="custom-shop-type" name="customShopType" label="Describe your shop type" maxLength={120} required />}
          <Field id="shop-gstin" name="gstin" label="GSTIN (optional)" maxLength={32} />
          <Field id="business-address" name="address" label="Business address (optional)" autoComplete="street-address" maxLength={400} />
          <div className="field">
            <label htmlFor="business-description">Description (optional)</label>
            <textarea id="business-description" name="description" rows={3} maxLength={1000} />
          </div>
          <div className="actions">
            <button className="button" type="button" onClick={() => changeStep(false)}>Back</button>
            <button className="button primary" type="submit"><Icon name="arrow" />{action.pending ? 'Creating shop…' : 'Create shop'}</button>
          </div>
        </fieldset>
      </form>
      <AuthError message={action.error} />
      <p className="account-links">Already registered? <a href="/login">Sign in</a></p>
    </AccountLayout>
  )
}