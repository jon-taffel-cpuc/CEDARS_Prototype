'use client';

import { download } from '@/components/bp/api';
import { CSV_COLUMNS, importCSV, toCSV, type ImportResult, type PlanDoc } from '@/lib/bp-calc';
import { paShort } from '@/lib/cedars-meta';
import { useState } from 'react';

/**
 * "Upload a batch": one CSV row per measure. Only Measure ID and Quantity per
 * year are required; every other value stays blank until it is entered.
 */
export function BatchUpload({
  doc,
  defaultKey,
  onImport,
}: {
  doc: PlanDoc;
  defaultKey?: string;
  onImport: (r: ImportResult) => void;
}) {
  const [msg, setMsg] = useState('');
  const [over, setOver] = useState(false);
  const run = (text: string) => {
    const r = importCSV(doc, text, defaultKey);
    setMsg(r.message);
    if (r.added) onImport(r);
  };
  const read = (f?: File | null) => f?.text().then(run);
  const first = doc.programs[0]?.name ?? 'My program';
  const template = () =>
    download(
      'business_plan_measures_template.csv',
      toCSV(CSV_COLUMNS, [{ Program: first, 'Measure ID': 'SWHC045', 'Climate zone': 'CZ03', 'Building type': 'SFm', Unit: 'each', 'Quantity per year': 500 }]),
    );
  // Sample rows to show the flow; every value here is illustrative, not from eTRM.
  const sample = () => {
    const n = `${paShort(doc.pa)} Heat Pump Ready Homes`;
    run(
      toCSV(CSV_COLUMNS, [
        { Program: n, 'Measure ID': 'SAMPLE-HPWH', Description: 'Heat pump water heater (sample)', 'Climate zone': 'CZ12', 'Building type': 'SFm', Unit: 'each', 'Quantity per year': 300, 'Incentive per unit': 1500, 'Measure cost per unit': 3200, 'Unit kWh': -1100, 'Unit therms': 150, NTG: 0.85, EUL: 15, 'TSB per unit': 1900, 'Benefits per unit': 2600 },
        { Program: n, 'Measure ID': 'SAMPLE-ATTIC', Description: 'Attic insulation (sample)', 'Climate zone': 'CZ12', 'Building type': 'SFm', Unit: 'sq ft', 'Quantity per year': 400000, 'Incentive per unit': 0.75, 'Measure cost per unit': 1.4, 'Unit kWh': 0.35, 'Unit therms': 0.04, NTG: 0.8, EUL: 20, 'TSB per unit': 1.1, 'Benefits per unit': 1.5 },
        { Program: n, 'Measure ID': 'SAMPLE-TSTAT', Description: 'Smart thermostat (sample, values to come)', 'Climate zone': 'cz4', 'Building type': 'single family', 'Quantity per year': 2000 },
      ]),
    );
  };
  return (
    <details className="mt-2" id="upload-a-batch">
      <summary className="cursor-pointer font-bold text-link">Upload a batch</summary>
      <p className="my-2 text-[13px] text-muted-foreground">
        One row per measure: Program, Measure ID, Climate zone, Building type, Quantity per year, and any per-unit values you
        have (incentive, cost, kWh, kW, therms, NTG, EUL, TSB, benefits). Measure ID and quantity are required; missing values
        stay blank. New program names become new _BP programs.
      </p>
      <div
        className={`bpdrop ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          read(e.dataTransfer.files[0]);
        }}
      >
        <label className="text-sm">
          Drop a CSV here or{' '}
          <input type="file" accept=".csv,text/csv" aria-label="Choose CSV file" className="max-w-full text-sm" onChange={(e) => read(e.target.files?.[0])} />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="bpbtn" onClick={template}>
          Template
        </button>
        <button type="button" className="bpbtn" onClick={sample}>
          Try a sample
        </button>
      </div>
      {msg && (
        <p className="mt-2 text-[13px]" role="status">
          {msg}
        </p>
      )}
    </details>
  );
}
