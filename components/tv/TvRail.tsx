'use client';

import * as React from 'react';

interface TvRailProps {
  readonly title: string;
  readonly meta?: string;
  readonly children: React.ReactNode;
}

export function TvRail({ title, meta, children }: TvRailProps) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const follow = (event: FocusEvent) => {
      const focused = event.target;
      if (!(focused instanceof HTMLElement)) return;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const box = focused.getBoundingClientRect();
        const visible = scroller.getBoundingClientRect();
        const inset = 64;
        if (box.right > visible.right - inset) {
          scroller.scrollBy({ left: box.right - visible.right + inset, behavior: 'auto' });
        } else if (box.left < visible.left + inset) {
          scroller.scrollBy({ left: box.left - visible.left - inset, behavior: 'auto' });
        }
      });
    };
    scroller.addEventListener('focusin', follow);
    return () => {
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener('focusin', follow);
    };
  }, []);

  return (
    <section className="pt-8">
      <div className="mb-2 flex items-center gap-3 px-0.5">
        <h2 className="font-display text-[1.25rem] font-semibold capitalize tracking-[-0.025em] text-white/95">{title}</h2>
        {meta ? <span className="text-[11px] font-medium tracking-wide text-white/35">{meta}</span> : null}
        <span className="ml-2 h-px flex-1 bg-white/[0.055]" aria-hidden />
      </div>
      <div
        ref={scrollerRef}
        className="-mx-5 flex snap-x gap-5 overflow-x-auto overflow-y-hidden scroll-px-5 px-5 py-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
    </section>
  );
}

export function TvRailItem({ children }: { children: React.ReactNode }) {
  return <div className="w-[19rem] shrink-0 snap-start xl:w-[20.5rem] 2xl:w-[22rem]">{children}</div>;
}

export function TvRailSkeleton({ cards = 5 }: { cards?: number }) {
  return (
    <section className="pt-8">
      <div className="mb-4 flex items-center gap-3">
        <span className="skeleton h-5 w-36 rounded-md bg-white/[0.055]" />
        <span className="skeleton h-3 w-16 rounded bg-white/[0.035]" />
      </div>
      <div className="-mx-3 flex gap-5 overflow-hidden px-3 py-2">
        {Array.from({ length: cards }, (_, index) => (
          <div key={index} className="w-[19rem] shrink-0 xl:w-[20.5rem] 2xl:w-[22rem]">
            <div className="skeleton aspect-video rounded-[20px] bg-white/[0.045]" />
            <div className="skeleton mt-4 h-4 w-3/4 rounded bg-white/[0.045]" />
            <div className="skeleton mt-2.5 h-3 w-1/3 rounded bg-white/[0.03]" />
          </div>
        ))}
      </div>
    </section>
  );
}

export function TvBoardError({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="pt-8" role="alert">
      <div className="flex min-h-44 flex-col items-center justify-center rounded-[22px] border border-[#e52d3c]/20 bg-[#e52d3c]/[0.045] px-8 py-10 text-center">
        <h2 className="font-display text-xl font-semibold tracking-tight text-white">The board could not be loaded</h2>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/45">The local server is still working. Try the board again without leaving this screen.</p>
        <button
          type="button"
          data-tv-focus=""
          data-tv-entry=""
          data-tv-row="board-retry"
          onClick={onRetry}
          className="mt-6 rounded-xl bg-white px-5 py-3 text-sm font-bold text-[#111216] focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.45)] data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.45)]"
        >
          Try again
        </button>
      </div>
    </section>
  );
}

export function TvRailEmpty({ title, hint }: { title: string; hint: string }) {
  return (
    <section className="pt-8">
      <div className="mb-4 flex items-center gap-3">
        <h2 className="font-display text-[1.25rem] font-semibold capitalize tracking-[-0.025em] text-white/95">{title}</h2>
        <span className="ml-2 h-px flex-1 bg-white/[0.055]" aria-hidden />
      </div>
      <div className="grid min-h-40 place-items-center rounded-[22px] border border-dashed border-white/[0.09] bg-white/[0.018] px-8 py-10 text-center">
        <p className="max-w-xl text-sm leading-relaxed text-white/40">{hint}</p>
      </div>
    </section>
  );
}
