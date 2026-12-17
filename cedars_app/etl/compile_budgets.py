"""Compile the PAs' budget filings into CEDARS_PROTO_BUDGET_FILING.

Reads every file in References/Budget filings (and etl/sources), drops byte-identical
copies, recognizes each layout, and loads one long table with provenance plus a
manifest of every file seen (CEDARS_PROTO_BUDGET_SOURCE). Unique originals are put on
@CEDARS_PROTO_RAW/budget/. Run sql/01_budget.sql first. Re-runnable: both tables are
replaced on each run.

    python3 etl/compile_budgets.py            # compile, upload, load
    python3 etl/compile_budgets.py --dry-run  # parse and print the summary only
"""

from __future__ import annotations

import csv
import hashlib
import re
import sys
import warnings
from datetime import datetime, timezone
from pathlib import Path

import openpyxl
import pandas as pd

warnings.filterwarnings("ignore")

HERE = Path(__file__).resolve().parent
SOURCE_DIRS = [HERE.parent.parent / "References" / "Budget filings", HERE / "sources"]
DB_SCHEMA = "CPUC_ED_DB.ENERGY_EFFICIENCY"
STAGE = f"@{DB_SCHEMA}.CEDARS_PROTO_RAW/budget/"

# Program ID prefix -> PA code (advice-letter A1 tables carry no PA name).
PID_PREFIX = [
    ("BAYREN", "BAY"), ("SDGE", "SDGE"), ("SDRN", "SDRN"), ("IREN", "IREN"), ("CCR", "CCR"),
    ("SCR", "SCR"), ("TCR", "TCR"), ("RRN", "RRN"), ("MCE", "MCE"), ("SCG", "SCG"),
    ("SCE", "SCE"), ("PGE", "PGE"), ("AVA", "AVA"), ("EBCE", "AVA"), ("PCE", "PCE"),
    ("SJCE", "SJCE"), ("SCP", "SCP"),
]
# PA name as typed in a business-plan appendix README -> PA code.
PA_NAME = {
    "pacific gas": "PGE", "san diego gas": "SDGE", "southern california edison": "SCE",
    "southern california gas": "SCG", "bay area": "BAY", "bayren": "BAY", "marin": "MCE",
    "mce": "MCE", "peninsula": "PCE", "pce": "PCE", "san jose": "SJCE", "sonoma": "SCP",
    "northern california rural": "RRN", "rural ren north": "RRN", "sdren": "SDRN",
    "san diego ren": "SDRN", "central california rural": "CCR", "inland": "IREN",
    "i-ren": "IREN", "tri-county": "TCR", "3c-ren": "TCR", "southern california regional": "SCR",
    "socalren": "SCR", "ava": "AVA", "east bay": "AVA", "cleanpowersf": "CPSF",
}
SEGMENTS = {
    "resource acquisition": "Resource Acquisition", "market support": "Market Support",
    "equity": "Equity", "equty": "Equity", "codes and standards": "Codes and Standards",
    "codes & standards": "Codes and Standards", "c&s": "Codes and Standards", "em&v": "EM&V",
}


def num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "").replace("$", "")
    if s in ("", "-"):
        return 0.0 if s == "-" else None
    try:
        return float(s)
    except ValueError:
        return None


def seg_of(label):
    s = str(label or "").strip().lower()
    for k, v in SEGMENTS.items():
        if s.startswith(k):
            return v
    return None


def pa_from_pid(pid):
    p = str(pid or "").upper()
    for pre, pa in PID_PREFIX:
        if p.startswith(pre):
            return pa
    return None


def pa_from_name(name):
    s = str(name or "").lower()
    for k, v in PA_NAME.items():
        if k in s:
            return v
    return None


def year_of(label):
    m = re.search(r"(20\d\d)", str(label or ""))
    return int(m.group(1)) if m else None


