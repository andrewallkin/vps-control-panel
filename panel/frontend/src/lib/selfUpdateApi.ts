import { apiJson } from './api'

export interface SelfUpdateStart {
  status: string
  log?: string
}

export interface SelfUpdateStatus {
  running: boolean
  exit_code?: number | null
  lines: string[]
  next: number
}

export async function startSelfUpdate(): Promise<SelfUpdateStart> {
  return apiJson<SelfUpdateStart>('/api/update/self', { method: 'POST' })
}

export async function fetchSelfUpdateStatus(since: number): Promise<SelfUpdateStatus> {
  return apiJson<SelfUpdateStatus>(`/api/update/status?since=${since}`)
}
