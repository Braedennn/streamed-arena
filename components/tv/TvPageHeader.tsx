'use client';

import * as React from 'react';
import { Clock3 } from 'lucide-react';
import { VersionSettings } from '@/components/updater/VersionSettings';

/** The quiet, glanceable date and time shown across the TV app. */
export function TvClock() {
  const [now, setNow] = React.useState<Date | null>(null);

  React.useEffect(() => {
    const update = () => setNow(new Date());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="flex shrink-0 items-center gap-3 text-right text-white/55">
      <Clock3 className="h-4 w-4 text-white/35" aria-hidden />
      <div>
        <p className="text-sm font-medium tabular-nums text-white/85">
          {now ? now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '--:--'}
        </p>
        <p className="mt-0.5 text-[11px] tracking-wide text-white/40">
          {now
            ? now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
            : 'Today'}
        </p>
      </div>
    </div>
  );
}

interface TvPageHeaderProps {
  readonly title: string;
  readonly description?: string;
  readonly eyebrow?: string;
  readonly actions?: React.ReactNode;
  /** Hide the clock when the action area already fills the header. */
  readonly clock?: boolean;
}

/** One header rhythm for every destination in the TV app. */
export function TvPageHeader({
  title,
  description,
  eyebrow,
  actions,
  clock = true,
}: TvPageHeaderProps) {
  return (
    <header className="mb-7 flex min-h-[4.5rem] items-end justify-between gap-8">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#f06a75]">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="font-display text-[2rem] font-semibold leading-none tracking-[-0.035em] text-white xl:text-[2.25rem]">
          {title}
        </h1>
        {description ? (
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/55">{description}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-5">
        {actions}
        <VersionSettings />
        {clock ? <TvClock /> : null}
      </div>
    </header>
  );
}
