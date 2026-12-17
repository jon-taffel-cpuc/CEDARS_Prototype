'use client';

import { AiProvider, useAi } from '@/components/ai/drawer';
import { Sparkle } from '@/components/ai/sparkle';
import { ThemeToggle } from '@/components/theme-toggle';
import { NAV, NAV_AI, type NavItem } from '@/components/shell/nav-items';
import { VintageChip } from '@/components/shell/vintage-chip';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * The CEDARS Rebuilt frame from the prototype: teal topbar, navy header with
 * the wordmark and the Ask box (it opens the AI chat drawer), the gold "legacy"
 * strip, and a side panel that collapses to icons on desktop and slides in on mobile.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <AiProvider>
      <Frame>{children}</Frame>
    </AiProvider>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const ai = useAi();
  const [mini, setMini] = useState(false);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');

  useEffect(() => {
    setMini(localStorage.getItem('cedars.nav') === 'mini');
  }, []);
  useEffect(() => setOpen(false), [path]);

  const toggleMini = () => {
    setMini((m) => {
      localStorage.setItem('cedars.nav', m ? 'full' : 'mini');
      return !m;
    });
  };
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  const link = (item: NavItem) => (
    <Link
      key={item.href}
      href={item.href}
      title={item.label}
      aria-current={active(item.href) ? 'page' : undefined}
      className={`flex min-h-11 items-center gap-3 overflow-hidden whitespace-nowrap rounded-lg border-l-4 px-3 py-2.5 text-[15.5px] font-semibold text-heading no-underline transition-colors hover:bg-zone ${
        active(item.href) ? 'border-gold bg-zone' : 'border-transparent'
      }`}
    >
      {item.icon}
      <span className={mini ? 'lg:hidden' : ''}>{item.label}</span>
    </Link>
  );

  return (
    <div className="flex min-h-screen flex-col">
      <div className="bg-teal px-4 py-1.5 text-sm text-white sm:px-6 lg:px-8">
        <div className="flex flex-wrap justify-between gap-x-5 gap-y-1">
          <span>Proof of concept on real CEDARS filings. Not an official CPUC system.</span>
          <VintageChip />
        </div>
      </div>

      <header className="bg-navy px-4 py-3.5 text-white sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <button
              type="button"
              className="grid h-10 w-10 flex-none place-items-center rounded-lg border border-white/40 hover:bg-white/10 lg:hidden"
              aria-label="Open navigation"
              aria-controls="side"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="M9 4v16" />
              </svg>
            </button>
            <Link href="/" className="min-w-0 text-white no-underline">
              <b className="block text-[28px] font-bold leading-none tracking-[0.14em]">CEDARS</b>
              <small className="block text-[15px] font-semibold leading-tight text-gold">
                California Energy Data and Reporting System{' '}
                <em className="ml-1 inline-block rounded-full border border-white/45 px-2 align-[2px] text-[12.5px] not-italic leading-snug text-white">
                  Rebuilt
                </em>
              </small>
            </Link>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:max-w-[560px]">
            <form
              role="search"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-white py-0.5 pl-4 pr-1 text-[#1b1f24] focus-within:outline focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-[var(--gold)]"
              onSubmit={(e) => {
                e.preventDefault();
                ai.askNew(q);
                setQ('');
              }}
            >
              <input
                aria-label="Ask CEDARS AI"
                placeholder="Ask about programs, claims or evaluations"
                className="min-h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-[#545c66]"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <button
                type="submit"
                aria-label="Ask CEDARS AI"
                title="Ask CEDARS AI"
                className="grid h-9 w-9 flex-none place-items-center rounded-full bg-navy text-gold transition-transform hover:scale-105"
              >
                <Sparkle size={20} />
              </button>
            </form>
            <div className="rounded-md text-white [&_button:hover]:bg-white/10 [&_button]:text-white">
              <ThemeToggle />
            </div>
          </div>
        </div>
      </header>

      <div className="legacy-strip" aria-hidden="true" />

      <div className="relative flex flex-1 items-stretch">
        {open && (
          <div className="fixed inset-0 z-30 bg-black/35 lg:hidden" onClick={() => setOpen(false)} aria-hidden="true" />
        )}
        <nav
          id="side"
          aria-label="Main"
          className={`group fixed inset-y-0 left-0 z-40 w-[264px] flex-none -translate-x-[105%] bg-background shadow-2xl transition-transform duration-200 lg:relative lg:z-auto lg:translate-x-0 lg:border-r lg:bg-zone2 lg:shadow-none lg:transition-[width] ${
            open ? 'translate-x-0' : ''
          } ${mini ? 'lg:w-[72px]' : 'lg:w-[264px]'}`}
        >
          <button
            type="button"
            onClick={toggleMini}
            aria-label={mini ? 'Expand side panel' : 'Collapse side panel'}
            className="absolute -right-3.5 top-6 z-10 hidden h-7 w-7 place-items-center rounded-full border bg-background text-heading opacity-0 shadow transition-opacity focus-visible:opacity-100 group-hover:opacity-100 lg:grid"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d={mini ? 'M9.5 6.5L15 12l-5.5 5.5' : 'M14.5 6.5L9 12l5.5 5.5'} />
            </svg>
          </button>
          <div className="grid gap-0.5 px-2.5 py-4 lg:sticky lg:top-0">
            {NAV.map(link)}
            <hr className="my-2 border-border" />
            {link(NAV_AI)}
          </div>
        </nav>

        <main className="mx-auto w-full min-w-0 max-w-[1680px] px-4 pb-16 pt-6 sm:px-6 lg:px-8 xl:px-10">{children}</main>
      </div>
    </div>
  );
}
