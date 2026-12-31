import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** One dashboard section. Every card shares the same padding, title size and spacing. */
export function Card({ title, subtitle, actions, children, className = '' }: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card flex min-w-0 flex-col ${className}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-niat-text">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-niat-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="mt-4 flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl bg-niat-warm-white px-4 py-8 text-center text-sm text-niat-muted">{children}</p>;
}

/** A small text link to another admin page. */
export function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="text-sm font-semibold text-niat-maroon hover:underline">
      {children} <span aria-hidden="true">→</span>
    </Link>
  );
}

/** Mutually exclusive options (tabs inside a card, list filters). */
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-stone-100 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
            value === o.value ? 'bg-white text-niat-text shadow-xs' : 'text-niat-muted hover:text-niat-text'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: ReactNode; swatch: string }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-niat-muted">
      {items.map((item, i) => (
        <li key={i} className="inline-flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${item.swatch}`} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** The two-series bar used by the funnels: the light bar is everyone registered, the dark part who arrived. */
export const REGISTERED_SWATCH = 'bg-niat-maroon/20';
export const ARRIVED_SWATCH = 'bg-niat-maroon';

export function RegisteredArrivedBar({ registered, arrived, max }: { registered: number; arrived: number; max: number }) {
  return (
    <div className="h-2.5 w-full" aria-hidden="true">
      <div className={`relative h-full rounded-r ${REGISTERED_SWATCH} transition-[width] duration-500`}
        style={{ width: `${max > 0 ? (registered / max) * 100 : 0}%` }}>
        <div className={`absolute inset-y-0 left-0 rounded-r ${ARRIVED_SWATCH} transition-[width] duration-500`}
          style={{ width: `${registered > 0 ? (arrived / registered) * 100 : 0}%` }} />
      </div>
    </div>
  );
}

/**
 * The admin's one number card: label, big number, one line of context. Used on every page so the numbers
 * read the same everywhere. `tone` colours the number when it needs attention or is good news.
 */
export function StatTile({ label, value, hint, tone, wrap, className = '' }: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'good' | 'warn' | 'alert';
  /** Let long labels and hints take a second line instead of cutting them. */
  wrap?: boolean;
  className?: string;
}) {
  const number = tone === 'good' ? 'text-emerald-700' : tone === 'warn' ? 'text-amber-800' : tone === 'alert' ? 'text-niat-maroon' : 'text-niat-text';
  const box = tone === 'warn' ? 'border-amber-300 bg-amber-50/50' : tone === 'alert' ? 'border-niat-maroon/30 bg-niat-pink/40' : 'border-niat-line bg-white';
  return (
    <div className={`min-w-0 rounded-2xl border px-4 py-3 shadow-[var(--shadow-card)] ${box} ${className}`}>
      <dt className={`${wrap ? 'leading-snug' : 'truncate'} text-[13px] font-semibold text-niat-muted`}>{label}</dt>
      <dd className={`mt-0.5 text-[26px] font-bold leading-tight tracking-tight tabular-nums ${number}`}>{value}</dd>
      {hint && <dd className={`mt-0.5 text-[12.5px] text-niat-muted ${wrap ? 'leading-snug' : 'truncate'}`} title={typeof hint === 'string' ? hint : undefined}>{hint}</dd>}
    </div>
  );
}
