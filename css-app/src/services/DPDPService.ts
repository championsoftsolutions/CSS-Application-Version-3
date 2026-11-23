/**
 * DPDPService — client-side helper for Digital Personal Data Protection audit logging.
 * Sends fire-and-forget POST requests to /api/dpdp/:app/log.
 * All errors are swallowed so DPDP logging never blocks user interactions.
 */

import { apiInstance } from '../api'

export type DPDPEventType = 'VIEW' | 'EDIT' | 'DELETE' | 'EXPORT' | 'CONSENT' | 'REQUEST'

interface LogEvent {
  event_type: DPDPEventType
  screen: string
  record_id?: string | number
  pii_fields?: string[]
  purpose?: string
  outcome?: 'SUCCESS' | 'DENIED' | 'PARTIAL'
  extra?: Record<string, any>
}

class DPDPService {
  private appName = ''
  private username = ''
  private enabled  = false

  init(appName: string, username: string, dpdpEnabled = false) {
    this.appName  = appName
    this.username = username
    this.enabled  = dpdpEnabled
  }

  getUsername() { return this.username }

  /** Get PII field names from a form schema */
  getPIIFields(schema: any): string[] {
    if (!schema?.documents) return []
    const fields = schema.documents
      .flatMap((d: any) => d.fields ?? [])
      .filter((f: any) => f.isPII === true || (f as any).isPII === 'true')
      .map((f: any) => f.name as string)
    console.log('[DPDP] getPIIFields for', schema?.name, '→', fields)
    return fields
  }

  /** Log a DPDP event — fire and forget, never throws */
  log(evt: LogEvent): void {
    if (!this.enabled || !this.appName) return
    console.log('[DPDP] log', evt.event_type, evt.screen, evt.record_id, evt.pii_fields)
    apiInstance.post(`/api/dpdp/${this.appName}/log`, {
      ...evt,
      screen: String(evt.screen ?? '').trim(),
      username:   this.username,
      ip_address: '', // server-side resolved
    }).catch(() => {/* swallow */})
  }

  /** Auto-log VIEW when a form with PII fields is opened */
  logView(schema: any, recid: string | number) {
    const pii = this.getPIIFields(schema)
    if (!pii.length) return
    this.log({
      event_type: 'VIEW',
      screen:     String(schema.name ?? '').trim(),
      record_id:  String(recid),
      pii_fields: pii,
      purpose:    'Form record opened',
    })
  }

  /** Auto-log EDIT when a form with PII fields is saved */
  logEdit(schema: any, recid: string | number, changedPIIFields: string[]) {
    if (!changedPIIFields.length) return
    console.log('[DPDP] logEdit', schema.name, recid, changedPIIFields)
    this.log({
      event_type: 'EDIT',
      screen:     String(schema.name ?? '').trim(),
      record_id:  String(recid),
      pii_fields: changedPIIFields,
      purpose:    'Form record saved',
    })
  }

  /** Log EXPORT when data is downloaded (report/Excel) */
  logExport(screen: string, format: string, rowCount: number) {
    console.log('[DPDP] logExport', screen, format, rowCount, 'enabled:', this.enabled, 'app:', this.appName)
    // Export of any data is auditable, but only after service is initialised
    if (!this.enabled || !this.appName) return
    apiInstance.post(`/api/dpdp/${this.appName}/log`, {
      event_type: 'EXPORT',
      screen:     String(screen ?? '').trim(),
      record_id:  '',
      pii_fields: null,
      username:   this.username,
      ip_address: '',
      purpose:    `Data exported as ${format} — ${rowCount} rows`,
      outcome:    'SUCCESS',
      extra:      JSON.stringify({ format, rowCount }),
    }).catch(() => {/* swallow */})
  }

  /** Log DELETE */
  logDelete(schema: any, recid: string | number) {
    const pii = this.getPIIFields(schema)
    this.log({
      event_type: 'DELETE',
      screen:     String(schema.name ?? '').trim(),
      record_id:  String(recid),
      pii_fields: pii,
      purpose:    'Form record deleted',
    })
  }

  /** Raise a data subject request */
  async raiseRequest(
    appName: string,
    request_type: 'ACCESS' | 'ERASURE' | 'CORRECTION' | 'PORTABILITY',
    screen: string,
    record_id: string | number,
    notes?: string
  ) {
    const res = await apiInstance.post(`/api/dpdp/${appName}/request`, {
      request_type,
      requester: this.username,
      screen,
      record_id: String(record_id),
      notes,
    })
    return res.data
  }

  /** Record consent */
  async recordConsent(
    appName: string,
    screen: string,
    record_id: string | number,
    consent_for: string,
    granted: boolean,
    notes?: string
  ) {
    const res = await apiInstance.post(`/api/dpdp/${appName}/consent`, {
      screen,
      record_id: String(record_id),
      username:  this.username,
      consent_for,
      granted,
      notes,
    })
    return res.data
  }
}

export const dpdpService = new DPDPService()