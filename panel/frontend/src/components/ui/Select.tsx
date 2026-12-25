import { CaretDown } from '@phosphor-icons/react'
import { forwardRef, type SelectHTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean
  mono?: boolean
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, invalid, mono, children, ...props },
  ref,
) {
  const isMono = mono || (typeof className === 'string' && /\bfont-mono\b/.test(className))
  return (
    <div className={cn('relative w-full', className)}>
      <select
        ref={ref}
        className={cn(
          'h-11 w-full appearance-none rounded-xl border bg-card pl-3 pr-9 text-base text-foreground transition-colors duration-150',
          invalid || props['aria-invalid']
            ? 'border-destructive'
            : 'border-border-strong focus:border-accent',
          isMono && 'font-mono',
        )}
        {...props}
      >
        {children}
      </select>
      <CaretDown
        weight="bold"
        aria-hidden
        className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  )
})
