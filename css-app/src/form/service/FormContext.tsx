// @refresh reset
// ── FormContext.tsx ───────────────────────────────────────────────────────────
// React context + hooks for FormService. No Formily dependencies.

import { createContext, useContext, useEffect, useReducer, useMemo, useRef, ReactNode } from 'react'
import { FormService, IFormMeta } from './FormService'
import { useAppService } from '../../services/AppServiceContext'

export const FormServiceContext = createContext<FormService | null>(null)

export function useFormService(): FormService {
  const ctx = useContext(FormServiceContext)
  if (!ctx) throw new Error('useFormService must be inside <FormServiceProvider>')
  return ctx
}

/**
 * useFormState — subscribes to FormService and re-renders on any change.
 * Returns the service instance directly (all state is on the instance).
 */
export function useFormState() {
  const svc = useFormService()
  const [, forceUpdate] = useReducer(x => x + 1, 0)
  useEffect(() => svc.subscribe(forceUpdate), [svc])
  return svc
}

export function FormServiceProvider({
  schema, appName, appVars, children, screenPerms,
}: {
  schema: IFormMeta; appName: string; appVars: Record<string, any>; children: ReactNode
  screenPerms?: { canNew: boolean; canView: boolean; canEdit: boolean; canDelete: boolean; canAll: boolean } | null
}) {
  // Keep a ref that always holds the latest appVars (variables + appFunctions).
  // Updated on every render — no re-render triggered, no stale closure.
  // This solves the race where _loadAppFunctions completes after FormService was created.
  const appVarsRef = useRef(appVars)
  appVarsRef.current = { ...appVars, tsid: schema.name.trim() }

  // One FormService instance per schema.name + appName combination.
  // The ref is passed so buildEventScope always reads current functions.
  const svc = useMemo(
    () => {
      const instance = new FormService(schema, appName, { ...appVars, tsid: schema.name.trim() }, appVarsRef)
      // Set screenPerms immediately so newForm()/openForm() see the correct
      // permissions — if set via useEffect they'd fire after the first render
      // with screenPerms=null (unrestricted) and never re-apply read-only.
      instance.screenPerms = screenPerms ?? null
      return instance
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schema.name, appName]
  )

  // Re-apply if screenPerms change after mount (e.g. appSvc re-resolves perms)
  useEffect(() => {
    svc.screenPerms = screenPerms ?? null
  }, [svc, screenPerms])

  // Bridge form action scripts' openReport/openScreen/navigate up to the host
  // (Home registers AppService.onOpenPage). Delegating closure always reads the
  // latest AppService callback.
  const appService = useAppService()
  useEffect(() => {
    svc.onOpenPage = (ltype, name, params, popUp, popupSize) => appService.onOpenPage?.(ltype, name, params, popUp, popupSize)
    return () => { svc.onOpenPage = undefined }
  }, [svc, appService])

  return (
    <FormServiceContext.Provider value={svc}>
      {children}
    </FormServiceContext.Provider>
  )
}