def row(out, **kw):
    base = dict(PA=None, PROGRAM_YEAR=None, PERIOD=None, VINTAGE=None, LEVEL=None, SECTOR=None,
                SEGMENT=None, PROGRAM_ID=None, PROGRAM_NAME=None, PROGRAM_TYPE=None,
                TARGET_EXEMPT=None, METRIC=None, VALUE=None, COLUMN_LABEL=None, SOURCE_FILE=None,
                SOURCE_SHA=None, SHEET=None, SOURCE_ROW=None)
    base.update(kw)
    if base["PROGRAM_YEAR"] is not None and base["PERIOD"] is None:
        base["PERIOD"] = str(base["PROGRAM_YEAR"])
    out.append(base)


# --------------------------------------------------------------------- CSVs
def parse_filing_summary(path, sha, out):
    """all_pas_YYYY_filing_summary: <<Sector>> blocks of PA rows; the first block is the portfolio."""
    year = year_of(path.name)
    sector = None
    seen = set()
    with open(path, newline="") as fh:
        for i, r in enumerate(csv.reader(fh), 1):
            if not r or r[0] == "Primary Sector":
                continue
            if r[0].startswith("<<"):
                sector = r[0].strip("<>")
                continue
            pa = r[0].strip()
            level = "PA" if sector == "Portfolio (all Sectors)" else "SECTOR"
            key = (pa, sector)
            if key in seen:  # some exports repeat a PA row
                continue
            seen.add(key)
            for metric, col in (("BUDGET", 9), ("TSB", 1), ("TRC", 2), ("PAC", 3)):
                row(out, PA=pa, PROGRAM_YEAR=year, VINTAGE="ANNUAL_FILING", LEVEL=level,
                    SECTOR=None if level == "PA" else sector, METRIC=metric, VALUE=num(r[col]),
                    COLUMN_LABEL=metric.title(), SOURCE_FILE=path.name, SOURCE_SHA=sha,
                    SHEET="csv", SOURCE_ROW=i)
    return "ANNUAL_FILING_CSV", None


def parse_statewide(path, sha, out):
    """programs_in_YYYY_statewide_filing: one row per statewide program, lead PA in parentheses."""
    year = year_of(path.name.replace("statewide", ""))
    with open(path, newline="") as fh:
        rd = csv.DictReader(fh)
        for i, r in enumerate(rd, 2):
            m = re.search(r"\(([A-Z]+)\)", r.get("Lead PA") or "")
            for metric, col in (("BUDGET", "Budget"), ("TSB", "Total System Benefit")):
                row(out, PA=m.group(1) if m else None, PROGRAM_YEAR=year, VINTAGE="ANNUAL_FILING",
                    LEVEL="PROGRAM", SECTOR=r.get("Primary Sector"), PROGRAM_ID=r.get("Program ID"),
                    PROGRAM_NAME=r.get("Program Name"), METRIC=metric, VALUE=num(r.get(col)),
                    COLUMN_LABEL=col, SOURCE_FILE=path.name, SOURCE_SHA=sha, SHEET="csv",
                    SOURCE_ROW=i)
    return "STATEWIDE_CSV", None


# ---------------------------------------------------------------- workbooks
def sheet(wb, prefix):
    names = [n for n in wb.sheetnames if n.strip().startswith(prefix)]
    return wb[names[0]] if names else None


