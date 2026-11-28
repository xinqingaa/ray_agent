import * as React from 'react'

const OverlayContainerContext = React.createContext<HTMLElement | null>(null)

export const OverlayContainerProvider = OverlayContainerContext.Provider

export function useOverlayContainer() {
  return React.useContext(OverlayContainerContext)
}

export function mergeRefs<T>(...refs: (React.Ref<T> | undefined)[]) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (!ref) continue
      if (typeof ref === 'function') ref(node)
      else (ref as React.MutableRefObject<T | null>).current = node
    }
  }
}
