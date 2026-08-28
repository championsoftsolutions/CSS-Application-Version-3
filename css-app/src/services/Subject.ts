import { emit, on } from './eventBus'

// Minimal RxJS-style Subject — mirrors Oracle AppService's Subject<T> usage
// without pulling in rxjs as a dependency
export class Subject<T> {
  private _key: string

  constructor() {
    // unique channel key per instance
    this._key = `subj_${Math.random().toString(36).slice(2)}`
  }

  next(value: T) {
    emit(this._key, value)
  }

  subscribe(handler: (value: T) => void): () => void {
    return on(this._key, handler)
  }

  asObservable() {
    return {
      subscribe: (handler: (value: T) => void) => this.subscribe(handler),
    }
  }
}
