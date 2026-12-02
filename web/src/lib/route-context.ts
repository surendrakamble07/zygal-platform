import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

export interface RouteSnapshot {
  pathname: string
  search: string
  hash: string
}

export interface DetailNavigationState {
  returnTo: RouteSnapshot
  context: unknown
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createDetailNavigationState(
  location: RouteSnapshot,
  context: unknown,
): DetailNavigationState {
  return {
    returnTo: {
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
    },
    context,
  }
}

export function resolveDetailNavigationState(
  state: unknown,
  fallbackPath: string,
  isAllowedPath: (pathname: string) => boolean,
): DetailNavigationState {
  if (!isRecord(state) || !isRecord(state.returnTo)) {
    return { returnTo: { pathname: fallbackPath, search: '', hash: '' }, context: undefined }
  }

  const { pathname, search, hash } = state.returnTo
  if (
    typeof pathname !== 'string'
    || !isAllowedPath(pathname)
    || typeof search !== 'string'
    || typeof hash !== 'string'
  ) {
    return { returnTo: { pathname: fallbackPath, search: '', hash: '' }, context: undefined }
  }

  return {
    returnTo: { pathname, search, hash },
    context: state.context,
  }
}

export function createPageContext<T>(section: string, value: T) {
  return { section, value }
}

export function usePersistedPageContext(context: unknown) {
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    navigate(
      `${location.pathname}${location.search}${location.hash}`,
      { replace: true, state: context },
    )
  }, [context, location.hash, location.pathname, location.search, navigate])
}

export function readPageContext<T>(
  state: unknown,
  section: string,
  isContext: (value: unknown) => value is T,
): T | undefined {
  if (!isRecord(state) || state.section !== section || !isContext(state.value)) return undefined
  return state.value
}
