'use client';

import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usd } from '@/lib/cedars-meta';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useMeta } from '@/lib/use-meta';

/** Claim batches, loaded and held, from CEDARS_PROTO_BATCH. */
export function BatchList() {
  const { data, isPending, error } = useMeta();
  if (isPending) return <Skeleton className="h-40 w-full" />;
  if (error) return <p className="text-sm text-destructive">Could not load batches: {error.message}</p>;
  if (!data.batches.length) return <p className="text-sm text-muted-foreground">No batches yet. Run sql/02_claims_landing.sql.</p>;
  return (
    <div className="rounded-xl border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Batch</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden md:table-cell">Quarters</TableHead>
            <TableHead numeric>Claims</TableHead>
            <TableHead numeric className="hidden sm:table-cell">PAs</TableHead>
            <TableHead numeric>TSB</TableHead>
            <TableHead className="hidden lg:table-cell">Source file</TableHead>
            <TableHead className="hidden md:table-cell">Since</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.batches.map((b) => (
            <TableRow key={b.id}>
              <TableCell className="font-semibold">{b.label}</TableCell>
              <TableCell>
                <Badge variant={b.status === 'LOADED' ? 'success' : 'warning'}>{b.status === 'LOADED' ? 'Loaded' : 'Waiting'}</Badge>
              </TableCell>
              <TableCell className="hidden md:table-cell">{b.quarters.join(', ')}</TableCell>
              <TableCell numeric>{formatNumber(b.rows, 0)}</TableCell>
              <TableCell numeric className="hidden sm:table-cell">{b.pas}</TableCell>
              <TableCell numeric>{usd(b.tsb)}</TableCell>
              <TableCell className="hidden max-w-[260px] truncate font-mono text-xs lg:table-cell">{b.sourceFile}</TableCell>
              <TableCell className="hidden text-muted-foreground md:table-cell">
                {formatDateTime(b.status === 'LOADED' ? b.loadedAt : b.heldAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
