import { FLAGS, type FlagStatus } from '@/components/status-flag';
import { cn } from '@/lib/utils';

export type Counts = Partial<Record<FlagStatus, number>>;

const COUNTED: FlagStatus[] = ['working', 'yellow', 'waiting', 'blocked'];

export function countByStatus(drivers: Array<{ status: FlagStatus }>) {
  const counts: Counts = {};
  for (const d of drivers) counts[d.status] = (counts[d.status] ?? 0) + 1;
  return counts;
}

/** How many agents have each status. */
export function StatusCounts({ counts, className }: { counts: Counts; className?: string }) {
  return (
    <div aria-label="Agents by status" className={cn('glass items-center gap-3.5 rounded-full px-3.5 py-2', className)}>
      {COUNTED.map((status) => (
        <span key={status} className="flex items-center gap-1.5 text-[13px]" style={{ color: FLAGS[status].color }}>
          <span aria-hidden="true" className="size-[7px] rounded-full bg-current shadow-[0_0_10px_currentColor]" />
          <span className="font-medium text-foreground tabular-nums">{counts[status] ?? 0}</span>
          <span className="sr-only">{FLAGS[status].label}</span>
        </span>
      ))}
    </div>
  );
}
