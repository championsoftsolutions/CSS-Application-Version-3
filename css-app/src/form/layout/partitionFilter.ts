/**
 * Table Partition → "ListView / Search filter" (Form Properties).
 * Adds  t1."<partition field>" = :__part_value  (value of the chosen application parameter /
 * variable, e.g. login_finyear) to a ListView / Search query on the master table (alias t1).
 * PostgreSQL then reads only that partition — same as querying e.g. parhdr_p_2026_27 directly,
 * but it still works when a value's rows sit in the DEFAULT partition.
 */
export function withPartitionFilter(sql: string, params: Record<string, any>, svc: any): { sql: string; params: Record<string, any> } {
  const pf = svc?.partitionFilter?.() as { field: string; value: any } | null
  if (!pf || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(pf.field)) return { sql, params }
  const up = sql.toUpperCase()
  const o = up.lastIndexOf('ORDER BY'), l = up.lastIndexOf('LIMIT')
  const at = o > 0 ? o : l > 0 ? l : sql.length
  const hasWhere = up.slice(0, at).includes('WHERE')
  return {
    sql: sql.slice(0, at).trimEnd() + (hasWhere ? ' AND ' : ' WHERE ') + `t1."${pf.field}" = :__part_value ` + sql.slice(at),
    params: { ...params, __part_value: pf.value },
  }
}