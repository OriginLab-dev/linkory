import { useSyncExternalStore } from 'react'

const navigationEvent = 'linkory:navigate'

/* Application routes never carry a file extension, so file-like paths stay with the browser. */
const filePath = /\.(?:avif|bmp|csv|docx?|eot|gif|gz|ico|jpe?g|json|m4a|mp3|mp4|pdf|png|svg|tar|tgz|ttf|txt|wav|webm|webp|woff2?|xlsx?|xml|zip)$/i

function currentLocation() {
  return window.location.pathname + window.location.search
}

function subscribe(onChange: () => void) {
  window.addEventListener(navigationEvent, onChange)
  window.addEventListener('popstate', onChange)
  return () => {
    window.removeEventListener(navigationEvent, onChange)
    window.removeEventListener('popstate', onChange)
  }
}

/** Re-render the calling component when the address bar changes without a document reload. */
export function useLocation() {
  return useSyncExternalStore(subscribe, currentLocation)
}

type NavigateOptions = { replace?: boolean }

/** Update the address bar and render the new route without reloading the document. */
export function navigate(path: string, options: NavigateOptions = {}) {
  const url = new URL(path, window.location.href)
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href)
    return
  }
  const target = url.pathname + url.search + url.hash
  if (target === window.location.pathname + window.location.search + window.location.hash) {
    /* A replacement of the current address means refresh the app state, for example after signing out. */
    if (options.replace) window.location.reload()
    return
  }
  if (options.replace) window.history.replaceState(null, '', target)
  else window.history.pushState(null, '', target)
  window.scrollTo(0, 0)
  window.dispatchEvent(new Event(navigationEvent))
}

function handleClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!(anchor instanceof HTMLAnchorElement)) return
  if (anchor.hasAttribute('download') || anchor.relList.contains('external')) return
  if (anchor.target && anchor.target !== '_self') return
  const href = anchor.getAttribute('href')
  if (!href || href.startsWith('#')) return
  let url: URL
  try {
    url = new URL(href, window.location.href)
  } catch {
    return
  }
  if (url.origin !== window.location.origin || url.hash) return
  if (/^\/api(?:\/|$)/.test(url.pathname) || filePath.test(url.pathname)) return
  event.preventDefault()
  navigate(url.pathname + url.search)
}

let installed = false

/**
 * Delegate internal link clicks from the document so links rendered later are covered too.
 * Install this once, before the React root is created.
 */
export function installLinkNavigation() {
  if (installed) return
  installed = true
  document.addEventListener('click', handleClick)
}