def parse_t2(ws, pa, sha, fname, out):
    """T2 Annual+Portfolio: Table 2.1x (TSB) and 2.3x (budget); a = MCAL, b or none = TUAL, c = change."""
    rows = list(ws.iter_rows(values_only=True))
    for i, r in enumerate(rows):
        title = next((str(x) for x in r[:3] if x), "")
        m = re.match(r"Table 2\.([13])([abc]?)", title)
        if not m:
            continue
        kind, letter = m.groups()
        if letter == "c":
            continue
        vintage = "MCAL" if letter == "a" else "TUAL"
        hdr = rows[i + 1]
        si = next((j for j, x in enumerate(hdr) if x and str(x).strip() in ("Segment", "Savings Unit")), None)
        if si is None:
            continue
        ycols = [(j, hdr[j], year_of(hdr[j])) for j in range(si + 1, si + 5) if year_of(hdr[j])]
        for k in range(i + 2, min(i + 16, len(rows))):
            rr = rows[k]
            label = rr[si] if si < len(rr) else None
            if label is None:
                if any(x for x in rr[:si + 6]):
                    continue
                break
            lab = str(label).strip()
            segment = seg_of(lab)
            if kind == "3":
                if segment:
                    level, metric = "SEGMENT", "BUDGET"
                elif lab.startswith("Total Budget w/o"):
                    level, metric = "PA", "BUDGET"
                elif lab.startswith("OBF Loan Pool"):
                    level, metric = "PA", "OBF_LOAN_POOL"
                elif lab.startswith("ED Portfolio Oversight"):
                    level, metric = "PA", "ED_OVERSIGHT"
                elif lab.startswith("Approved Budget Cap"):
                    v = num(rr[si + 5]) if si + 5 < len(rr) else None
                    if v:
                        row(out, PA=pa, PERIOD="2024-2027", VINTAGE=vintage, LEVEL="PA",
                            METRIC="BUDGET_CAP", VALUE=v, COLUMN_LABEL="Cumulative",
                            SOURCE_FILE=fname, SOURCE_SHA=sha, SHEET=ws.title, SOURCE_ROW=k + 1)
                    continue
                else:
                    continue
            else:
                if segment:
                    level, metric = "SEGMENT", "TSB"
                elif lab.startswith("Total TSB"):
                    level, metric = "PA", "TSB"
                elif lab.startswith("CPUC TSB Goal"):
                    level, metric = "PA", "TSB_GOAL"
                else:
                    continue
            for j, colhdr, y in ycols:
                v = num(rr[j]) if j < len(rr) else None
                if v is None:
                    continue
                row(out, PA=pa, PROGRAM_YEAR=y, VINTAGE=vintage, LEVEL=level, SEGMENT=segment,
                    METRIC=metric, VALUE=v, COLUMN_LABEL=str(colhdr).strip(), SOURCE_FILE=fname,
                    SOURCE_SHA=sha, SHEET=ws.title, SOURCE_ROW=k + 1)


def parse_a1(ws, sha, fname, out):
    """A1 Program Table: cumulative 2024-2027 budget and TSB per program (MCAL and/or TUAL groups)."""
    rows = list(ws.iter_rows(values_only=True))
    hi = next((i for i, r in enumerate(rows) if r and any(str(x).startswith("(a) Program ID") for x in r if x)), None)
    if hi is None:
        return None
    hdr = rows[hi]
    grp = rows[hi - 1] if hi > 0 else ()
    # Group header cells ('Updated MCAL Forecasts', 'TUAL Filing') sit above their first column.
    groups, current = {}, "TUAL"
    for j in range(len(hdr)):
        g = str(grp[j]) if j < len(grp) and grp[j] else ""
        if "MCAL" in g:
            current = "MCAL"
        elif "TUAL" in g:
            current = "TUAL"
        elif g.strip().lower().startswith("change"):
            current = "CHANGE"
        groups[j] = current
    cols = {}
    for j, h in enumerate(hdr):
        name = re.sub(r"^\([a-z]\)\s*", "", str(h or "")).strip()
        if name in ("Budget", "TSB") and groups[j] != "CHANGE":
            cols[(groups[j], name)] = j
    pa = None
    n = 0
    for k in range(hi + 1, len(rows)):
        r = rows[k]
        pid = r[0]
        if pid is None or str(pid).strip().lower() in ("total", "subtotal") or str(pid).startswith("["):
            continue
        pid = str(pid).strip()
        pa_k = pa_from_pid(pid)
        if not pa_k:
            continue
        pa = pa or pa_k
        for (vintage, name), j in cols.items():
            v = num(r[j]) if j < len(r) else None
            if v is None:
                continue
            row(out, PA=pa_k, PERIOD="2024-2027", VINTAGE=vintage, LEVEL="PROGRAM",
                SECTOR=r[4], SEGMENT=seg_of(r[5]) or (str(r[5]).strip() if r[5] else None),
                PROGRAM_ID=pid, PROGRAM_NAME=r[1], PROGRAM_TYPE=r[3],
                TARGET_EXEMPT=str(r[2]).strip().lower() == "yes" if r[2] else None,
                METRIC="BUDGET" if name == "Budget" else "TSB", VALUE=v, COLUMN_LABEL=str(hdr[j]).strip(),
                SOURCE_FILE=fname, SOURCE_SHA=sha, SHEET=ws.title, SOURCE_ROW=k + 1)
            n += 1
    return pa


