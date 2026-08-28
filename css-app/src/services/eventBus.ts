type Handler = (...args: any[]) => void

const listeners: Map<string, Handler[]> = new Map()

export function emit(event: string, ...args: any[]) {
  ;(listeners.get(event) || []).forEach(h => h(...args))
}

export function on(event: string, handler: Handler): () => void {
  const list = listeners.get(event) || []
  list.push(handler)
  listeners.set(event, list)
  // returns dispose function
  return () => {
    const l = listeners.get(event) || []
    listeners.set(event, l.filter(h => h !== handler))
  }
}
