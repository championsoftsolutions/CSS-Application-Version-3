import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { appService, AppService } from './AppService'

const AppServiceContext = createContext<AppService>(appService)

export function AppServiceProvider({ children }: { children: ReactNode }) {
  // Re-render consumers when login state changes
  const [, setTick] = useState(0)

  useEffect(() => {
    const unsub = appService.isLoginSubject.subscribe(() => setTick(t => t + 1))
    return unsub
  }, [])

  return (
    <AppServiceContext.Provider value={appService}>
      {children}
    </AppServiceContext.Provider>
  )
}

// ── Mirrors Oracle: withAppService / AppStoreContext.Consumer ─────────────────
export function useAppService(): AppService {
  return useContext(AppServiceContext)
}

// Hook that subscribes to menu changes
export function useMenu() {
  const svc = useAppService()
  const [menu, setMenu] = useState(svc.menuList)
  useEffect(() => {
    setMenu(svc.menuList)
    return svc.menuSubject.subscribe(setMenu)
  }, [svc])
  return menu
}

// Hook that subscribes to page changes
export function useCurrentPage() {
  const svc = useAppService()
  const [page, setPage] = useState<any>(svc.currentPage)
  useEffect(() => {
    return svc.pageSubject.subscribe(({ page: p }) => setPage(p))
  }, [svc])
  return page
}
