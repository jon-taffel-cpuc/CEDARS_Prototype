'use client';

/**
 * A compact home tile that pops out: a thumbnail (click or ⤢ to open), a
 * dialog with the full view, and a link to the page it comes from, both on
 * the tile and in the dialog.
 */

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ArrowRight, ArrowUpRight, Maximize2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

const iconBtn =
  'inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border bg-background text-heading hover:border-heading hover:bg-zone';

export function Popout({
  title,
  icon,
  href,
  hrefLabel,
  full,
  children,
  wide = true,
  className = '',
}: {
  title: string;
  icon?: React.ReactNode;
  /** The full page this tile summarizes. */
  href: string;
  hrefLabel: string;
  /** What the dialog shows. */
  full: React.ReactNode;
  /** The thumbnail. */
  children: React.ReactNode;
  wide?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`group flex min-w-0 flex-col rounded-xl border bg-card p-3 ${className}`}>
      <div className="mb-1.5 flex items-center gap-1.5">
        {icon && <span className="text-heading">{icon}</span>}
        <h3 className="min-w-0 flex-1 truncate text-[14px] font-bold text-heading" title={title}>
          {title}
        </h3>
        <button type="button" className={iconBtn} onClick={() => setOpen(true)} aria-label={`Expand ${title}`} title="Expand">
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <Link href={href} className={iconBtn} aria-label={hrefLabel} title={hrefLabel}>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
      {/* The thumbnail opens the dialog on click; the ⤢ button is the keyboard route. */}
      <div className="min-h-0 flex-1 cursor-zoom-in" onClick={() => setOpen(true)}>
        {children}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className={`max-h-[90vh] overflow-y-auto pt-10 ${wide ? 'max-w-[min(1100px,calc(100vw-2rem))]' : 'max-w-[min(720px,calc(100vw-2rem))]'} [&>section]:mt-0 [&>section]:border-0 [&>section]:p-0`}
          aria-describedby={undefined}
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          {full}
          <div className="flex justify-end border-t pt-3">
            <Link
              href={href}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-navy px-4 text-sm font-semibold text-white no-underline hover:opacity-90 dark:bg-primary"
            >
              {hrefLabel}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
