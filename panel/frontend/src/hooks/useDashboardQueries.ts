import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  fetchContainerMetrics,
  fetchCurrentMetrics,
  fetchDashboardSummary,
  fetchDockerDf,
  fetchMetricsHistory,
} from '../lib/dashboardApi'

export type MetricsHistoryHours = 1 | 6 | 24 | 168

export function useCurrentMetricsQuery() {
  return useQuery({
    queryKey: ['metrics', 'current'],
    queryFn: fetchCurrentMetrics,
    refetchInterval: 5000,
  })
}

export function useMetricsHistoryQuery(hours: MetricsHistoryHours = 24) {
  return useQuery({
    queryKey: ['metrics', 'history', hours],
    queryFn: () => fetchMetricsHistory(hours),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

export function useContainerMetricsQuery() {
  return useQuery({
    queryKey: ['metrics', 'containers'],
    queryFn: fetchContainerMetrics,
    refetchInterval: 5000,
  })
}

export function useDockerDfQuery() {
  return useQuery({
    queryKey: ['docker', 'df'],
    queryFn: fetchDockerDf,
    refetchInterval: 60_000,
  })
}

export function useDashboardSummaryQuery() {
  return useQuery({
    queryKey: ['dashboard', 'summary'],
    queryFn: fetchDashboardSummary,
    refetchInterval: 30_000,
  })
}
