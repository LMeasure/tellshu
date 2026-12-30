import { useSyncExternalStore } from 'react'

// Wide touch displays use the desktop shell too. A mouse or trackpad lets
// split-screen windows keep their sidebar at smaller widths.
export const DESKTOP_MIN_WIDTH = 1024
const query = `(min-width: ${DESKTOP_MIN_WIDTH}px), (min-width: 600px) and (any-pointer: fine), (min-width: 600px) and (hover: hover)`

function media(query: string) {
  const match = typeof window !== 'undefined' && window.matchMedia?.(query)
  const subscribe = (update: () => void) => {
    if (!match) return () => {}
    if (match.addEventListener) {
      match.addEventListener('change', update)
      return () => match.removeEventListener('change', update)
    }
    match.addListener(update)
    return () => match.removeListener(update)
  }
  return () => useSyncExternalStore(subscribe, () => !!match && match.matches, () => false)
}

export const useIsDesktop = media(query)
export const useCompactRail = media('(max-width: 1100px)')
