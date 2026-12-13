import { toast } from 'react-toastify'
import type { Id, ToastOptions } from 'react-toastify'
import { navigate } from './router'

type NotifyOptions = Omit<ToastOptions, 'type'>
const navigationNotice = 'linkory.success'

export function navigateWithSuccess(path: string, message: string) {
  try { window.sessionStorage.setItem(navigationNotice, message) } catch { /* Navigation still works without storage. */ }
  navigate(path)
}

export function showNavigationSuccess() {
  try {
    const message = window.sessionStorage.getItem(navigationNotice)
    window.sessionStorage.removeItem(navigationNotice)
    if (message) notifySuccess(message)
  } catch { /* Storage may be unavailable in private browsing. */ }
}

function resolveToastId(kind: string, message: string, toastId?: Id): Id {
  return toastId ?? `${kind}:${message}`
}

/** Display a deduplicated success toast notification. */
export function notifySuccess(message: string, options?: NotifyOptions): Id {
  return toast.success(message, {
    ...options,
    toastId: resolveToastId('success', message, options?.toastId),
  })
}

/** Display a deduplicated error toast notification. */
export function notifyError(message: string, options?: NotifyOptions): Id {
  return toast.error(message, {
    ...options,
    toastId: resolveToastId('error', message, options?.toastId),
  })
}

/** Display a deduplicated info toast notification. */
export function notifyInfo(message: string, options?: NotifyOptions): Id {
  return toast.info(message, {
    ...options,
    toastId: resolveToastId('info', message, options?.toastId),
  })
}

/** Display a deduplicated warning toast notification. */
export function notifyWarning(message: string, options?: NotifyOptions): Id {
  return toast.warning(message, {
    ...options,
    toastId: resolveToastId('warning', message, options?.toastId),
  })
}
