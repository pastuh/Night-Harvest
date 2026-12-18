import type { Api } from '../../preload/index'

declare global {
  interface Window {
    api: Api
  }
}

// React 18 does not know `inert` (React 19 does): it is passed through as an attribute, `''` = on, undefined = off.
declare module 'react' {
  interface HTMLAttributes<T> {
    inert?: '' | undefined
  }
}

export {}