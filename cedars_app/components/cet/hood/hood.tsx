'use client';

/**
 * Under the hood (prototype #hood): the data model as it really is, and the
 * pipeline from a filed claim to published results. Both read live data.
 */

import { qs } from '@/components/cet/api';
import { Etl } from '@/components/cet/hood/etl';
import { BOX_W, ENTITIES, KIND_COLOR, KIND_LABEL, LINKS, layout, type Entity, type Kind, type Link } from '@/components/cet/hood/model';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link_ from 'next/link';
import { useEffect, useMemo, useState } from 'react';

type Stats = {
  tables: Record<string, { type: string; rows: number | null; bytes: number | null; altered: string; comment: string | null }>;
  versions: Record<string, { id: string; label: string; note: string }[]>;
};
const compact = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(v);
const bytes = (v: number | null) => (v === null ? '' : v >= 1e9 ? `${(v / 1e9).toFixed(1)} GB` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} MB` : `${Math.round(v / 1e3)} KB`);
const tableName = (t: string) => t.split(' ')[0];

export function Hood() {
  const [tab, setTab] = useState<'erd' | 'etl'>('erd');
  return (
    <div className="grid gap-4">
      <p className="cet-note">
        The CET’s analysis pipeline following OpenBCA’s structure (Base, Mappings, Precompute, Finalization), on the real tables in CPUC_ED_DB.ENERGY_EFFICIENCY and the ReCET engine that prices them.
      </p>
      <div className="cet-seg" role="group" aria-label="Under the hood view">
        <button type="button" aria-pressed={tab === 'erd'} onClick={() => setTab('erd')}>Data model</button>
        <button type="button" aria-pressed={tab === 'etl'} onClick={() => setTab('etl')}>ETL pipeline</button>
      </div>
      {tab === 'erd' ? <Erd onFollow={() => setTab('etl')} /> : <Etl />}
    </div>
  );
}

// ---------------------------------------------------------------- ERD
type Sel = { type: 'ent' | 'link'; id: string } | null;

function linkPath(a: { x: number; y: number; h: number }, b: { x: number; y: number; h: number }) {
  const ay = a.y + Math.min(a.h / 2, 44);
  const by = b.y + Math.min(b.h / 2, 44);
  if (a.x === b.x) {
    const x = a.x;
    const bulge = 16 + Math.min(40, Math.abs(by - ay) / 8);
    return `M${x},${ay} C${x - bulge},${ay} ${x - bulge},${by} ${x},${by}`;
  }
  const right = b.x > a.x;
  const x1 = right ? a.x + BOX_W : a.x;
  const x2 = right ? b.x : b.x + BOX_W;
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  return `M${x1},${ay} C${x1 + (right ? dx : -dx)},${ay} ${x2 + (right ? -dx : dx)},${by} ${x2},${by}`;
}

function Erd({ onFollow }: { onFollow: () => void }) {
  const stats = useQuery({ queryKey: ['cet', 'model'], queryFn: () => getJson<Stats>('/api/cet/model'), staleTime: 120_000 });
  const [sel, setSel] = useState<Sel>({ type: 'ent', id: 'measure' });
  const [off, setOff] = useState<Kind[]>([]);
  const [full, setFull] = useState(false);
  const L = useMemo(() => layout(), []);
  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [full]);
  const near = useMemo(() => {
    if (sel?.type !== 'ent') return null;
    const s = new Set([sel.id]);
    for (const l of LINKS) if (l.from === sel.id || l.to === sel.id) s.add(l.from).add(l.to);
    return s;
  }, [sel]);
  const rowsOf = (e: Entity) => {
    const t = stats.data?.tables[tableName(e.tables[0])];
    return t?.rows ?? null;
  };

  const diagram = (
    <div className={full ? 'cet-full' : ''}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
          <button key={k} type="button" className="cet-chip" aria-pressed={!off.includes(k)} style={!off.includes(k) ? { background: KIND_COLOR[k], borderColor: KIND_COLOR[k] } : undefined}
            onClick={() => setOff(off.includes(k) ? off.filter((x) => x !== k) : [...off, k])}>{KIND_LABEL[k]}</button>
        ))}
        <button type="button" className="bpbtn ib ml-auto" onClick={() => setFull(!full)}>{full ? 'Exit full screen' : 'Full screen'}</button>
      </div>
      <div className="cet-erd" style={full ? { maxHeight: 'calc(100vh - 120px)' } : { maxHeight: 820 }}>
        <svg viewBox={`0 0 ${L.width} ${L.height}`} width="100%" style={{ aspectRatio: `${L.width} / ${L.height}` }} role="img" aria-label="CET data model: tables and how they join">
          <defs>
            <marker id="erd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="var(--muted-foreground)" />
            </marker>
          </defs>
          {LINKS.map((l) => {
            const a = L.pos[l.from];
            const b = L.pos[l.to];
            const d = linkPath(a, b);
            const on = sel?.type === 'link' && sel.id === l.id;
            const rel = sel?.type === 'ent' && (l.from === sel.id || l.to === sel.id);
            const hidden = off.includes(ENTITIES.find((e) => e.id === l.from)!.kind) || off.includes(ENTITIES.find((e) => e.id === l.to)!.kind);
            if (hidden) return null;
            return (
              <g key={l.id}>
                <path d={d} className={`lk ${on ? 'on' : rel ? 'rel' : ''}`} markerEnd="url(#erd-arrow)" />
                <path d={d} className="hit" onClick={() => setSel({ type: 'link', id: l.id })}><title>{`${nameOf(l.from)} → ${nameOf(l.to)} (${l.label})`}</title></path>
              </g>
            );
          })}
          {ENTITIES.map((e) => {
            const p = L.pos[e.id];
            const hidden = off.includes(e.kind);
            const on = sel?.type === 'ent' && sel.id === e.id;
            const dim = hidden || (near ? !near.has(e.id) : false);
            const r = rowsOf(e);
            return (
              <g key={e.id} className={`ent ${on ? 'on' : ''} ${dim ? 'dim' : ''}`} tabIndex={0} role="button" aria-label={`${e.name}: ${KIND_LABEL[e.kind]}`}
                onClick={() => setSel({ type: 'ent', id: e.id })}
                onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setSel({ type: 'ent', id: e.id }); } }}>
                <rect className="box" x={p.x} y={p.y} width={BOX_W} height={p.h} rx="8" fill="var(--card)" stroke="var(--border)" />
                <path d={`M${p.x},${p.y + 8} a8,8 0 0 1 8,-8 h${BOX_W - 16} a8,8 0 0 1 8,8 v${L.HEAD - 8} h-${BOX_W} z`} fill={KIND_COLOR[e.kind]} />
                <text x={p.x + 10} y={p.y + 19} fill="#fff" fontSize="13" fontWeight="700">{e.name.length > (r !== null ? 23 : 28) ? `${e.name.slice(0, r !== null ? 22 : 27)}…` : e.name}<title>{e.name}</title></text>
                {r !== null && <text x={p.x + BOX_W - 8} y={p.y + 19} fill="#fff" fontSize="11" textAnchor="end" opacity=".9">{compact(r)}</text>}
                {e.fields.map(([f, k], i) => (
                  <g key={f}>
                    <text x={p.x + 10} y={p.y + L.HEAD + 14 + i * L.ROW} fontSize="12" fill="var(--foreground)">{f.length > 30 ? `${f.slice(0, 29)}…` : f}</text>
                    {k && <text x={p.x + BOX_W - 8} y={p.y + L.HEAD + 14 + i * L.ROW} fontSize="10.5" fontWeight="700" textAnchor="end" fill={k.startsWith('PK') ? 'var(--hot)' : 'var(--link)'}>{k}</text>}
                  </g>
                ))}
              </g>
            );
          })}
        </svg>
      </div>
      <p className="cet-note mt-2">Click a table or a connecting line for its rows, versions, join and live integrity check. Counts in the headers are live row counts. Esc leaves full screen.</p>
    </div>
  );

  return (
    <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_minmax(380px,520px)]">
      <div className="min-w-0">{diagram}</div>
      <div className="min-w-0">
        {stats.isError && <p className="text-sm text-destructive">{(stats.error as Error).message}</p>}
        {sel?.type === 'ent' && <EntityPanel e={ENTITIES.find((x) => x.id === sel.id)!} stats={stats.data} onFollow={onFollow} />}
        {sel?.type === 'link' && <LinkPanel l={LINKS.find((x) => x.id === sel.id)!} open={(id) => setSel({ type: 'ent', id })} />}
      </div>
    </div>
  );
}
const nameOf = (id: string) => ENTITIES.find((e) => e.id === id)?.name ?? id;

function EntityPanel({ e, stats, onFollow }: { e: Entity; stats?: Stats; onFollow: () => void }) {
  const versions = stats?.versions[e.id] ?? [];
  const [ver, setVer] = useState<string>('');
  const [q, setQ] = useState('');
  const [big, setBig] = useState(false);
  const [cmp, setCmp] = useState(false);
  useEffect(() => {
    setVer('');
    setQ('');
  }, [e.id]);
  const version = ver || (['accElec', 'combo'].includes(e.id) ? '2026' : '');
  const rows = useQuery({
    queryKey: ['cet', 'model-rows', e.id, version, q, big],
    queryFn: () => getJson<{ cols: string[]; rows: Record<string, unknown>[]; matching: number }>(`/api/cet/model/rows?${qs({ entity: e.id, version, q, limit: big ? 400 : 25 })}`),
    placeholderData: keepPreviousData,
  });
  const idx = versions.findIndex((v) => v.id === version);
  const step = (d: number) => {
    const v = versions[Math.max(0, Math.min(versions.length - 1, idx + d))];
    if (v) setVer(v.id);
  };
  const vnote = versions.find((v) => v.id === version)?.note;

  const body = (
    <section className="cet-zone grid gap-3" aria-label={e.name}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-bold">{e.name}</h2>
        <span className="cet-tag" style={{ background: KIND_COLOR[e.kind], color: '#fff' }}>{KIND_LABEL[e.kind]}</span>
        {e.openbca && <span className="cet-tag run">OpenBCA: {e.openbca}</span>}
        <button type="button" className="bpbtn ib ml-auto" onClick={() => setBig(!big)}>{big ? 'Exit full screen' : 'Full screen'}</button>
      </div>
      <p className="cet-plain">{e.plain}</p>
      <details>
        <summary className="cursor-pointer text-sm font-semibold text-link">Technical description</summary>
        <p className="mt-1 text-sm">{e.tech}</p>
      </details>
      <div className="grid gap-1 text-sm">
        {e.tables.map((t) => {
          const s = stats?.tables[tableName(t)];
          return (
            <div key={t} className="min-w-0">
              <code className="break-all text-[12.5px]">{t.includes('.ts') || t.includes('(') ? t : `CPUC_ED_DB.ENERGY_EFFICIENCY.${t}`}</code>
              {s && <span className="cet-note"> · {s.type === 'VIEW' ? 'view' : `${(s.rows ?? 0).toLocaleString()} rows, ${bytes(s.bytes)}`} · altered {s.altered.slice(0, 10)}</span>}
              {s?.comment && <div className="cet-note">{s.comment}</div>}
            </div>
          );
        })}
      </div>
      {versions.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="bpfld min-w-0 flex-1"><span>Dataset version</span>
            <select value={version} onChange={(ev) => setVer(ev.target.value)}>
              {!['accElec', 'combo'].includes(e.id) && <option value="">All</option>}
              {versions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </label>
          <button type="button" className="bpbtn ib" aria-label="Previous version" onClick={() => step(-1)} disabled={idx <= 0}>◀</button>
          <button type="button" className="bpbtn ib" aria-label="Next version" onClick={() => step(1)} disabled={idx >= versions.length - 1}>▶</button>
          {e.compare && versions.length > 1 && <button type="button" className="bpbtn" onClick={() => setCmp(true)}>Compare versions</button>}
        </div>
      )}
      {vnote && <p className="cet-note -mt-2">{vnote}</p>}
      <label className="bpfld"><span>Search rows</span>
        <input value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="e.g. CZ12, SWHC039 or PGE" />
      </label>
      <div className="cet-ds" style={big ? { maxHeight: 'calc(100vh - 380px)' } : undefined}>
        {rows.isLoading ? <p className="p-3 cet-note">Loading rows…</p> : rows.isError ? <p className="p-3 text-sm text-destructive">{(rows.error as Error).message}</p> : !rows.data?.rows.length ? <p className="p-3 cet-note">No rows match.</p> : (
          <table>
            <thead><tr>{rows.data.cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.data.rows.map((r, i) => (
                <tr key={i}>{rows.data!.cols.map((c) => <td key={c} className={isNum(r[c]) ? 'num' : ''} title={String(r[c] ?? '')}>{fmtCell(r[c])}</td>)}</tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {rows.data && <p className="cet-note -mt-2">{rows.data.matching.toLocaleString()} matching rows{rows.data.matching > rows.data.rows.length ? `, first ${rows.data.rows.length} shown` : ''}{['accElec', 'hourly'].includes(e.id) ? ' (one summer weekday, Aug 19, hours 5497–5520)' : ''}.</p>}
      <div className="flex flex-wrap gap-2">
        {e.explorer && <Link_ href="/data" className="bpbtn inline-flex items-center">Open in Data Explorer</Link_>}
        {['measure', 'trace', 'job', 'result'].includes(e.id) && <button type="button" className="bpbtn" onClick={onFollow}>Follow one claim through the pipeline</button>}
      </div>
      {cmp && <Compare e={e} versions={versions} onClose={() => setCmp(false)} />}
    </section>
  );
  return big ? <div className="cet-full">{body}</div> : body;
}

const isNum = (v: unknown) => v !== null && v !== '' && !Number.isNaN(Number(v)) && typeof v !== 'boolean' && !/^\d{4}-\d{2}-\d{2}/.test(String(v)) && !/^0\d/.test(String(v));
function fmtCell(v: unknown) {
  if (v === null || v === undefined) return '—';
  const s = String(v);
  if (isNum(s)) {
    const x = Number(s);
    if (Number.isInteger(x) && Math.abs(x) < 1e7 && !s.includes('.')) return s;
    return Math.abs(x) >= 1000 ? x.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(+x.toPrecision(5));
  }
  return s.length > 60 ? `${s.slice(0, 58)}…` : s;
}

function LinkPanel({ l, open }: { l: Link; open: (id: string) => void }) {
  const c = useQuery({
    queryKey: ['cet', 'model-check', l.id],
    queryFn: () => getJson<{ results: { ok: boolean; text: string }[] }>(`/api/cet/model/check?link=${l.id}`),
    staleTime: 120_000,
  });
  return (
    <section className="cet-zone grid gap-3" aria-label={`${nameOf(l.from)} to ${nameOf(l.to)}`}>
      <h2 className="text-xl font-bold">{nameOf(l.from)} → {nameOf(l.to)}</h2>
      <p><span className="cet-tag run">{l.card}</span></p>
      <p className="cet-plain">{l.desc}</p>
      <div>
        <b className="text-sm">Join</b>
        <pre className="cet-code mt-1 whitespace-pre-wrap">{l.join}</pre>
      </div>
      <div>
        <b className="text-sm">Integrity check (live)</b>
        {c.isLoading ? <p className="cet-note">Checking…</p> : c.isError ? <p className="text-sm text-destructive">{(c.error as Error).message}</p> : (
          <ul className="mt-1 grid gap-1">
            {c.data?.results.map((r, i) => (
              <li key={i} className="text-sm"><span className={`cet-tag ${r.ok ? 'ok' : 'warn'}`}>{r.ok ? 'ok' : 'note'}</span> {r.text}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="bpbtn" onClick={() => open(l.from)}>Open {nameOf(l.from)}</button>
        <button type="button" className="bpbtn" onClick={() => open(l.to)}>Open {nameOf(l.to)}</button>
      </div>
    </section>
  );
}

function Compare({ e, versions, onClose }: { e: Entity; versions: { id: string; label: string }[]; onClose: () => void }) {
  const [a, setA] = useState(versions[1]?.id ?? versions[0]?.id ?? '');
  const [b, setB] = useState(versions[0]?.id ?? '');
  const [diffOnly, setDiffOnly] = useState(true);
  const c = useQuery({
    queryKey: ['cet', 'compare', e.id, a, b],
    queryFn: () => getJson<{ key: string; cols: string[]; rows: { key: string; a: (number | null)[]; b: (number | null)[] }[] }>(`/api/cet/model/compare?${qs({ entity: e.id, a, b })}`),
    enabled: !!a && !!b,
  });
  const rows = c.data?.rows ?? [];
  const same = (x: number | null, y: number | null) => x === y || (x !== null && y !== null && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x)));
  const added = rows.filter((r) => r.a.every((v) => v === null) && r.b.some((v) => v !== null)).length;
  const removed = rows.filter((r) => r.b.every((v) => v === null) && r.a.some((v) => v !== null)).length;
  const changed = rows.filter((r) => r.a.some((v, i) => !same(v, r.b[i]))).length - added - removed;
  const shown = diffOnly ? rows.filter((r) => r.a.some((v, i) => !same(v, r.b[i]))) : rows;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-[min(1000px,96vw)] overflow-y-auto">
        <DialogTitle>Compare versions: {e.name}</DialogTitle>
        <DialogDescription>Real dataset versions, side by side.</DialogDescription>
        <div className="cet-ctl">
          <label className="bpfld w-56"><span>From</span><select value={a} onChange={(ev) => setA(ev.target.value)}>{versions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <label className="bpfld w-56"><span>To</span><select value={b} onChange={(ev) => setB(ev.target.value)}>{versions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <div className="cet-seg" role="group" aria-label="Show">
            <button type="button" aria-pressed={diffOnly} onClick={() => setDiffOnly(true)}>Differences only</button>
            <button type="button" aria-pressed={!diffOnly} onClick={() => setDiffOnly(false)}>Side by side</button>
          </div>
        </div>
        {c.isLoading ? <p className="cet-note">Comparing…</p> : c.isError ? <p className="text-sm text-destructive">{(c.error as Error).message}</p> : c.data && (
          <>
            <div className="kpis">
              <div className="kpi"><div className="v">{rows.length.toLocaleString()}</div><div className="l">Keys compared</div></div>
              <div className="kpi"><div className="v">{added}</div><div className="l">Added</div></div>
              <div className="kpi"><div className="v">{removed}</div><div className="l">Removed</div></div>
              <div className="kpi"><div className="v">{changed}</div><div className="l">Changed</div></div>
            </div>
            {!shown.length ? <p className="cet-note">These two versions are identical.</p> : (
              <div className="cet-ds" style={{ maxHeight: '55vh' }}>
                <table>
                  <thead><tr><th>{c.data.key}</th>{c.data.cols.map((col) => <th key={col}>{col}</th>)}</tr></thead>
                  <tbody>
                    {shown.slice(0, 200).map((r) => {
                      const isAdd = r.a.every((v) => v === null);
                      const isDel = r.b.every((v) => v === null);
                      return (
                        <tr key={r.key} className={isAdd ? 'diff-add' : isDel ? 'diff-del' : ''}>
                          <td>{r.key}</td>
                          {r.a.map((v, i) => (
                            <td key={i} className={`num ${!isAdd && !isDel && !same(v, r.b[i]) ? 'diff-chg' : ''}`}>
                              {same(v, r.b[i]) ? fmtCell(v) : <>{fmtCell(v)} → <b>{fmtCell(r.b[i])}</b></>}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
