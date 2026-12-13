import { useAuthAction } from './auth'
import { clearPosStorage } from './offline-sales'
import { navigate } from './router'
import { AnimatedHome, HomePreview } from './HomeMotion'
import type { AuthSession } from './auth'
import { authPost } from './auth'
import { AuthError, Brand, TryNow, Highlights, Icon } from './auth-ui'
import { steps, shops, features } from './home-content'
import './App.css'
import './Home.css'

export default function Home({ session }: { session: AuthSession | null | undefined }) {
  const action = useAuthAction()
  const signedIn = session?.type === 'workspace'
  function signOut() {
    void action.run(async () => {
      await authPost('logout')
      clearPosStorage()
      navigate('/', { replace: true })
    })
  }
  return (
    <AnimatedHome>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="site-header">
        <div className="container header-inner">
          <Brand />
          <nav aria-label="Homepage sections" className="section-links">
            <a href="#how-it-works">How it works</a>
            <a href="#shop-types">Who it's for</a>
            <a href="#features">Features</a>
          </nav>
          <nav aria-label="Account" className="actions">
            {signedIn ?
              <><a className="button primary" href="/app">Workspace</a><button className="button" onClick={signOut} disabled={action.pending}>{action.pending ? 'Signing out...' : 'Sign out'}</button></> :
              <><a className="button" href="/login">Sign in</a><TryNow /></>}
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        {action.error && <div className="container"><AuthError message={action.error} /></div>}
        <section className="container home-hero" aria-labelledby="home-title">
          <div className="home-hero-copy">
            <h1 id="home-title">Run your shop from stockroom to checkout.</h1>
            <p>Use Linkory Cloud to track stock, take sales, and understand what sells. Start with one shop and add locations when you need them.</p>
            <div className="actions">
              {signedIn ? <a className="button primary" href="/app">Open workspace</a> : <TryNow />}
              <a className="button" href="#how-it-works"><Icon name="down" />See how it works</a>
            </div>
          </div>
          <HomePreview />
        </section>
        <section id="how-it-works" className="section tinted" aria-labelledby="how-title">
          <div className="container">
            <h2 id="how-title" data-home-reveal="">How it works</h2>
            <p data-home-reveal="">Go from a new workspace to your first checkout in three steps.</p>
            <Highlights items={steps} ordered animated />
          </div>
        </section>
        <section id="shop-types" className="section" aria-labelledby="shops-title">
          <div className="container">
            <h2 id="shops-title" data-home-reveal="">Built for different kinds of shops</h2>
            <p data-home-reveal="">Use the catalog fields that fit what you sell.</p>
            <Highlights items={shops} animated />
          </div>
        </section>
        <section id="features" className="section tinted" aria-labelledby="features-title">
          <div className="container">
            <h2 id="features-title" data-home-reveal="">See what's happening in your shop</h2>
            <Highlights items={features} animated />
          </div>
        </section>
        {!signedIn && <section className="section container closing" aria-labelledby="closing-title" data-home-reveal="">
          <div>
            <h2 id="closing-title">Set up your first shop</h2>
            <p>Already registered? Bookmark the direct sign-in page.</p>
          </div>
          <div className="actions">
            <a className="button" href="/login">Sign in</a>
            <TryNow />
          </div>
        </section>}
      </main>
      <footer className="site-footer">
        <div className="container footer-inner">
          <Brand />
          {signedIn ? <p>Signed in to {session.shop.displayName}</p> : <a href="/login">Sign in to Linkory Cloud</a>}
        </div>
      </footer>
    </AnimatedHome>
  )
}