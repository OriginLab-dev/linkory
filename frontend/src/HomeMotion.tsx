import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'

const shops = ['Grocery', 'Stationery', 'Beauty', 'Electronics', 'Clothing']
const interval = 3000
const exitDuration = 900

export function AnimatedHome({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = root.current
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!element || motion.matches || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.setAttribute('data-revealed', '')
        observer.unobserve(entry.target)
      }
    }, { threshold: 0.15 })
    for (const target of element.querySelectorAll('[data-home-reveal]')) observer.observe(target)
    element.setAttribute('data-reveal-ready', '')
    return () => {
      element.removeAttribute('data-reveal-ready')
      observer.disconnect()
    }
  }, [])
  return <div className="home" ref={root}>{children}</div>
}

export function HomePreview() {
  const panel = useRef<HTMLElement>(null)
  const [slide, setSlide] = useState({ active: 0, leaving: -1, sequence: 0 })
  const [rotation, setRotation] = useState<'auto' | 'paused' | 'play-with-motion'>('auto')
  const [visible, setVisible] = useState(() => !('IntersectionObserver' in window))
  const [hidden, setHidden] = useState(() => document.hidden)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const animate = !reduced || rotation === 'play-with-motion'
  const autoplay = animate && rotation !== 'paused'
  const playing = autoplay && visible && !hidden

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateMotion = () => setReduced(preference.matches)
    const updateVisibility = () => setHidden(document.hidden)
    preference.addEventListener('change', updateMotion)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      preference.removeEventListener('change', updateMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [])

  useEffect(() => {
    if (!panel.current || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(panel.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!playing) return
    const timer = window.setTimeout(() => setSlide(({ active, sequence }) => ({
      active: (active + 1) % shops.length, leaving: active, sequence: sequence + 1,
    })), interval)
    return () => window.clearTimeout(timer)
  }, [playing, slide.active])

  useEffect(() => {
    if (slide.leaving === -1) return
    const timer = window.setTimeout(() => {
      setSlide((current) => current.sequence === slide.sequence ? { ...current, leaving: -1 } : current)
    }, animate ? exitDuration : 0)
    return () => window.clearTimeout(timer)
  }, [animate, slide.leaving, slide.sequence])

  function showPreview(index: number) {
    setSlide((current) => current.active === index ? current : {
      active: index, leaving: animate ? current.active : -1, sequence: current.sequence + 1,
    })
  }

  return (
    <figure className="home-preview" ref={panel} aria-label="Point-of-sale previews"
      data-playing={playing} data-motion={animate}
      style={{ '--preview-interval': `${interval}ms` } as CSSProperties}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && event.target.matches(':focus-visible')) {
          setRotation('paused')
        }
      }}>
      <div className="home-preview-glow home-preview-glow-top" aria-hidden="true" />
      <div className="home-preview-glow home-preview-glow-bottom" aria-hidden="true" />
      {slide.sequence > 0 && <div className="home-preview-flash" key={slide.sequence} aria-hidden="true" />}
      <div className="home-preview-stack">
        {shops.map((shop, index) => {
          const active = index === slide.active
          return <div className="home-preview-card" key={shop} aria-hidden={!active} data-leaving={index === slide.leaving}
            style={{ '--depth': (index - slide.active + shops.length) % shops.length } as CSSProperties}>
            <img src={`/home-preview/${shop.toLowerCase()}.jpg`} alt={`${shop} point of sale`}
              fetchPriority={index === 0 ? 'high' : 'low'} decoding={index === 0 ? 'auto' : 'async'} />
          </div>
        })}
      </div>
      <div className="home-preview-controls">
        <div className="home-preview-options" role="group" aria-label="Choose a shop preview">
          {shops.map((shop, index) => <button className="home-preview-option" type="button" key={shop}
            aria-label={`Show ${shop} preview`} aria-pressed={index === slide.active} onClick={() => showPreview(index)}>
            <span key={playing && index === slide.active ? slide.sequence : 'idle'} />
          </button>)}
        </div>
        <button className="home-preview-toggle" type="button" aria-label={autoplay ? 'Pause previews' : 'Play previews'}
          onClick={() => setRotation(autoplay ? 'paused' : reduced ? 'play-with-motion' : 'auto')}>
          <span className={autoplay ? 'home-preview-pause-icon' : 'home-preview-play-icon'} aria-hidden="true" />
        </button>
      </div>
    </figure>
  )
}
