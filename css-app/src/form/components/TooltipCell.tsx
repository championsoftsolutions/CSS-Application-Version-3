import React, { FC, useState } from 'react'
import { ResizableTooltip } from './ResizableTooltip'

// Simple template: replace {fieldname} with row values
function textFormat(template: string, row: Record<string, any>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const v = row[key]
    if (v == null) return ''
    // Format ISO date strings
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
      const d = new Date(v)
      if (!isNaN(d.getTime())) {
        const dd  = String(d.getDate()).padStart(2, '0')
        const mon = d.toLocaleString('en-GB', { month: 'short' }).toUpperCase()
        const yy  = String(d.getFullYear()).slice(-2)
        return `${dd}-${mon}-${yy}`
      }
    }
    return String(v)
  })
}

function fixNewlines(str: string): string {
  return str.replace(/\\r\\n/g, '  \n').replace(/\\n/g, '  \n').replace(/\\r/g, '  \n')
}

function formatDatesInText(str: string): string {
  return str.replace(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g,
    iso => {
      const d = new Date(iso)
      if (isNaN(d.getTime())) return iso
      const dd  = String(d.getDate()).padStart(2, '0')
      const mon = d.toLocaleString('en-GB', { month: 'short' }).toUpperCase()
      const yy  = String(d.getFullYear()).slice(-2)
      return `${dd}-${mon}-${yy}`
    }
  )
}

interface TooltipCellProps {
  col          : { tooltipValue?: string; tooltipSql?: string; cname: string }
  row          : Record<string, any>
  displayValue : React.ReactNode
  exeToolSql   : (sql: string, row: Record<string, any>) => Promise<any[]>
}

export const TooltipCell: FC<TooltipCellProps> = ({ col, row, displayValue, exeToolSql }) => {
  const [tooltipContent, setTooltipContent] = useState('')
  const [tableData,      setTableData     ] = useState<any[] | null>(null)
  const [tableTitle,     setTableTitle    ] = useState('')
  const [fetched,        setFetched       ] = useState(false)

  const handleOpen = async () => {
    if (fetched) return
    try {
      if (col.tooltipSql) {
        const data = await exeToolSql(col.tooltipSql, row)
        if (!data?.length) {
          setTooltipContent('_No data found._')
        } else if (data.length === 1 && col.tooltipValue) {
          const raw = textFormat(col.tooltipValue, { ...data[0], ...row })
          setTooltipContent(formatDatesInText(fixNewlines(raw)))
        } else {
          if (col.tooltipValue) {
            const raw = textFormat(col.tooltipValue, row)
            setTableTitle(formatDatesInText(fixNewlines(raw)))
          }
          setTableData(data)
        }
      } else if (col.tooltipValue) {
        const raw = textFormat(col.tooltipValue, row)
        setTooltipContent(formatDatesInText(fixNewlines(raw)))
      }
    } catch (err) {
      console.error('Tooltip fetch error:', err)
      setTooltipContent('_Error loading tooltip._')
    } finally {
      setFetched(true)
    }
  }

  return (
    <ResizableTooltip
      content    ={tooltipContent}
      tableData  ={tableData}
      tableTitle ={tableTitle}
      onOpen     ={handleOpen}
      initWidth  ={460}
      initHeight ={300}
    >
      {displayValue}
    </ResizableTooltip>
  )
}
