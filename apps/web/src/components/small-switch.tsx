import { cn } from '@/lib/utils';

/** An on/off switch for a row or a panel header. */
export function SmallSwitch({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn('relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors', on ? 'bg-flag-green' : 'bg-white/15')}
    >
      <i className={cn('absolute top-0.5 size-3.5 rounded-full bg-white transition-[left]', on ? 'left-[14px]' : 'left-0.5')} />
    </button>
  );
}
