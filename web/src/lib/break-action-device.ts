export const MAX_MOBILE_BREAK_ACTION_WIDTH = 800
export const COARSE_POINTER_MEDIA_QUERY = '(pointer: coarse)'
export const BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE =
  'Break actions are available only on laptop/desktop.'

export interface BreakActionDeviceSignals {
  viewportWidth: number
  maxTouchPoints: number
  hasCoarsePrimaryPointer: boolean
}

interface BreakActionEventTarget extends EventTarget {
  matchMedia(query: string): EventTarget
}

export function getBreakActionDeviceSignals(): BreakActionDeviceSignals {
  return {
    viewportWidth: window.innerWidth,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasCoarsePrimaryPointer: window.matchMedia(COARSE_POINTER_MEDIA_QUERY).matches,
  }
}

export function isBreakActionAllowed({
  viewportWidth,
  maxTouchPoints,
  hasCoarsePrimaryPointer,
}: BreakActionDeviceSignals): boolean {
  const isMobileViewport = viewportWidth <= MAX_MOBILE_BREAK_ACTION_WIDTH
  // Browsers cannot distinguish a phone from a laptop whose primary pointer is coarse.
  const isTouchFirst = maxTouchPoints > 0 && hasCoarsePrimaryPointer
  return !isMobileViewport && !isTouchFirst
}

export function getBreakActionAvailability(): boolean {
  return isBreakActionAllowed(getBreakActionDeviceSignals())
}

export function subscribeToBreakActionDevice(
  onChange: () => void,
  target: BreakActionEventTarget = window,
): () => void {
  const coarsePointer = target.matchMedia(COARSE_POINTER_MEDIA_QUERY)
  target.addEventListener('resize', onChange)
  target.addEventListener('orientationchange', onChange)
  coarsePointer.addEventListener('change', onChange)
  return () => {
    target.removeEventListener('resize', onChange)
    target.removeEventListener('orientationchange', onChange)
    coarsePointer.removeEventListener('change', onChange)
  }
}
