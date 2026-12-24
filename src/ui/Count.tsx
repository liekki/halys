// A number with − and + buttons.
import type { ReactNode } from 'react';
import { Minus, Plus } from './board/Icons';

interface Props {
  n: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  /** The buttons' labels for screen readers. */
  less: string;
  more: string;
  /** What is counted, shown after the number. */
  children?: ReactNode;
}

export function Count({ n, min, max, onChange, less, more, children }: Props) {
  return (
    <span className="count">
      <button disabled={n <= min} onClick={() => onChange(n - 1)} aria-label={less}>
        <Minus />
      </button>
      <b className={n ? '' : 'zero'} aria-live="polite">
        {n}
      </b>
      {children}
      <button disabled={n >= max} onClick={() => onChange(n + 1)} aria-label={more}>
        <Plus />
      </button>
    </span>
  );
}
