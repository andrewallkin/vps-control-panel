import type { ReactNode } from 'react'

export interface PageHeaderProps {
  title: ReactNode
  description?: ReactNode
  breadcrumbs?: ReactNode
  actions?: ReactNode
  className?: string
}

export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  className = '',
}: PageHeaderProps) {
  return (
    <div className={`flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between ${className}`}>
      <div className="min-w-0">
        {breadcrumbs ? <div className="mb-1.5">{breadcrumbs}</div> : null}
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-[32px] sm:leading-tight">
          {title}
        </h1>
        {description ? (
          <div className="mt-1 text-sm text-muted-foreground sm:text-base">{description}</div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:gap-3">{actions}</div>
      ) : null}
    </div>
  )
}