# 4.1 program IDs as filed -> the IDs the same programs claim under in CEDARS.
PID_ALIAS = {("PCE", "20-E"): "PCE01"}
# Per-year block of the 4.1 sheet: header text -> metric.
T41_COLS = [
    ("administrative", "BUDGET_ADMIN"), ("marketing", "BUDGET_MARKETING"),
    ("direct implementation non", "BUDGET_DI"), ("incentive", "BUDGET_INCENTIVE"),
    ("pa spending budget request", "BUDGET"), ("first year net kwh", "FY_NET_KWH"),
    ("first year net kw", "FY_NET_KW"), ("first year net therm", "FY_NET_THERM"),
]


def claim_pid(pa, pid):
    """4.1 IDs drift from the claimed IDs (SDREN- for SDRN-, C&S for CS); map them back."""
    p = str(pid).strip()
    p = PID_ALIAS.get((pa, p), p)
    if p.upper().startswith("SDREN"):
        p = "SDRN" + p[5:]
    return p.replace("C&S", "CS").replace(" ", "")


def parse_41(ws, pa, sha, fname, out):
    """4.1 Program Budget 2024-2027: per program and year, budget by cost category and net savings."""
    rows = list(ws.iter_rows(values_only=True))
    yi = next((i for i, r in enumerate(rows[:10]) if sum(1 for x in r if year_of(x)) >= 4), None)
    if yi is None:
        return 0
    hdr = rows[yi + 1]
    starts = [(j, year_of(x)) for j, x in enumerate(rows[yi]) if year_of(x) and 2024 <= year_of(x) <= 2027]
    blocks = []
    for k, (j0, y) in enumerate(starts):
        j1 = starts[k + 1][0] if k + 1 < len(starts) else len(hdr)
        cols = {}
        for j in range(j0, j1):
            h = re.sub(r"^20\d\d\s+", "", re.sub(r"\s+", " ", str(hdr[j] or "")).strip().lower())
            for key, metric in T41_COLS:
                # "first year net kw" must not also take the kWh column.
                if h.startswith(key) and metric not in cols and not (metric == "FY_NET_KW" and "kwh" in h):
                    cols[metric] = (j, str(hdr[j]).strip())
                    break
        blocks.append((y, cols))
    n = 0
    for k in range(yi + 2, len(rows)):
        r = rows[k]
        name = str(r[3]).strip() if len(r) > 3 and r[3] else ""
        if name.upper().startswith("PA PROGRAM TOTAL"):
            break
        pid = r[1] if len(r) > 1 else None
        if not pid or not name:
            continue
        for y, cols in blocks:
            for metric, (j, label) in cols.items():
                v = num(r[j]) if j < len(r) else None
                if v is None:
                    continue
                # Headed "(MM)" everywhere, but only some PAs enter millions (SJCE 0.059);
                # others enter therms (RRN 84,085). Small values are read as millions.
                if metric == "FY_NET_THERM" and "(mm)" in label.lower() and 0 < abs(v) < 100:
                    v *= 1e6
                row(out, PA=pa, PROGRAM_YEAR=y, VINTAGE="BP_APP", LEVEL="PROGRAM", SECTOR=r[6],
                    SEGMENT=seg_of(r[7]) or (str(r[7]).strip() if r[7] else None),
                    PROGRAM_ID=claim_pid(pa, pid), PROGRAM_NAME=name, PROGRAM_TYPE=r[5],
                    TARGET_EXEMPT=str(r[4]).strip().lower() == "yes" if r[4] else None,
                    METRIC=metric, VALUE=v, COLUMN_LABEL=label, SOURCE_FILE=fname, SOURCE_SHA=sha,
                    SHEET=ws.title, SOURCE_ROW=k + 1)
                n += 1
    return n


