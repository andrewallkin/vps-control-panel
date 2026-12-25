import type { HistoryPoint } from './dashboardTypes'
import { formatPercent } from './format'

const TWO_HOURS_MS = 2 * 60 * 60 * 1000
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000
const THIRTY_SIX_HOURS_MS = 36 * 60 * 60 * 1000

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

function formatLocalTimeHHmm(date: Date): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
}

export function historyTimeLabel(iso: string): string {
  return formatLocalTimeHHmm(new Date(iso))
}

export function historyAxisTickLabel(tickMs: number, spanMs: number): string {
  const date = new Date(tickMs)
  if (spanMs > THIRTY_SIX_HOURS_MS) {
    return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`
  }
  return formatLocalTimeHHmm(date)
}

export function chartAxisTicks(timesMs: number[]): number[] {
  if (timesMs.length === 0) {
    return []
  }

  let minMs = timesMs[0]!
  let maxMs = timesMs[0]!
  for (let i = 1; i < timesMs.length; i += 1) {
    const t = timesMs[i]!
    if (t < minMs) minMs = t
    if (t > maxMs) maxMs = t
  }
  const span = maxMs - minMs

  if (span > THIRTY_SIX_HOURS_MS) {
    const ticks: number[] = []
    const cursor = new Date(minMs)
    cursor.setHours(0, 0, 0, 0)
    while (cursor.getTime() <= maxMs) {
      const t = cursor.getTime()
      if (t >= minMs) {
        ticks.push(t)
      }
      cursor.setDate(cursor.getDate() + 1)
    }
    return ticks.length > 0 ? ticks : [minMs]
  }

  if (span <= TWO_HOURS_MS) {
    const stepMinutes = 15
    const ticks: number[] = []
    const cursor = new Date(minMs)
    cursor.setSeconds(0, 0)
    cursor.setMinutes(Math.floor(cursor.getMinutes() / stepMinutes) * stepMinutes)
    while (cursor.getTime() <= maxMs) {
      const t = cursor.getTime()
      if (t >= minMs) {
        ticks.push(t)
      }
      cursor.setMinutes(cursor.getMinutes() + stepMinutes)
    }
    return ticks.length > 0 ? ticks : [minMs]
  }

  const stepHours = span > TWELVE_HOURS_MS ? 3 : 1

  const ticks: number[] = []
  const cursor = new Date(minMs)
  cursor.setMinutes(0, 0, 0)
  const alignedHour = Math.floor(cursor.getHours() / stepHours) * stepHours
  cursor.setHours(alignedHour)

  while (cursor.getTime() <= maxMs) {
    const t = cursor.getTime()
    if (t >= minMs) {
      ticks.push(t)
    }
    cursor.setHours(cursor.getHours() + stepHours)
  }

  if (ticks.length === 0) {
    const fallback = new Date(minMs)
    fallback.setMinutes(0, 0, 0)
    return [fallback.getTime()]
  }

  return ticks
}

const MAX_CHART_POINTS = 360

function downsampleSeries<T extends { ts: string; time: number; label: string; value: number }>(
  series: T[],
  maxPoints = MAX_CHART_POINTS,
): T[] {
  if (series.length <= maxPoints) {
    return series
  }
  const bucketSize = series.length / maxPoints
  const out: T[] = []
  for (let i = 0; i < maxPoints; i += 1) {
    const start = Math.floor(i * bucketSize)
    const end = Math.min(series.length, Math.floor((i + 1) * bucketSize))
    if (start >= end) continue
    let sum = 0
    for (let j = start; j < end; j += 1) {
      sum += series[j]!.value
    }
    const representative = series[Math.floor((start + end - 1) / 2)]!
    out.push({
      ...representative,
      value: sum / (end - start),
    })
  }
  return out
}

export function cpuHistoryChart(points: HistoryPoint[]) {
  return downsampleSeries(
    points
      .map((p) => ({
        ts: p.ts,
        time: Date.parse(p.ts),
        label: historyTimeLabel(p.ts),
        value: Number(p.cpu_percent),
      }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value)),
  )
}

export function memoryHistoryChart(points: HistoryPoint[]) {
  return downsampleSeries(
    points
      .map((p) => ({
        ts: p.ts,
        time: Date.parse(p.ts),
        label: historyTimeLabel(p.ts),
        value: p.mem_total > 0 ? (p.mem_used / p.mem_total) * 100 : 0,
      }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value)),
  )
}

export function diskHistoryChart(points: HistoryPoint[], mountPath: string) {
  return downsampleSeries(
    points
      .map((p) => {
        const disk = p.disks.find((d) => d.path === mountPath)
        return {
          ts: p.ts,
          time: Date.parse(p.ts),
          label: historyTimeLabel(p.ts),
          value: Number(disk?.percent ?? 0),
        }
      })
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value)),
  )
}

export function chartTableRows(
  data: { ts: string; value: number }[],
  formatValue: (v: number) => string,
) {
  return data.map((row) => ({
    label: historyTimeLabel(row.ts),
    value: formatValue(row.value),
  }))
}

export const percentChartFormatter = (v: number) => formatPercent(v, 0)
