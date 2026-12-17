'use client';

import { usePlan } from '@/components/bp/api';
import { Hero } from '@/components/bp/hero';
import { Overview } from '@/components/bp/overview';
import { Workspace } from '@/components/bp/workspace';
import { Failed, Loading } from '@/components/home/controls';
import type { Period } from '@/lib/bp-calc';
import { PA_IDS } from '@/lib/cedars-meta';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useRef } from 'react';

/** Business plans: All PAs overview, or one PA's 2028-2035 plan (PA, version and period live in the URL). */
export function BpView() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const paParam = params.get('pa') ?? 'All';
  const pa = PA_IDS.includes(paParam) ? paParam : 'All';
  const key = /^(main|b\d+)$/.test(params.get('v') ?? '') ? params.get('v')! : 'main';
  const per = params.get('per');
  const period: Period = per === 'p2' || per === 'all' ? per : 'p1';
  const dirty = useRef(false);
  const onDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  const { data, isPending, error } = usePlan(pa === 'All' ? null : pa);

  const set = (next: Record<string, string | null>, guard = false) => {
    if (guard && dirty.current && !window.confirm('Discard unsaved changes to this plan?')) return;
    const u = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) if (v === null) u.delete(k);
    else u.set(k, v);
    router.replace(`${path}?${u.toString()}`, { scroll: false });
  };

  const versions = data?.versions ?? null;
  const vKey = versions?.some((v) => v.key === key) ? key : 'main';
  const main = versions?.find((v) => v.key === 'main');

  return (
    <div>
      <Hero
        pa={pa}
        onPa={(p) => set({ pa: p === 'All' ? null : p, v: null }, true)}
        versions={versions}
        versionKey={vKey}
        onVersion={(k) => set({ v: k === 'main' ? null : k }, true)}
        status={pa === 'All' ? null : data ? (versions?.length ? data.status : 'Draft') : null}
        filedAt={main?.filedAt ?? null}
        period={period}
        onPeriod={(p) => set({ per: p === 'p1' ? null : p })}
      />
      {pa === 'All' ? (
        <Overview onOpen={(p) => set({ pa: p, v: null }, true)} />
      ) : isPending ? (
        <div className="bpws">
          <Loading rows={10} />
        </div>
      ) : error ? (
        <Failed error={error} />
      ) : (
        <Workspace
          key={pa}
          plan={data!}
          versionKey={vKey}
          onVersion={(k) => set({ v: k === 'main' ? null : k })}
          period={period}
          onDirty={onDirty}
        />
      )}
    </div>
  );
}