def parse_bp_appendix(wb, sha, fname, out):
    """Business-plan application appendix: PA spending budget request by year from 0 Validations,
    and the 2024-2027 program budgets from 4.1."""
    readme = wb["README"]
    pa_name = next(iter(readme.iter_rows(min_row=2, max_row=2, values_only=True)))[0]
    t41 = sheet(wb, "4.1")
    names = [str(r[3]).strip().lower() for r in t41.iter_rows(min_row=7, max_row=30, values_only=True) if r[3]]
    if "abc" in names and "def" in names:
        return None, "EXCLUDED_TEST_TEMPLATE", f"blank template rows (abc, def) under PA name '{pa_name}'"
    pa = pa_from_name(pa_name)
    val = wb["0 Validations"]
    vrows = list(val.iter_rows(min_row=1, max_row=12, values_only=True))
    hdr = next(r for r in vrows if r[1] and str(r[1]).startswith("Spending Budget Comparison"))
    req = next(r for r in vrows if r[1] and str(r[1]).startswith("Tab 4 - PA Spending Budget Request"))
    ri = vrows.index(req) + 1
    for j in range(2, 10):
        y, v = year_of(hdr[j]), num(req[j])
        if y and v is not None:
            row(out, PA=pa, PROGRAM_YEAR=y, VINTAGE="BP_APP", LEVEL="PA", METRIC="BUDGET", VALUE=v,
                COLUMN_LABEL=str(hdr[j]), SOURCE_FILE=fname, SOURCE_SHA=sha, SHEET=val.title,
                SOURCE_ROW=ri)
    n41 = parse_41(t41, pa, sha, fname, out) if pa else 0
    return pa, "USED", f"PA as filed: {pa_name}; {n41} program values from {t41.title}"


def parse_workbook(path, sha, out):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    names = wb.sheetnames
    if "README" in names and sheet(wb, "4.1"):
        pa, status, note = parse_bp_appendix(wb, sha, path.name, out)
        return "BP_APPENDIX", pa, status, note
    a1 = sheet(wb, "A1")
    if a1 is None:
        first = wb.worksheets[0]
        text = " ".join(str(x) for r in first.iter_rows(max_row=5, values_only=True) for x in r if x)
        return "OTHER", pa_from_name(text), "EXCLUDED_NOTE" if text else "EXCLUDED_UNRECOGNIZED", text[:200]
    pa = parse_a1(a1, sha, path.name, out)
    t2 = sheet(wb, "T2")
    if t2 is not None and pa:
        parse_t2(t2, pa, sha, path.name, out)
        return "AL_APPENDIX", pa, "USED", ", ".join(names)
    return "AL_PROGRAM_TABLE", pa, "USED", ", ".join(names)


# ---------------------------------------------------------------------- run
def compile_all():
    files = sorted(p for d in SOURCE_DIRS if d.exists() for p in d.iterdir()
                   if p.is_file() and p.suffix.lower() in (".xlsx", ".csv"))
    out, manifest, by_sha = [], [], {}
    for p in files:
        sha = hashlib.md5(p.read_bytes()).hexdigest()
        if sha in by_sha:
            manifest.append(dict(SOURCE_FILE=p.name, SOURCE_SHA=sha, FAMILY=by_sha[sha]["FAMILY"],
                                 PA=by_sha[sha]["PA"], STATUS="DUPLICATE", DUPLICATE_OF=by_sha[sha]["SOURCE_FILE"],
                                 N_ROWS=0, STAGE_PATH=None, NOTE=None, _path=p))
            continue
        before = len(out)
        if p.suffix.lower() == ".csv":
            if "filing_summary" in p.name:
                family, pa = parse_filing_summary(p, sha, out)
            elif "statewide_filing" in p.name:
                family, pa = parse_statewide(p, sha, out)
            else:
                family, pa = "OTHER", None
            status, note = ("USED", None) if family != "OTHER" else ("EXCLUDED_UNRECOGNIZED", None)
        else:
            family, pa, status, note = parse_workbook(p, sha, out)
        m = dict(SOURCE_FILE=p.name, SOURCE_SHA=sha, FAMILY=family, PA=pa, STATUS=status,
                 DUPLICATE_OF=None, N_ROWS=len(out) - before, STAGE_PATH=None, NOTE=note, _path=p)
        manifest.append(m)
        by_sha[sha] = m
    # A newer export of the same filing summary year supersedes an older one.
    return pd.DataFrame(out), manifest


