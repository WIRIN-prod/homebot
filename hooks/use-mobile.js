import * as React from "react"

const QUERY = "(max-width: 999px)" // as NARROW in app/ui/shell.js and --breakpoint-md

// right from the first paint, so nothing is laid out for the other size first; false on the server
export const useIsMobile = () => React.useSyncExternalStore(
  (changed) => { const m = matchMedia(QUERY); m.addEventListener("change", changed); return () => m.removeEventListener("change", changed) },
  () => matchMedia(QUERY).matches, () => false)
