import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useEffect,
  type ReactNode,
} from 'react'
import Icon from './Icon'

interface Toast {
  id: number
  type: 'success' | 'error'
  message: string
  celebration: boolean
}

interface ToastContextValue {
  success: (message: string, options?: { celebration?: boolean }) => void
  error: (message: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

function ToastItem({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  useEffect(() => {
    const duration = toast.celebration ? 1350 : toast.type === 'success' ? 4000 : 7000
    const timer = window.setTimeout(() => dismiss(toast.id), duration)
    return () => window.clearTimeout(timer)
  }, [dismiss, toast])

  return (
    <div
      className={`toast toast-${toast.type}${toast.celebration ? ' toast-celebration' : ''}`}
      role={toast.type === 'error' ? 'alert' : 'status'}
      aria-atomic="true"
    >
      <span className="toast-icon" aria-hidden="true">
        {toast.type === 'success' ? <Icon name="check" size={18} /> : '!'}
      </span>
      <p>{toast.message}</p>
      <button type="button" className="toast-dismiss" onClick={() => dismiss(toast.id)}>
        Dismiss
      </button>
    </div>
  )
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(0)
  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])
  const addToast = useCallback((type: Toast['type'], message: string, celebration = false) => {
    const id = ++nextId.current
    setToasts((current) => [...current.slice(-2), { id, type, message, celebration }])
  }, [])
  const success = useCallback(
    (message: string, options?: { celebration?: boolean }) =>
      addToast('success', message, options?.celebration ?? false),
    [addToast],
  )
  const error = useCallback((message: string) => addToast('error', message), [addToast])
  const value = useMemo(() => ({ success, error }), [success, error])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-viewport" role="region" aria-label="Notifications">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} dismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const toast = useContext(ToastContext)
  if (!toast) throw new Error('useToast must be used within a ToastProvider.')
  return toast
}
