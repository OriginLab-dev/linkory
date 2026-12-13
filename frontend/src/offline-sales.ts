import { useEffect, useState } from 'react'

const storagePrefix = 'linkory.pos.'

/** Clear every POS key for this tab when the user signs out. */
export function clearPosStorage() {
  try {
    for (const storageKey of Object.keys(sessionStorage)) {
      if (storageKey.startsWith(storagePrefix)) sessionStorage.removeItem(storageKey)
    }
  } catch { /* Storage may be unavailable in private browsing. */ }
}

export function useOnlineStatus() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const reconnect = () => setOnline(true)
    const disconnect = () => setOnline(false)
    window.addEventListener('online', reconnect)
    window.addEventListener('offline', disconnect)
    return () => {
      window.removeEventListener('online', reconnect)
      window.removeEventListener('offline', disconnect)
    }
  }, [])
  return online
}
