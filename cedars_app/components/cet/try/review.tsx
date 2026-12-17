'use client';

/**
 * Review step: what the zTRM lookup filled in and what was corrected. Counts
 * per source, the notes (with undo and use-zTRM toggles), and the grid where
 * every cell shows its source; a cell opens an editor.
 */

import { useMeasures } from '@/components/cet/api';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { GRID, SECTORS, SRC, SRC_ORDER, ZTRM, sourceCounts, zoneLabel, type Lookup, type ReadClaims, type ReviewRow, type Note, type Toggles, type Value } from '@/lib/cet';
import { useState } from 'react';

const SHOWN = GRID.map(([f]) => f);
const ZONES = ['1', '2', '3A', '3B', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'];
const KIND: Record<Note['kind'], [string, string]> = {
  a: ['bad', 'Needs attention'],
  w: ['warn', 'Check'],
  c: ['warn', 'Auto-corrected'],
  d: ['', 'Derived'],
  z: ['z', ZTRM],
};

const show = (v: Value, f: string) => {
  if (v === null || v === undefined || v === '') return '—';
  if (f === 'E3ClimateZone') return zoneLabel(String(v));
  if (typeof v === 'number') return Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(+v.toPrecision(4));
  return String(v);
};

export function ReviewStep({ rev, read, raw, lib, toggles, setToggles, dropAttention, addMeasure }: {
  rev: { rows: ReviewRow[]; notes: Note[] };
  read: ReadClaims;
  /** the rows reviewed (the file's rows less any left out) */
  raw: Record<string, string>[];
  lib: Lookup;
  toggles: Toggles;
  setToggles: (t: Toggles) => void;
  dropAttention: () => void;
  addMeasure: (id: string) => Promise<void>;
}) {
  const [cell, setCell] = useState<{ row: number; field: string } | null>(null);
  const counts = sourceCounts(rev.rows, SHOWN);
  const attention = rev.rows.filter((r) => r.attention).length;
  const toggleUndo = (k: string) => setToggles({ ...toggles, undo: { ...toggles.undo, [k]: !toggles.undo[k] } });
  const toggleLib = (k: string) => setToggles({ ...toggles, useLib: { ...toggles.useLib, [k]: !toggles.useLib[k] } });

  return (
    <div className="mt-3 grid gap-4">
      {read.renames.length > 0 && (
        <p className="cet-note">Column names recognized: {read.renames.map(([a, b]) => `“${a}” → ${b}`).join(', ')}.</p>
      )}
      {read.unknown.length > 0 && <p className="cet-note">Columns not used: {read.unknown.join(', ')}.</p>}
      <div className="kpis">
        {SRC_ORDER.filter((s) => s !== 'r' || counts.r > 0).map((s) => (
          <div key={s} className="kpi">
            <div className={`v ${s === 'a' && counts.a > 0 ? 'text-[var(--hot)]' : ''}`}>{counts[s].toLocaleString()}</div>
            <div className="l"><span className={`cet-swatch ${SRC[s].cls}`} />{SRC[s].label}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <h3 className="font-bold">What changed, and why</h3>
          <ul className="mt-2 grid gap-1.5">
            {rev.notes.map((n) => (
              <li key={n.key} className="grid min-w-0 grid-cols-[112px_minmax(0,1fr)_auto] items-start gap-2 text-sm">
                <span className={`cet-tag ${KIND[n.kind][0]} justify-self-start`}>{KIND[n.kind][1]}</span>
                <span className="min-w-0 break-words">
                  {n.text} <span className="cet-note whitespace-nowrap">· row{n.rows.length > 1 ? 's' : ''} {n.rows.slice(0, 8).join(', ')}{n.rows.length > 8 ? '…' : ''}</span>
                </span>
                <span className="flex gap-1">
                {n.action && (
                  <button type="button" className="bpbtn ib" onClick={() => toggleUndo(n.action!)}>{toggles.undo[n.action] ? 'Redo' : 'Undo'}</button>
                )}
                {n.kind === 'w' && (
                  <button type="button" className="bpbtn ib" onClick={() => toggleLib(n.key)}>{toggles.useLib[n.key] ? 'Keep mine' : `Use ${ZTRM}`}</button>
                )}
                </span>
              </li>
            ))}
            {!rev.notes.length && <li className="cet-note">Nothing to report: every value came from your file.</li>}
          </ul>
        </div>
        <aside className="cet-zone text-sm">
          <h3 className="font-bold">How to read the grid</h3>
          <p className="mt-1">
            Every cell shows where its value came from. Click any cell to see why and to override it. Blue cells came from {ZTRM}, amber were corrected, grey were derived, red need you.
          </p>
          {attention > 0 ? (
            <p className="mt-2">
              <b>{attention} row{attention > 1 ? 's' : ''} need{attention > 1 ? '' : 's'} attention.</b> Fix them in the grid, or{' '}
              <button type="button" className="font-semibold text-link underline" onClick={dropAttention}>leave {attention > 1 ? 'those rows' : 'that row'} out</button>.
            </p>
          ) : (
            <p className="mt-2"><b>Everything checks out.</b> You can run now.</p>
          )}
        </aside>
      </div>

      <div className="cet-grid" role="region" aria-label="Claims after lookup and corrections" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>#</th>
              {GRID.map(([f, h]) => <th key={f} title={f}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rev.rows.map((r) => (
              <tr key={r.i}>
                <td className="text-muted-foreground">{r.i + 1}</td>
                {GRID.map(([f]) => {
                  const c = r.src[f];
                  return (
                    <td
                      key={f}
                      tabIndex={0}
                      className={c ? SRC[c.s].cls : ''}
                      title={c ? `${SRC[c.s].label}: ${c.why}` : ''}
                      onClick={() => setCell({ row: r.i, field: f })}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCell({ row: r.i, field: f }); } }}
                    >
                      {show(r.v[f], f)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CellEditor cell={cell} rev={rev} raw={raw} lib={lib} toggles={toggles} setToggles={setToggles} onClose={() => setCell(null)} addMeasure={addMeasure} />
    </div>
  );
}

const EDIT_RAW = new Set(['MeasureID', 'Sector', 'E3ClimateZone', 'ClaimYearQuarter', 'PrgID', 'NumUnits', 'NormUnit', 'BldgType']);
const RAW_KEY: Record<string, string> = { ClaimYearQuarter: 'Date' };

function CellEditor({ cell, rev, raw, lib, toggles, setToggles, onClose, addMeasure }: {
  cell: { row: number; field: string } | null;
  rev: { rows: ReviewRow[] };
  raw: Record<string, string>[];
  lib: Lookup;
  toggles: Toggles;
  setToggles: (t: Toggles) => void;
  onClose: () => void;
  addMeasure: (id: string) => Promise<void>;
}) {
  const r = cell ? rev.rows.find((x) => x.i === cell.row) : undefined;
  const f = cell?.field ?? '';
  const rawKey = RAW_KEY[f] ?? f;
  const [val, setVal] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const ms = useMeasures(f === 'MeasureID' ? q : '', 25);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const key = cell ? `${cell.row}:${f}` : null;
  if (key && openFor !== key && r) {
    setOpenFor(key);
    setVal(r.v[f] === null || r.v[f] === undefined ? '' : String(r.v[f]));
    setQ('');
  }
  if (!cell || !r) return null;
  const c = r.src[f];
  const mid = String(r.v.MeasureID ?? '');
  const e = lib.entries[mid];
  const lv = e ? (e.byZone[String(r.v.E3ClimateZone)] ?? e) : null;
  const libVal = lv
    ? ({ UnitkWh1stBaseline: lv.kwh, UnitTherm1stBaseline: lv.therm, EUL_Yrs: lv.eul, NTGRkWh: lv.ntgKwh, UnitMeaCost1stBaseline: lv.cost, UnitEndUserRebate: lv.rebate, MeasDescription: lv.desc, E3MeaElecEndUseShape: lv.shape, NormUnit: lv.unit, BldgType: lv.bldg } as Record<string, unknown>)[f]
    : undefined;
  const fileSaid = raw[cell.row]?.[rawKey];
  const editable = !['ClaimID', 'IOU_AC_Territory', 'PA'].includes(f);
  const hasEdit = toggles.edit[cell.row]?.[EDIT_RAW.has(f) ? rawKey : f] !== undefined;
  const numeric = typeof r.v[f] === 'number' || ['NumUnits', 'UnitkWh1stBaseline', 'UnitTherm1stBaseline', 'EUL_Yrs', 'NTGRkWh', 'UnitMeaCost1stBaseline', 'UnitEndUserRebate'].includes(f);

  async function apply() {
    if (!cell) return;
    const k = EDIT_RAW.has(f) ? rawKey : f;
    const v: Value = numeric && f !== 'MeasureID' && val.trim() !== '' && Number.isFinite(Number(val)) ? Number(val) : val;
    if (f === 'MeasureID' && val && !lib.entries[val]) {
      setBusy(true);
      await addMeasure(val);
      setBusy(false);
    }
    setToggles({ ...toggles, edit: { ...toggles.edit, [cell.row]: { ...(toggles.edit[cell.row] ?? {}), [k]: v } } });
    onClose();
  }
  function remove() {
    if (!cell) return;
    const k = EDIT_RAW.has(f) ? rawKey : f;
    const { [k]: _gone, ...rest } = toggles.edit[cell.row] ?? {};
    void _gone;
    setToggles({ ...toggles, edit: { ...toggles.edit, [cell.row]: rest } });
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[min(560px,96vw)]">
        <DialogTitle>{f} · row {cell.row + 1}</DialogTitle>
        <DialogDescription>
          {c ? <><span className={`cet-tag ${c.s === 'a' ? 'bad' : c.s === 'c' ? 'warn' : c.s === 'z' ? 'z' : ''}`}>{SRC[c.s].label}</span> {c.why}</> : 'No value'}
        </DialogDescription>
        <div className="grid gap-1 text-sm">
          {libVal !== undefined && <p>{ZTRM} value: <b>{libVal === null ? '—' : String(libVal)}</b></p>}
          <p>Your file said: <b>{fileSaid === undefined || fileSaid === '' ? '(blank)' : fileSaid}</b></p>
        </div>
        {editable ? (
          <div className="grid gap-2">
            {f === 'Sector' ? (
              <label className="bpfld"><span>Value</span>
                <select value={val} onChange={(e) => setVal(e.target.value)}>{SECTORS.map((s) => <option key={s}>{s}</option>)}</select>
              </label>
            ) : f === 'E3ClimateZone' ? (
              <label className="bpfld"><span>Value</span>
                <select value={val} onChange={(e) => setVal(e.target.value)}>{ZONES.map((z) => <option key={z} value={z}>{zoneLabel(z)}</option>)}</select>
              </label>
            ) : f === 'MeasureID' ? (
              <>
                <label className="bpfld"><span>Search {ZTRM} measures</span>
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. heat pump water heater or SWWH025" />
                </label>
                <label className="bpfld"><span>Value</span>
                  <select value={val} onChange={(e) => setVal(e.target.value)}>
                    {val && !ms.data?.measures.some((m) => m.id === val) && <option value={val}>{val}</option>}
                    {(ms.data?.measures ?? []).map((m) => <option key={m.id} value={m.id}>{m.id} · {m.desc.slice(0, 70)}</option>)}
                  </select>
                </label>
              </>
            ) : (
              <label className="bpfld"><span>Value</span>
                <input value={val} inputMode={numeric ? 'decimal' : undefined} onChange={(e) => setVal(e.target.value)} />
              </label>
            )}
            <div className="mt-1 flex flex-wrap gap-2">
              <button type="button" className="bpbtn pri" disabled={busy} onClick={apply}>{busy ? 'Looking up…' : 'Use this value'}</button>
              {hasEdit && <button type="button" className="bpbtn" onClick={remove}>Remove my edit</button>}
              <button type="button" className="bpbtn" onClick={onClose}>Cancel</button>
            </div>
          </div>
        ) : (
          <p className="cet-note">Derived from the program; change the program in step 1.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