def summary(df, manifest):
    st = pd.Series([m["STATUS"] for m in manifest]).value_counts()
    print(f"files: {len(manifest)}  " + "  ".join(f"{k}={v}" for k, v in st.items()))
    for m in manifest:
        if m["STATUS"] not in ("DUPLICATE",):
            print(f"  {m['STATUS']:24} {m['FAMILY']:18} {str(m['PA']):5} {m['N_ROWS']:5}  {m['SOURCE_FILE']}")
    pa = df[(df.LEVEL == "PA") & (df.METRIC == "BUDGET") & df.PROGRAM_YEAR.notna()].copy()
    pa["SERIES"] = pa.VINTAGE.where(~pa.COLUMN_LABEL.str.contains("Actual", case=False, na=False), "MCAL_ACTUAL")
    piv = pa.pivot_table(index=["PA", "PROGRAM_YEAR"], columns="SERIES", values="VALUE", aggfunc="max") / 1e6
    with pd.option_context("display.width", 200, "display.max_rows", 200, "display.float_format", "{:,.1f}".format):
        print(piv[(piv.index.get_level_values(1) >= 2024) & (piv.index.get_level_values(1) <= 2027)])


def connect():
    import snowflake.connector

    return snowflake.connector.connect(connection_name="default")


def load(df, manifest):
    from snowflake.connector.pandas_tools import write_pandas

    now = datetime.now(timezone.utc)
    con = connect()
    cur = con.cursor()
    cur.execute("USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY")
    for m in manifest:
        if m["STATUS"] == "DUPLICATE":
            continue
        path = str(m["_path"]).replace("'", "\\'")
        cur.execute(f"PUT 'file://{path}' {STAGE} AUTO_COMPRESS = FALSE OVERWRITE = TRUE")
        m["STAGE_PATH"] = STAGE + m["_path"].name
    for m in manifest:
        if m["STATUS"] == "DUPLICATE":
            m["STAGE_PATH"] = STAGE + m["DUPLICATE_OF"]
    cur.execute("ALTER STAGE CEDARS_PROTO_RAW REFRESH")
    mf = pd.DataFrame([{k: v for k, v in m.items() if not k.startswith("_")} for m in manifest])
    mf["LOADED_AT"] = now
    df = df.copy()
    df["LOADED_AT"] = now
    df["PROGRAM_YEAR"] = df["PROGRAM_YEAR"].astype("Int64")
    df["SOURCE_ROW"] = df["SOURCE_ROW"].astype("Int64")
    df["TARGET_EXEMPT"] = df["TARGET_EXEMPT"].astype("boolean")
    for table, frame in (("CEDARS_PROTO_BUDGET_FILING", df), ("CEDARS_PROTO_BUDGET_SOURCE", mf)):
        cur.execute(f"TRUNCATE TABLE {table}")
        ok, _, n, _ = write_pandas(con, frame, table, database="CPUC_ED_DB", schema="ENERGY_EFFICIENCY",
                                   use_logical_type=True)
        print(f"loaded {table}: {n} rows ({'ok' if ok else 'FAILED'})")
    con.close()


if __name__ == "__main__":
    frame, files_seen = compile_all()
    summary(frame, files_seen)
    if "--dry-run" not in sys.argv:
        load(frame, files_seen)
