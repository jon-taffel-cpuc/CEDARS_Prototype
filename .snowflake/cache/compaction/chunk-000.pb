
ç(
#cedars_app/etl/extract_pda_files.pyπ'"""Copy the PDA study files from the @PDA_STAGE zips onto @CEDARS_PROTO_EVAL_FILES.

For each zip on @PDA_STAGE: download it, extract the members that
CEDARS_PROTO_EVAL_PDA_FILE lists as included (matched on PATH_IN_ZIP), PUT them at
their STAGE_PATH, then delete the local copies, one zip at a time so the 7.6 GB
download never sits on disk at once. Files already on the stage are skipped, so a
stopped run resumes where it left off. Run etl/compile_pda.py first.

    python3 etl/extract_pda_files.py [--work DIR] [--only PART_SUBSTRING]
"""

from __future__ import annotations

import re
import shutil
import sys
import time
import unicodedata
import zipfile
from collections import defaultdict
from pathlib import Path

DB = "CPUC_ED_DB.ENERGY_EFFICIENCY"
ZIP_STAGE = f"@{DB}.PDA_STAGE"
FILE_STAGE = f"@{DB}.CEDARS_PROTO_EVAL_FILES"


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def norm(p: str) -> str:
    return unicodedata.normalize("NFC", p).replace("\\", "/").replace("''", "'")


def member_name(info: zipfile.ZipInfo) -> str:
    """The member's real name: zips without the UTF-8 flag decode as cp437, which garbles ‚Ñ¢ and ‚Äô."""
    if info.flag_bits & 0x800:
        return info.filename
    try:
        return info.filename.encode("cp437").decode("utf-8")
    except UnicodeError:
        return info.filename


def loose(p: str, size) -> tuple:
    """Fallback key: study ID, file name (letters and digits only) and size."""
    parts = p.split("/")
    study = parts[1][:5] if len(parts) > 1 else ""
    return study, re.sub(r"[^0-9A-Za-z]+", "", parts[-1]).lower(), int(size or 0)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def main():
    import snowflake.connector

    work = Path(arg("--work", str(Path.home() / "pda_work")))
    only = arg("--only")
    work.mkdir(parents=True, exist_ok=True)
    con = snowflake.connector.connect(connection_name="default")
    cur = con.cursor()
    cur.execute(f"SELECT PATH_IN_ZIP, STAGE_PATH, SIZE_BYTES FROM {DB}.CEDARS_PROTO_EVAL_PDA_FILE WHERE STAGE_PATH IS NOT NULL")
    listed = cur.fetchall()
    want = {norm(p): s for p, s, _ in listed}
    want_loose: dict[tuple, list[str]] = defaultdict(list)
    for p, s, b in listed:
        want_loose[loose(norm(p), b)].append(s)
    cur.execute(f"LIST {FILE_STAGE}/pda/")
    have = {r[0].split("/", 1)[1] for r in cur.fetchall()}  # drop the stage-name prefix
    log(f"{len(want)} files listed, {len(have & set(want.values()))} already on the stage")
    cur.execute(f"LIST {ZIP_STAGE}")
    zips = sorted(r[0].split("/")[-1] for r in cur.fetchall() if r[0].endswith(".zip"))
    done_total, missing_total = 0, []
    for z in zips:
        if only and only not in z:
            continue
        local = work / z
        log(f"{z}: downloading")
        cur.execute(f"GET '{ZIP_STAGE}/{z}' 'file://{work}/' PARALLEL = 8")
        out = work / "out"
        shutil.rmtree(out, ignore_errors=True)
        dirs: dict[str, list[Path]] = defaultdict(list)
        n = 0
        with zipfile.ZipFile(local) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                name = norm(member_name(info))
                sp = want.get(name)
                if not sp:
                    # Same study, same file name and size: take the first one not on the stage yet.
                    sp = next((x for x in want_loose.get(loose(name, info.file_size), []) if x not in have), None)
                if not sp or sp in have:
                    continue
                # One flat local folder per stage folder, so a PUT wildcard never meets a subfolder.
                dest = out / str(Path(sp).parent).replace("/", "__") / Path(sp).name
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, open(dest, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                dirs[str(Path(sp).parent)].append(dest)
                have.add(sp)
                n += 1
        log(f"{z}: extracted {n} files into {len(dirs)} folders; uploading")
        for i, (d, _files) in enumerate(sorted(dirs.items()), 1):
            src = str(out / d.replace("/", "__")).replace("'", "\\'")
            cur.execute(f"PUT 'file://{src}/*' '{FILE_STAGE}/{d}/' AUTO_COMPRESS = FALSE OVERWRITE = TRUE PARALLEL = 8")
            if i % 100 == 0:
                log(f"{z}: {i}/{len(dirs)} folders up")
        done_total += n
        shutil.rmtree(out, ignore_errors=True)
        local.unlink(missing_ok=True)
        log(f"{z}: done ({done_total} uploaded this run)")
    missing_total = sorted(s for s in want.values() if s not in have)
    cur.execute(f"ALTER STAGE {DB}.CEDARS_PROTO_EVAL_FILES REFRESH")
    log(f"finished: {done_total} uploaded this run; {len(missing_total)} listed files not on the stage")
    for s in missing_total[:50]:
        log("  missing", s)
    con.close()


if __name__ == "__main__":
    main()
*
˜ÖéŸ 9a04ee4833d615e19091d72a428df050
Œv
cedars_app/etl/compile_pda.pyÄv"""Load the CPUC Public Document Area (PDA) index into the CEDARS_PROTO_EVAL_PDA_* tables.

Reads References/PDA_Index.xlsx (Studies, Index, Comments and Files sheets), assigns
every included file its path on @CEDARS_PROTO_EVAL_FILES and the @PDA_STAGE zip it
sits in, and replaces the four raw tables. It also writes two tables of values
inferred from them (CEDARS_PROTO_EVAL_PDA_POSTING_RULE, _STUDY_RULE): administrator,
deliverable kind, comment window and program years. None of these is PDA metadata. Run the raw-table section of
sql/08_evaluation.sql first. The files themselves are copied by
etl/extract_pda_files.py, which reads the paths this script writes.

    python3 etl/compile_pda.py            # parse, load
    python3 etl/compile_pda.py --dry-run  # parse and print the summary only
"""

from __future__ import annotations

import json
import re
import sys
import warnings
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

warnings.filterwarnings("ignore")

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent.parent / "References" / "PDA_Index.xlsx"
ZIP_STAGE = "@CPUC_ED_DB.ENERGY_EFFICIENCY.PDA_STAGE"

STUDY_COLS = {
    "Study ID": "STUDY_ID", "Study": "STUDY", "# postings": "N_POSTINGS",
    "# stakeholder comments": "N_COMMENTS", "First posted": "FIRST_POSTED",
    "Last posted": "LAST_POSTED", "Work products": "WORK_PRODUCTS",
    "Posting parties": "POSTING_PARTIES", "Contractors": "CONTRACTORS",
    "Sector tags": "SECTOR_TAGS", "Technology tags": "TECHNOLOGY_TAGS",
    "Research type": "RESEARCH_TYPE", "Contract / work order": "CONTRACT",
    "Grouping basis": "GROUPING_BASIS", "Folder in zip": "FOLDER_IN_ZIP",
}
INDEX_COLS = {
    "Study ID": "STUDY_ID", "Study": "STUDY", "Work product": "WORK_PRODUCT",
    "Row type": "ROW_TYPE", "PDA ID": "PDA_ID", "Title": "TITLE",
    "Posting party": "POSTING_PARTY", "Posting date": "POSTING_DATE",
    "Sector tags": "SECTOR_TAGS", "Technology tags": "TECHNOLOGY_TAGS",
    "Research type": "RESEARCH_TYPE", "Contractor": "CONTRACTOR",
    "Portfolio cycle (PDA)": "PORTFOLIO_CYCLE", "Contract / work order": "CONTRACT",
    "CALMAC ID": "CALMAC_ID", "Inferred fields (not from PDA metadata)": "INFERRED_FIELDS",
    "Study grouping basis": "GROUPING_BASIS", "Files in zip": "FILES_IN_ZIP",
    "Files listed but unavailable": "FILES_UNAVAILABLE", "Folder in zip": "FOLDER_IN_ZIP",
    "Original PDA tags": "PDA_TAGS", "Summary": "SUMMARY", "PDA link": "PDA_LINK",
}
COMMENT_COLS = {
    "Study ID": "STUDY_ID", "Study": "STUDY", "PDA ID": "PDA_ID",
    "Posting commented on": "POSTING_TITLE", "Comment ID": "COMMENT_ID",
    "Comment date": "COMMENT_DATE", "Commenter (party)": "COMMENTER",
    "Commenter inferred?": "COMMENTER_INFERRED", "Subject": "SUBJECT", "Type": "COMMENT_TYPE",
    "Section": "SECTION", "Comment text": "COMMENT_TEXT", "Attachment": "ATTACHMENT",
    "Attachment status": "ATTACHMENT_STATUS", "Response": "RESPONSE",
    "Response by": "RESPONSE_BY", "Response date": "RESPONSE_DATE",
}
FILE_COLS = {
    "Study ID": "STUDY_ID", "PDA ID": "PDA_ID", "Posting": "POSTING", "Role": "ROLE",
    "Original file name": "ORIGINAL_FILE_NAME", "Path in zip": "PATH_IN_ZIP",
    "Size (bytes)": "SIZE_BYTES", "Status": "STATUS",
}
DATE_COLS = {"FIRST_POSTED", "LAST_POSTED", "POSTING_DATE", "COMMENT_DATE", "RESPONSE_DATE"}


def safe_name(name: str) -> str:
    """A stage-safe file name: letters, digits, . _ - only, extension kept."""
    s = re.sub(r"[^A-Za-z0-9._-]+", "_", str(name)).strip("._") or "file"
    stem, dot, ext = s.rpartition(".")
    if not dot or len(ext) > 8:
        stem, ext = s, ""
    stem = stem[:100].rstrip("._-") or "file"
    return f"{stem}.{ext}" if ext else stem


# PDA posting party -> administrator code (lib/eval-meta.ts labels them). Unknown -> none.
PARTY_CODE = {
    "CPUC": "CPUC", "PG&E": "PGE", "PG&E Company": "PGE", "SCE": "SCE", "SDG&E": "SDGE",
    "SoCalGas": "SCG", "Sempra (SDG&E/SoCalGas)": "SEMPRA", "BayREN": "BAY", "SoCalREN": "SCR",
    "MCE": "MCE", "I-REN": "IREN", "3C-REN": "TCR", "IOU (unspecified)": "IOU",
    "REN (unspecified)": "REN", "CalMTA": "CALMTA", "ESA / Low Income working group": "ESAWG",
    "Multifamily Working Group": "MFWG", "Cal Advocates (PAO/ORA)": "CALADV", "NRDC": "NRDC",
    "TURN": "TURN",
}
# PDA work product -> deliverable kind shown in the app.
KIND = {
    "Draft Workplan / Research Plan": "Workplan", "Workplan / Research Plan": "Workplan",
    "Work Order / Scope of Work": "Scope of work", "Data / Instruments / Tools": "Data and instruments",
    "Memo / Interim Product": "Interim memo", "Presentation / Meeting Materials": "Presentation",
    "Draft Report": "Draft report", "Report (stage not stated)": "Report", "Final Report": "Final report",
    "Draft Report Appendix": "Appendix", "Report Appendix": "Appendix",
    "Response to Comments / Recommendations": "Response to comments", "Comments": "Comments filed",
    "Other": "Other",
}
COMMENT_DAYS = 14
MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july", "august", "september",
     "october", "november", "december"], 1)}
MONTHS.update({k[:3]: v for k, v in list(MONTHS.items())})
INVITE = re.compile(
    r"comments?\b[^.]{0,80}\b(welcome|invited|due|accepted|open|provide|submit|through|until|by)\b"
    r"|\b(public|stakeholder)s?\b[^.]{0,40}\b(comment|review)|comment period|review period"
    r"|available for (public )?(comment|review)|please (provide|submit)[^.]{0,30}comment", re.I)
NOT_INVITE = re.compile(r"responses? to (the )?comments? (provided|received|submitted)", re.I)
MON = (r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
       r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?")
DEADLINE = re.compile(
    r"(?:comment|review|feedback)[^.]{0,120}?\b(?:by|due|until|through|thru|before|deadline|close[sd]?)\b"
    r"[^.]{0,50}?\b(?:(?P<mon>" + MON + r")\.?\s+(?P<day>\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(?P<yr>\d{4}))?"
    r"|(?P<m2>\d{1,2})/(?P<d2>\d{1,2})(?:/(?P<y2>\d{2,4}))?)", re.I)
PY_RE = re.compile(r"\bPY\s?(20\d{2}|19\d{2})(?:\s?(?:-|‚Äì|to|and|&)\s?(?:PY\s?)?(\d{2,4}))?", re.I)


def comment_close(summary, posted):
    """(close date, the text it came from) from a summary's comment deadline, or (None, None)."""
    if not isinstance(summary, str) or posted is None:
        return None, None
    for m in DEADLINE.finditer(summary):
        try:
            if m.group("mon"):
                mon = MONTHS[m.group("mon").lower()[:3]]
                day, yr = int(m.group("day")), m.group("yr")
            else:
                mon, day, yr = int(m.group("m2")), int(m.group("d2")), m.group("y2")
            y = int(yr) + (2000 if yr and len(yr) == 2 else 0) if yr else posted.year
            d = datetime(y, mon, day).date()
            if not yr and d < posted:
                d = datetime(y + 1, mon, day).date()
        except ValueError:
            continue
        if 0 <= (d - posted).days <= 120:
            return d, m.group(0).strip()
    return None, None


def program_years(*texts):
    ys: set[int] = set()
    for t in texts:
        for m in PY_RE.finditer(str(t or "")):
            a = int(m.group(1))
            b = m.group(2)
            b = (int(b) if len(b) == 4 else a // 100 * 100 + int(b)) if b else a
            if 2006 <= a <= b <= a + 5:
                ys.update(range(a, b + 1))
    return sorted(ys)


def rules(index: pd.DataFrame, study: pd.DataFrame):
    """Values inferred from the PDA index, per posting and per study."""
    post = index[index.ROW_TYPE.eq("Posting")].copy()
    rows = []
    for r in post.itertuples():
        posted = r.POSTING_DATE if isinstance(r.POSTING_DATE, type(datetime.now().date())) else None
        parties = [p.strip() for p in str(r.POSTING_PARTY or "").split(";") if p.strip()]
        codes = [PARTY_CODE[p] for p in parties if p in PARTY_CODE]
        draft = str(r.WORK_PRODUCT or "").startswith("Draft")
        close, text = comment_close(r.SUMMARY, posted)
        summ = r.SUMMARY if isinstance(r.SUMMARY, str) else ""
        invited = bool(close) or draft or (bool(INVITE.search(summ)) and not NOT_INVITE.search(summ))
        if invited and not close and posted:
            close, src = posted + pd.Timedelta(days=COMMENT_DAYS).to_pytimedelta(), "DEFAULT"
        else:
            src = "SUMMARY" if close else None
        rows.append({"PDA_ID": r.PDA_ID, "STUDY_ID": r.STUDY_ID, "ADMIN": codes[0] if codes else None,
                     "KIND": KIND.get(r.WORK_PRODUCT, "Other"), "IS_DRAFT": draft,
                     "COMMENTS_INVITED": invited, "COMMENT_CLOSE": close, "CLOSE_SOURCE": src,
                     "CLOSE_TEXT": text})
    pr = pd.DataFrame(rows)
    srows = []
    by = post.groupby("STUDY_ID")
    for s in study.itertuples():
        g = by.get_group(s.STUDY_ID) if s.STUDY_ID in by.groups else post.iloc[0:0]
        rg = pr[pr.STUDY_ID.eq(s.STUDY_ID)]
        counts = rg.ADMIN.dropna().value_counts()
        admin = counts.index[0] if len(counts) else None
        admins = sorted(set(rg.ADMIN.dropna()))
        pys = program_years(s.STUDY, *g.TITLE.tolist())
        # Details: the latest final report's summary, else the latest posting with one.
        g2 = g[g.SUMMARY.notna()].sort_values("POSTING_DATE")
        fin = g2[g2.WORK_PRODUCT.eq("Final Report")]
        pick = (fin if len(fin) else g2).tail(1)
        srows.append({"STUDY_ID": s.STUDY_ID, "ADMIN": admin, "ADMINS": json.dumps(admins),
                      "PROGRAM_YEARS": json.dumps(pys),
                      "DETAILS_PDA_ID": int(pick.PDA_ID.iloc[0]) if len(pick) else None,
                      "HAS_FINAL": bool(g.WORK_PRODUCT.eq("Final Report").any())})
    sr = pd.DataFrame(srows)
    pr["PDA_ID"] = pr["PDA_ID"].astype("Int64")
    sr["DETAILS_PDA_ID"] = sr["DETAILS_PDA_ID"].astype("Int64")
    return pr, sr


def frame(df: pd.DataFrame, cols: dict[str, str]) -> pd.DataFrame:
    out = df[list(cols)].rename(columns=cols).copy()
    for c in out.columns:
        if c in DATE_COLS:
            out[c] = pd.to_datetime(out[c], errors="coerce").dt.date
        elif out[c].dtype == object or str(out[c].dtype).startswith("string"):
            out[c] = out[c].astype("string").str.strip().replace({"": pd.NA, "nan": pd.NA})
    return out


def zip_parts(cur) -> list[tuple[str, int, int]]:
    """(zip file, first study number, last study number) for each @PDA_STAGE zip."""
    cur.execute(f"LIST {ZIP_STAGE}")
    parts = []
    for name, *_ in cur.fetchall():
        f = name.split("/")[-1]
        m = re.search(r"_S(\d{4})-S(\d{4})_", f)
        if m:
            parts.append((f, int(m.group(1)), int(m.group(2))))
    return sorted(parts, key=lambda p: p[1])


def compile_all(parts: list[tuple[str, int, int]]):
    x = pd.read_excel(SOURCE, sheet_name=None, dtype=object)
    study = frame(x["Studies"], STUDY_COLS)
    index = frame(x["Index"], INDEX_COLS)
    index["SOURCE_ROW"] = range(2, len(index) + 2)
    comment = frame(x["Comments"], COMMENT_COLS)
    comment["COMMENTER_INFERRED"] = comment["COMMENTER_INFERRED"].eq("Yes")
    files = frame(x["Files"], FILE_COLS)
    files["COMMENT_ID"] = pd.to_numeric(files["ROLE"].str.extract(r"comment (\d+)")[0], errors="coerce").astype("Int64")

    def part_of(study_id):
        # PDA home-page documents belong to no study; the extractor finds them by path.
        if not re.fullmatch(r"S\d{4}", str(study_id)):
            return None
        n = int(str(study_id)[1:])
        return next((f for f, a, b in parts if a <= n <= b), None)

    # Stage path per included file, unique within its posting folder.
    seen: set[str] = set()
    paths, zips = [], []
    for r in files.itertuples():
        if r.STATUS != "Included" or pd.isna(r.PATH_IN_ZIP):
            paths.append(None)
            zips.append(None)
            continue
        sub = "comments/" if pd.notna(r.COMMENT_ID) else ""
        folder = r.STUDY_ID if re.fullmatch(r"S\d{4}", str(r.STUDY_ID)) else "_home"
        base = f"pda/{folder}/{r.PDA_ID}/{sub}"
        name = safe_name(r.ORIGINAL_FILE_NAME if pd.notna(r.ORIGINAL_FILE_NAME) else str(r.PATH_IN_ZIP).split("/")[-1])
        p, i = base + name, 1
        while p in seen:
            i += 1
            stem, dot, ext = name.rpartition(".")
            p = base + (f"{stem}_{i}.{ext}" if dot else f"{name}_{i}")
        seen.add(p)
        paths.append(p)
        zips.append(part_of(r.STUDY_ID))
    files["ZIP_PART"] = zips
    files["STAGE_PATH"] = paths
    for df, c in ((index, "PDA_ID"), (comment, "PDA_ID"), (comment, "COMMENT_ID"), (files, "PDA_ID"),
                  (study, "N_POSTINGS"), (study, "N_COMMENTS"), (index, "FILES_IN_ZIP")):
        df[c] = pd.to_numeric(df[c], errors="coerce").astype("Int64")
    files["SIZE_BYTES"] = pd.to_numeric(files["SIZE_BYTES"], errors="coerce").round().astype("Int64")
    pr, sr = rules(index, study)
    return {"CEDARS_PROTO_EVAL_PDA_STUDY": study, "CEDARS_PROTO_EVAL_PDA_INDEX": index,
            "CEDARS_PROTO_EVAL_PDA_COMMENT": comment, "CEDARS_PROTO_EVAL_PDA_FILE": files,
            "CEDARS_PROTO_EVAL_PDA_POSTING_RULE": pr, "CEDARS_PROTO_EVAL_PDA_STUDY_RULE": sr}


def summary(t):
    s, i, c, f, pr, sr = (t[k] for k in t)
    print(f"studies {len(s)} | index rows {len(i)} (postings {int(i.ROW_TYPE.eq('Posting').sum())}) | "
          f"comments {len(c)} | files {len(f)} (included {int(f.STATUS.eq('Included').sum())}, "
          f"on a zip part {int(f.ZIP_PART.notna().sum())}, bytes {int(f.SIZE_BYTES.fillna(0).sum()):,})")
    missing = f[f.STATUS.eq("Included") & f.ZIP_PART.isna()]
    if len(missing):
        print(f"{len(missing)} included files are outside any study (PDA home page); found by path")
    print(f"rules: {int(pr.COMMENTS_INVITED.sum())} postings invite comments "
          f"({int(pr.CLOSE_SOURCE.eq('SUMMARY').sum())} with a deadline in the summary); "
          f"{int(sr.ADMIN.notna().sum())} studies with an administrator; "
          f"{int((sr.PROGRAM_YEARS != '[]').sum())} with program years; kinds {pr.KIND.value_counts().to_dict()}")


def connect():
    import snowflake.connector

    return snowflake.connector.connect(connection_name="default")


def load(t):
    from snowflake.connector.pandas_tools import write_pandas

    now = datetime.now(timezone.utc)
    con = connect()
    cur = con.cursor()
    cur.execute("USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY")
    for table, df in t.items():
        df = df.copy()
        df["LOADED_AT"] = now
        cur.execute(f"TRUNCATE TABLE {table}")
        ok, _, n, _ = write_pandas(con, df, table, database="CPUC_ED_DB", schema="ENERGY_EFFICIENCY",
                                   use_logical_type=True)
        print(f"loaded {table}: {n} rows ({'ok' if ok else 'FAILED'})")
    con.close()


if __name__ == "__main__":
    con = connect()
    parts = zip_parts(con.cursor())
    con.close()
    tables = compile_all(parts)
    summary(tables)
    if "--dry-run" not in sys.argv:
        load(tables)
*
ØˇçŸ 8107bc2f6eaf615a4e2021680560ae4c
·£
!cedars_app/etl/compile_budgets.pyé£"""Compile the PAs' budget filings into CEDARS_PROTO_BUDGET_FILING.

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
*
™∞çŸ ee668dd942d0592f0904ad4e5357acf9
€
 cedars_app/scripts/screenshot.pyä"""Screenshot the running app for the design review (references/design.md).

    # from the project root (the folder with app.yml):
    uv run --with playwright python scripts/screenshot.py http://localhost:3000/

Saves desktop and mobile shots, in light and dark, to a temporary directory and prints each path.
Waits for loading skeletons (`.animate-pulse`) to disappear, not a fixed delay, but takes the
shot anyway after 90s, so an always-on pulse (a "live" dot) can't stop the review.
"""

import sys
import tempfile
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import sync_playwright

SHOTS = [
    ("desktop", 1280, 900, "light"),
    ("dark", 1280, 900, "dark"),
    ("mobile", 390, 844, "light"),
    ("mobile-dark", 390, 844, "dark"),
]


def main() -> None:
    url = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000/"
    out = Path(tempfile.mkdtemp(prefix="app-screenshots-"))
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, width, height, scheme in SHOTS:
            context = browser.new_context(viewport={"width": width, "height": height}, color_scheme=scheme)
            # Set the stored theme too: an app whose DEFAULT_THEME is 'light' or 'dark' ignores color_scheme.
            context.add_init_script(f"localStorage.setItem('theme', '{scheme}')")
            page = context.new_page()
            page.goto(url)
            try:
                # First loads of slow queries can take 30s or more.
                page.wait_for_function("!document.querySelector('.animate-pulse')", timeout=90_000)
            except PlaywrightTimeout:
                print(f"{name}: still loading after 90s; taking the shot anyway", file=sys.stderr)
            page.wait_for_timeout(1500)  # let entrance animations finish
            path = out / f"app-{name}.png"
            page.screenshot(path=str(path))
            print(path)
            context.close()
        browser.close()


if __name__ == "__main__":
    main()
*
∫ÇçŸ 8757f38425625f8eff58ebf039d598ad
§Ω
cedars_app/README.mdﬁº# Next.js Template for Snowflake Apps

Minimal Next.js app deployed as a Snowflake App. Queries Snowflake using the SAR SDK (`@snowflake/sar-sdk`, built on the [Node.js driver](https://docs.snowflake.com/en/developer-guide/node-js/nodejs-driver)) and demonstrates server-side rendering, API routes, caller's rights, and secret access.

> **This README is the build guide for this template.** It is the authoritative, self-contained reference for what the template provides and how to modify its code to implement an application. The `snowflake-apps` skill scaffolds this template and then follows this README. Platform concerns that are the same for every template ‚Äî generating `snowflake.yml` via `snow app setup`, `snow app deploy`, and post-deploy operations ‚Äî are driven by the skill, not this file.

## Design brief

The look comes from the prototype (`References/CEDARS Rebuilt prototype.html`): navy, teal and gold on white in the CA-gov style, with a dark mode. The two modules below keep to it.

- **Who and when:** CPUC staff, evaluators and PA analysts checking a number, looking up a claim or filing, or preparing a data request.
- **The one question:** what is in the data behind this page, and how do I get exactly the rows I need?
- **Focal element:** Data Explorer's filtered table, with its "N of M rows" count; in AI Chats, the answer thread.
- **Direction:** a calm, dense working view. Sticky table headers, tabular figures, filter pills, the AI marked by a teal sparkle. No stat-card row, no decorative charts.
- **Signature detail:** the plain-language AI filter, which turns a sentence into removable filter pills, and the assistant's "How I got this" list of the tools it called.
- **Next step:** every view is in the URL (table, version, filters, columns, sort, chart), so it can be shared. CSV downloads every column. Agent answers link straight to the same filtered view in Data Explorer.
- **Trust:** each table names its source and version. Inferred values (study status, comment windows) and placeholders (zTRM) are labelled, and evaluated values are flagged as approximate. Answers say whether the model or the built-in rules produced them.

---

## What this template already provides (DO NOT recreate)

| File                                        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/snowflake.ts`                          | Exports `snowflake`, the app's single SAR SDK client (owner's rights), and `asCaller()`, which returns the caller's-rights view for the current request. The SDK handles platform auth, local-dev auth, queries, secrets, and account REST calls. The client reads its connection on first use, so `next build` needs no Snowflake connection. Import from `@/lib/snowflake` in server code.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `node_modules/@snowflake/sar-sdk/README.md` | The SDK's own README, and the API reference for everything `lib/snowflake.ts` exposes. `@snowflake/sar-sdk` is a normal npm dependency pinned to an exact version in `package.json`; read this file rather than guessing at the API.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `lib/constants.ts`                          | `APP_TITLE` and `LOGO_SRC`, used by the page metadata in `app/layout.tsx` and the welcome page. Edit this file to rebrand.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `lib/run-as.ts`                             | `withCaller(load)` runs a loader with the caller's-rights client in a deployed app; `queryAsCaller(sql)` is its single-query shorthand. Missing caller context and query failures propagate without retrying as the owner, so row access and masking policies keep evaluating against the viewer. The result includes `identity: "caller" \| "dev"`. `"dev"` means local dev or a Workspaces preview, where queries use the developer's connection: never label those results as the viewer's. `resolveDatabase(client?)` returns a quoted database name to qualify `INFORMATION_SCHEMA` table functions with (they fail when the session has no current database). `quoteIdent(name)` quotes an identifier for `SHOW`, `DESCRIBE` and object names, which cannot take bind values; never interpolate an unquoted name. |
| `lib/clipboard.ts`                          | `copyText(text)` returns `true` only when the copy worked, falling back to a hidden textarea where the Clipboard API is blocked (Snowsight runs apps in an iframe). Show "copied" only on `true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `next.config.mjs`                           | Standalone output, unoptimized images, **and the Next.js workspace-root pin** (`turbopack.root` + `outputFileTracingRoot` set to `__dirname`). The pin is critical: Next.js 16 + Turbopack walks upward looking for a lockfile and silently re-roots the project if it finds one in a parent directory, which breaks `/` (404) and chunk URLs and corrupts `outputFileTracingRoot` at deploy time. **Do not remove the pin** when adding new config; merge with the existing object instead.                                                                                                                                                                                                                                                                                                                            |
| `app/status/route.ts`                       | The route the `health_check` key in `app.yml` points at. On serverless compute, Snowflake checks it to decide whether the app is up, so it answers at once without querying Snowflake. Keep it that way, and keep `health_check: /status`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `lib/format.ts`                             | Display formatters for query results: `formatNumber`, `formatCompact`, `formatCurrency`, `formatPercent`, `formatDate`, `formatDateTime`, `formatRelative` ("5 min ago"), `formatDuration` (ms), `formatBytes`, `formatValue` (any cell), and `isNumeric`. All accept number, numeric string, `Date`, or null and return `"‚Äî"` for missing values. Use these instead of ad-hoc `toLocaleString` calls.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `components/chart-utils.tsx`                | `CHART_COLORS` and `CHART_THEME` (series, grid and axis colors from the theme's `--chart-*` tokens), `getYAxisWidth`, `formatTick`, and `ChartTooltip`. Use them in any chart so it follows the theme.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `public/icon.svg`                           | Default app icon used by browser metadata and the app's `icon` manifest field. **Replace this with a custom SVG that clearly represents the specific app being built.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Installed and ready, but none of it is required. They are here because adding a dependency is awkward in a Snowsight workspace, not because every app should use them:

- **API fetching**: `@tanstack/react-query`. Client components that fetch API routes should use `useQuery`: `const { data, error, isPending } = useQuery({ queryKey: ["orders"], queryFn: async () => { const r = await fetch("/api/orders"); const body = await r.json(); if (!r.ok) throw new Error(body.error ?? "Request failed"); return body } })`. Check `r.ok`: without it an error response becomes `data`. The `QueryProvider` in `components/query-provider.tsx` wraps the root layout.
- **Styling**: Tailwind CSS v4, theme tokens, system font stacks and motion utilities in `app/globals.css` (see Designing the app).
- **UI primitives**: shadcn/ui is configured (`components.json`). `Button`, `Card`, `Alert`, `Badge`, `Separator`, `Skeleton`, `Table`, `Sheet` and `Dialog` are in `components/ui/`. They are building blocks with no layout opinion. `Table` adds `striped` and `bordered` props on `<Table>` and a `numeric` prop on `TableHead`/`TableCell` that right-aligns with tabular figures. `Badge` adds `success` and `warning` variants. `CardTitle` is `text-base`, not shadcn's `text-2xl`; re-running `npx shadcn add card` resets it. Run `npx shadcn@latest add <component>` only for components not yet present.
- **Charts**: `recharts`, with `components/chart-utils.tsx` for theme-aware colors.
- **Icons**: `lucide-react`.
- **Dark mode**: `components/theme-provider.tsx` follows the OS setting and stores an override; `components/theme-toggle.tsx` is a ready-made switch. Where (or whether) the toggle appears is up to the app.
- **Motion**: `animate-rise`, `animate-grow-x` and `CountUp` (`components/count-up.tsx`), plus `tw-animate-css` (used by `Sheet` and `Dialog`). See Designing the app.

**Do NOT modify `lib/snowflake.ts` or `next.config.mjs` unless requirements demand it.** If you do edit `next.config.mjs`, also check for `package-lock.json` / `pnpm-lock.yaml` / `yarn.lock` in any parent directory of the app folder. If one exists, it will silently re-root the workspace and undo the workspace-root pin ‚Äî warn the user.

---

## Implementing your app

Modify the scaffolded project **in one pass** to fully implement everything the user asked for. The template provides the skeleton; you fill in the real application.

**CRITICAL: NEVER use mock or hardcoded data. Every route/page must query real Snowflake tables.**

### The welcome page (replace it)

`app/page.tsx` is a branded welcome page: it shows the connection (user, role, warehouse, and whether caller's rights is active) and three next steps. It exists so a freshly copied template works and says what to do. It is not a layout to build on.

When you build the user's app, **replace `app/page.tsx` entirely and delete `components/welcome/`** (the copy-prompt button). Do not keep its single-column shell, connection list or step list unless the app genuinely needs them. `app/layout.tsx` renders no header or navigation, so add whatever shell the app needs (or none).

Keep `components/ui/`, `chart-utils.tsx`, `lib/format.ts`, `lib/run-as.ts`, `lib/clipboard.ts`, `lib/describe-property.ts`, `app/api/query/` (the caller's-rights example route), and `app/status/` (the health check route).

What you MUST create or modify:

1. **`app/page.tsx`** ‚Äî Replace the demo page with the real application UI. This is a Server Component by default.
   - Use `export const dynamic = "force-dynamic"` on any page that queries Snowflake.
   - Import `snowflake` (and `asCaller` for caller's rights) from `@/lib/snowflake` for server-side data fetching.
2. **`app/api/` routes** ‚Äî Replace or add API route handlers for any data the frontend needs to fetch client-side.
   - Every route must query Snowflake through `@/lib/snowflake` with real SQL ‚Äî no mocks. `query()` waits up to 10 minutes. For work that must outlive the HTTP request, use `submitDetached()` and `pollQuery()` (see the SDK README).
   - Always include `export const dynamic = "force-dynamic"`.
3. **`app/layout.tsx`** ‚Äî Update the page title and description to match the app.
4. **`app/globals.css`** ‚Äî Adjust the theme tokens to suit the app. Keep both the light and dark blocks.
5. **Client Components** ‚Äî Create as many `"use client"` components as needed. Place them in `app/` or `components/`.
   - Client components CANNOT import `@/lib/snowflake` directly. They must `fetch()` an API route.
6. **Additional libraries** ‚Äî If the app needs charting, UI components, or icons, add them to `package.json` under `dependencies`. Good defaults:
   - **Charts**: `recharts` (already installed), with `components/chart-utils.tsx` for `CHART_COLORS` / `CHART_THEME`, `getYAxisWidth` (prevents Y-axis label clipping) and `ChartTooltip` (readable on dark backgrounds).
   - **UI components**: shadcn/ui (`npx shadcn@latest add <component>`)
   - **Icons**: `lucide-react` (already installed)
   - **Date handling**: `date-fns`
7. **`public/icon.svg`** ‚Äî Replace the template/default SVG with a relevant custom app icon. This is required, not optional (see below).

### App icon requirement

Before finishing, update `public/icon.svg`. Do not leave the template/default icon in place.

- Generate a simple, original SVG icon that matches the app's domain, data, or primary workflow.
- Keep it self-contained in `public/icon.svg`; do not reference external fonts, images, or remote assets.
- Prefer readable shapes, restrained color, and a professional Snowflake Apps style over generic logos or decorative gradients.
- Verify `app/layout.tsx` still references `/icon.svg`, and that `app.yml` points at `public/icon.svg` ‚Äî as `profile.icon` alongside a `snowflake.yml`, or as the top-level `icon` key in a `version: 2` manifest.

---

## Querying Snowflake

`snowflake` is a `SarClient` from `@snowflake/sar-sdk`. The SDK's README (`node_modules/@snowflake/sar-sdk/README.md`) is the reference for everything below; read it before using an API not shown here.

The template pins `@snowflake/sar-sdk` to `0.1.0`, the first release under npm's `latest` tag. Before 1.0, breaking changes bump the minor version; the exact pin keeps installs reproducible. Read the installed SDK README and changelog before upgrading.

`createSarClient` accepts no arguments (default connection), a provider from `createConnectionOptions()`, or `SarClientComponents` containing `queryClient`, `fetchClient`, and `secretsClient`. It does not accept a general options object. This template composes components so it can inject the configured driver and logger into `createConnectionManager(options, { driver, logger })` from `/connections`. Result and query-timeout settings belong on `createQueryClient(manager, settings)` from `/query`; HTTP settings belong on `createFetchClient(options, settings)` from `/http`. Secrets use `createSecretsClient()` from `/secrets`. SQL and HTTP share the same connection-options provider, including the development-only `callerAsOwner` setting.

- **`query(sql, options?)`** runs one statement and resolves to `{ rows, columns, queryId, rowCount }`. Rows are objects keyed by column name. In the default JSON format, NUMBER values are decimal strings and timestamps are strings, not `Date` objects. It waits up to 10 minutes by default (`waitTimeoutMs`).
- **`stream(sql, options?)`** returns an async iterable of rows for results too large to hold in memory.
- **`submitDetached()` / `pollQuery()`** run work that must outlive one HTTP request: the browser polls an API route until the result is ready. See "Detached queries across requests and instances" in the SDK README.
- **`withConnection(callback)`** gives raw driver access for transactions and multi-statement work.
- **`secrets`** reads Snowflake `SECRET` values (see **Secrets** below), and **`fetch(path, init?)`** makes authenticated calls to account REST APIs such as `/api/v2/...`.

Pass `{ warehouse }` and `{ binds }` on `query()` when a statement needs them. Errors are `SarError`s with a stable `code` (check with `isSarError` from `@snowflake/sar-sdk`). When Snowflake rejects a query, `details.errorCode` holds its numeric code (`002003` missing or unauthorized object, `003001` insufficient privileges, `000904` invalid identifier). Snowflake's own message can quote SQL literals, so the SDK keeps it out of `message` and `toJSON()`: `console.error(error)` prints it to the server log. Never send `cause` to the browser; map `errorCode` to a plain message instead (see Critical error handling below).

---

## Auth modes: owner's rights vs caller's rights

Both modes can be used in the same app. Use `snowflake.query(sql)` for data the service can always access, and `(await asCaller()).query(sql)` for data that must respect the calling user's permissions. In a route handler you can also pass the request's headers directly: `snowflake.asCaller({ headers: request.headers })`.

- **Owner's Rights**: queries run as the service identity. Use for shared/reference data that all users can see.
- **Caller's Rights**: queries run as the user who opened the app. Required for row-level security, column masking, or per-user data isolation. See [SPCS caller's rights docs](https://docs.snowflake.com/en/developer-guide/snowpark-container-services/tutorials/advanced/tutorial-7-callers-rights).

### Caller's rights needs no `app.yml` configuration

There is nothing to enable. Snowflake declares every App Runtime app caller's-rights-capable and injects the `sf-context-current-user-token` header on every ingress request. Do not add an `executeAsCaller` key to `app.yml` ‚Äî `run:` accepts only `command`, and unknown keys are silently ignored, so it looks applied while doing nothing.

Two things are on you:

1. **Use the caller view per query.** Owner's rights is the default for `snowflake.*`, so every query that must respect row access policies or masking must run on the view returned by `asCaller()`. Create the view inside the request that uses it; never store it across requests.
2. **Caller grants must exist on the app's owning role.** Without them, queries fail even though the calling user has access. See `references/permissions.md`.

If a caller's-rights query returns the wrong identity or no rows, see the troubleshooting section in `references/debugging.md`.

> **Local dev note:** Local requests have no platform caller token; a Workspaces preview can send one, but it does not behave as deployed app ingress does. `lib/snowflake.ts` sets `callerAsOwner` on `createConnectionOptions()` when `NODE_ENV` is `development` (`next dev`, including a workspace preview), so caller views use the developer's connection there. A deployed app runs `next start` and does not set it. Don't widen that condition.

---

## Code patterns

**Owner's Rights ‚Äî Server Component:**

```typescript
import { snowflake } from "@/lib/snowflake"
export const dynamic = "force-dynamic"

export default async function Page() {
  const { rows } = await snowflake.query("SELECT * FROM DB.SCHEMA.LOOKUP_TABLE")
  return <div>{/* render rows */}</div>
}
```

**Owner's Rights ‚Äî API route:**

```typescript
import { snowflake } from '@/lib/snowflake';
export const dynamic = 'force-dynamic';

export async function GET() {
  const { rows } = await snowflake.query('SELECT ...');
  return Response.json(rows);
}
```

**Caller's Rights ‚Äî Server Component:**

```typescript
import { asCaller } from "@/lib/snowflake"
export const dynamic = "force-dynamic"

export default async function Page() {
  const { rows } = await (await asCaller()).query("SELECT * FROM DB.SCHEMA.SENSITIVE_TABLE")
  return <div>{/* render rows */}</div>
}
```

**Caller's Rights ‚Äî API route:**

```typescript
import { snowflake } from '@/lib/snowflake';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { rows } = await snowflake.asCaller({ headers: request.headers }).query('SELECT ...');
  return Response.json(rows);
}
```

**Bind parameters (always use for user-supplied values ‚Äî prevents SQL injection):**

```typescript
import { snowflake } from '@/lib/snowflake';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id');
  // Use `?` placeholders and pass values via `binds` ‚Äî never string-concatenate input into SQL.
  const { rows } = await snowflake.query('SELECT * FROM DB.SCHEMA.ORDERS WHERE id = ?', {
    binds: [id],
  });
  return Response.json(rows);
}
```

**Work that outlives the request** uses `submitDetached()` on the first request and `pollQuery()` on later ones. Read "Detached queries across requests and instances" in the SDK README before writing that route. `query()` already waits up to 10 minutes, so a slow statement that finishes inside one request does not need a second helper.

**Client component consuming an API route (same for both auth modes):**

```typescript
"use client"
import { useEffect, useState } from "react"

export function DataTable() {
  const [data, setData] = useState([])
  useEffect(() => {
    fetch("/api/data").then(r => r.json()).then(setData)
  }, [])
  return <table>{/* render data */}</table>
}
```

**Critical error handling:**

```typescript
import { isSarError } from "@snowflake/sar-sdk"

try {
   ...
} catch (e) {
  // The full error, including Snowflake's message, goes to the server log only.
  console.error(new Date().toISOString(), "[useful message]", e)
  const code = isSarError(e) ? e.details.errorCode : undefined
  const message =
    code === "002003" ? "That object does not exist or you cannot see it." :
    code === "003001" ? "Your role does not have access to that." :
    "The query failed. Check the server log for details."
  return Response.json({ error: message, code }, { status: 500 })
}
```

---

## Designing the app

**Before you design the UI, load the `snowflake-apps` skill's `references/design.md`** and follow it: write the design brief, build to it, then review screenshots. The app should look stunning and purpose-built. It does not need to look like Snowflake, like the welcome page, or like any other app made from this template. This section covers only the code-level pieces.

### Palette, type and atmosphere

- **Palette:** `app/globals.css` defines every color as a CSS variable, with a light block (`:root`) and a dark block (`.dark`). The values shipped are a neutral starting point: **replace them with the app's own palette** in both blocks. Components, focus rings and charts follow the variables, so use tokens (`bg-card`, `text-muted-foreground`, `border`, `bg-chart-2`...) rather than hard-coded colors. Set `DEFAULT_THEME` in `lib/constants.ts` to the app's designed default (`'light'`, `'dark'` or `'system'`); viewers can still switch with the toggle. If the app has only one theme, set it and drop the toggle.
- **Fonts:** the template uses system font stacks. Choose fonts that fit the app's direction:
  1. `npm install @fontsource-variable/<font>` (for example `@fontsource-variable/fraunces`) and `import '@fontsource-variable/<font>'` in `app/layout.tsx`. The CSS family name is the font's name plus `Variable`, for example `'Fraunces Variable'`.
  2. In `app/globals.css`, point `--font-sans` / `--font-mono` in the `@theme inline` block at the new families (add a `--font-display` if you use a display face).
  3. Do not use `next/font/google`: it downloads at build time, and the build may have no internet access. In a Snowsight workspace, a new dependency also needs the `install` phase described in the `sar-actions-workspaces` skill.
- **Atmosphere:** plain CSS is enough: a tinted or dark panel, `radial-gradient` dot or grid textures, a gradient behind the focal element. Keep it static and tied to the subject.

### Motion

- `animate-rise` (fade and rise in) and `animate-grow-x` (grow from the left edge; set `origin-right` to grow from the right) are defined in `app/globals.css`. Stagger them with `style={{ animationDelay: '120ms' }}`. Both switch off under `prefers-reduced-motion`.
- `components/count-up.tsx` exports `CountUp`, which counts a number up once on load (`<CountUp value={n} format={formatBytes} />`). It is safe under React's development double effects.
- `tw-animate-css` provides `animate-in fade-in slide-in-from-bottom-2` and friends.
- **Turn off Recharts' own draw animation** (`isAnimationActive={false}`) and animate the section instead: Recharts restarts its animation on every resize, which can leave a chart blank.

### Charts

`recharts` is installed. `components/chart-utils.tsx` provides `CHART_COLORS` / `CHART_THEME` (from the `--chart-*` tokens), `niceTicks` (round ticks fitted to the data, so trends are visible), `formatTick`, `getYAxisWidth` and `ChartTooltip`. Style charts to the app's palette: gradient fills via `<defs><linearGradient>`, minimal gridlines, a custom tooltip. Choose the chart form that answers the question; a hand-built SVG or CSS chart (a share bar, a diverging bar, a heat strip) is often better than a default Recharts bar chart. For hand-built SVG, draw at the measured container width (a `ResizeObserver` with a callback ref) rather than scaling a fixed `viewBox`, which shrinks text to unreadable sizes on mobile. Keep axis labels inside the chart's own column so they never collide with neighbouring text.

### Every app must

- show a loading state, an empty state for zero rows, and an error state for failed queries on every piece of data;
- right-align number columns with tabular figures (`numeric` on `TableHead`/`TableCell`);
- page, limit or virtualize long lists: a first page of 10 to 50 rows with a way to see more, not hundreds at once;
- work at 390px wide with no sideways page scroll: give grid and flex children `min-w-0` (including wrapper divs that only exist for an animation delay), use `truncate` or `break-all` on long text (a long identifier in a sentence overflows too), keep wide tables inside `<Table>` (its wrapper scrolls), and drop or stack secondary columns on small screens;
- meet contrast (body text at least 4.5:1 against its background) and keep visible focus states, whatever the palette.

### Screenshot recipe

`references/design.md` requires reviewing screenshots before you finish. With the dev server running, run `scripts/screenshot.py` from the project root (the folder with `app.yml`). It captures desktop and mobile, in light and dark, once the data has loaded, and prints where it saved them:

```
uv run --with playwright python scripts/screenshot.py http://localhost:3000/
```

If Chromium is missing, run `uv run --with playwright playwright install chromium` once.

---

## Local development

> **In a Snowsight workspace, click **Preview** (or ask CoCo to open it via `sar_action open_preview`) ‚Äî the commands below are for CoCo CLI / Desktop only.** The Snowsight workspace filesystem is a stage mount, so running `npm install` / `npm run dev` from the workspace shell will hang or silently fail. See the `sar-actions-workspaces` skill for the workspace flow.

```bash
npm install
npm run dev
```

The app reads credentials through `fromDefault()`: the mounted platform token when deployed, otherwise the default [Snowflake CLI](https://docs.snowflake.com/en/developer-guide/snowflake-cli/connecting/specify-credentials) profile. Locally the SDK honors `SNOWFLAKE_HOME` for the configuration directory, reads `config.toml` and `connections.toml`, and selects `default_connection_name` or the profile named `default`.

The SDK does not inherit another tool's active connection or apply connection environment-variable overrides. To use a named profile, explicitly replace `fromDefault()` in `lib/snowflake.ts` with `fromToml({ name: 'myconn' })` from `@snowflake/sar-sdk/auth` for local development, retaining `fromDefault()` for deployed credentials. For another source, pass driver connection options you construct to `createConnectionOptions()`; keep credentials in server-side credential storage, not source code.

The app runs at `http://localhost:<port>` (read the actual port from the dev-server output ‚Äî Next.js auto-increments away from 3000 when busy). On first API request, the browser opens for Snowflake SSO authentication.

Start the dev server **in the background** ‚Äî it's a long-running process.

### Two valid local-preview commands, one anti-pattern

| Command                              | When to use                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev` (`next dev`)           | Iterative development with hot reload. Default choice for code changes.                                                         |
| `npm run start` (`next start`)       | Production-mode preview before deploy ‚Äî useful when you want to test against the same code path Next.js will run in production. |
| ‚ùå `node .next/standalone/server.js` | **Never use this for local preview.**                                                                                           |

**Why `node .next/standalone/server.js` is wrong locally:** The standalone server is a deployment artifact for the Snowflake App Runtime container image ‚Äî it serves _only_ the minimum needed at runtime and does **not** serve `.next/static` or `/public`. Symptoms when you run it locally: pages render unstyled, all `/_next/static/chunks/*.js|*.css` return 404, client components never hydrate so the UI stays on "Loading‚Ä¶". Reserve the standalone server for deploy verification, not iteration.

### Dev-server output signatures to watch for

`next dev` prints compile and request problems to the shell it runs in. After it starts, and after each edit that triggers a recompile, read that output and act on these signatures:

| Signature in the output                       | What it means                                                  | Where to look                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Failed to compile`                           | TypeScript/JSX build error ‚Äî the page won't render until fixed | The file + line in the block right below it                                                                 |
| `Module not found: Can't resolve '‚Ä¶'`         | Bad import path or a missing dependency                        | Fix the import, or add the package to `package.json` and re-`npm install`                                   |
| `Type error:` / `TS####:`                     | TypeScript type error                                          | The cited file:line                                                                                         |
| Lines beginning `   at`                       | A runtime stack trace ‚Äî read upward past the framework frames  | The first frame pointing into `app/`, `components/`, or `lib/`                                              |
| `GET /‚Ä¶ 500` (or a `500` on an `/api/*` line) | A server-side crash in a route/page                            | The `[snowflake]` / `console.error` lines just above it ‚Äî usually auth, a missing grant, or wrong warehouse |
| `‚®Ø` prefix                                    | Next.js error marker for the line that follows                 | The message after the marker                                                                                |

Distinguish these from benign noise that resolves on its own: `‚úì Compiled`, hot-reload / Fast Refresh notices, and the one-time SSO browser prompt on the first Snowflake query are **not** failures. A `500` seen while you're mid-edit may clear once the recompile finishes ‚Äî confirm it persists before chasing it.

### Verify before declaring success

> **In a Snowsight workspace, verify with `sar_action open_preview` + `get_preview_logs` instead** ‚Äî see the `sar-actions-workspaces` skill. The curl checks below rely on `localhost` and apply to CoCo CLI / Desktop local dev only.

After starting a local preview (either `npm run dev` or `npm run start`), run all three checks and confirm they pass before reporting back to the user:

```bash
# 1. Homepage returns 200 with non-empty body
curl -fsS http://localhost:<port>/ | head -c 200

# 2. At least one /api/* route returns 200 with JSON
curl -fsS http://localhost:<port>/api/<your-route>

# 3. Static chunks resolve (catches the standalone-server / re-rooted-workspace bugs)
curl -fsS -o /dev/null -w "%{http_code}\n" http://localhost:<port>/_next/static/chunks/<any-chunk>.js
```

If any check fails ‚Äî particularly chunks 404'ing ‚Äî diagnose before telling the user the app is up. Common causes:

- **404 on `/_next/static/chunks/*`**: you ran the standalone server (use `next dev` / `next start` instead) **or** `next.config.mjs` lost its `turbopack.root` / `outputFileTracingRoot` pin and Turbopack re-rooted to a parent directory with a stray lockfile. Re-pin and rebuild.
- **404 on `/`**: same re-root cause (chunk URLs end up under `/<app-dir>/app/...`).
- **API route returns 500**: look at the dev-server output for the specific Snowflake error ‚Äî typically auth, missing grant, or wrong warehouse.

---

## Testing

The template ships with [Vitest](https://vitest.dev/) pre-wired and working example tests in `__tests__/` ‚Äî extend these rather than introducing a different test runner.

| File                              | What it covers                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `vitest.config.ts`                | Node environment, `@` path alias                                                                                          |
| `__tests__/lib/snowflake.test.ts` | Unit tests for `lib/snowflake.ts`: one shared client created on first use, and `asCaller()` scoped to the request headers |
| `__tests__/api/query.test.ts`     | Route-handler tests that mock `snowflake` and `asCaller` and assert on the `Response` shape                               |
| `__tests__/status.test.ts`        | Checks that `app/status` answers `200` without importing the Snowflake client                                             |
| `__tests__/lib/format.test.ts`    | Unit tests for the formatters                                                                                             |

```bash
npm test   # vitest run
```

**Caller's rights is on under Vitest.** `callersRightsActive()` is true whenever `NODE_ENV` is not `development`, and Vitest sets `test`, so `withCaller()` calls `asCaller()`. A route test must mock `asCaller` to resolve a client (`asCaller: vi.fn(async () => ({ query: callerQuery }))`), as `query.test.ts` does; `asCaller: vi.fn()` alone crashes. To test error mapping, throw a real SDK error: `new SarError("QUERY_FAILED", "failed", { errorCode: "002003" })` (import `SarError` from `@snowflake/sar-sdk`).

**Pattern: mock `lib/snowflake`, test everything around it.** Don't hit real Snowflake in unit tests. Mock the `snowflake` client exported by `lib/snowflake` (for example `vi.mock("../../lib/snowflake", () => ({ snowflake: { query: vi.fn() }, asCaller: vi.fn() }))`, resolving `{ rows: [...] }`) and assert on route logic, response shape, and error handling, following `query.test.ts`. This keeps tests fast and deterministic.

**Code coverage** is standard Vitest, not a Snowflake-specific feature ‚Äî add `@vitest/coverage-v8` and a `coverage` block to `vitest.config.ts` if the project needs it; nothing here configures thresholds for you.

**Integration tests against real Snowflake data** run the same way local dev does: `npm run dev` / `npm run start` already authenticate through the developer's `snow` CLI connection (see Local development above), so integration-style tests can call the running app's routes and hit real tables. For a staged environment, declare `dev`/`stage`/`prod` `targets` in `app.yml` (see `references/manifests.md`) and run integration tests against the `dev`/`stage` URL before promoting to `prod`.

**Pre-deploy sanity checks** (manifest and bundle correctness, not app logic) don't require a deploy:

```bash
snow app validate   # confirms the target database/schema resolve and the project can be bundled
snow app bundle     # copies resolved artifacts to ./output/bundle so you can inspect what would be uploaded
```

**CI/CD**: `snow app deploy` is a standard CLI command callable from any pipeline. The common pattern is `npm ci && npm test` (plus `snow app validate`) as a gate before `snow app deploy --target <name>`, authenticating via OIDC (workload identity federation) rather than long-lived credentials. Don't hand-write this: use the `ci-cd` skill for the full setup on GitHub Actions, GitLab CI, or Azure DevOps ‚Äî service user, network policy, secrets, checkpoints, and verification. It detects this as a Snowflake App Runtime project and pulls the deploy-step content (which `snow app deploy` phase/target to run) from `references/cicd.md`.

---

## API route pitfalls

### History table functions and columns

- `INFORMATION_SCHEMA.QUERY_HISTORY*` and `TASK_HISTORY()` reject a start time of exactly 7 days ago (error 001426): stay a few minutes inside the limit (for example `DATEADD('hour', -167, CURRENT_TIMESTAMP())`). They also lack some columns `ACCOUNT_USAGE` views have.
- `ACCOUNT_USAGE` days are UTC and the current day is partial: leave it out of daily comparisons, or label it.
- `ERROR_MESSAGE` columns in history views can quote SQL and literals, just like `SarError` causes. Group by `ERROR_CODE` and show your own labels rather than raw messages.
- Some "flag" columns are strings, not booleans: `LOGIN_HISTORY.IS_SUCCESS` is `'YES'` / `'NO'`.

### Slow queries: load sections independently

`SNOWFLAKE.ACCOUNT_USAGE` views and account-wide `INFORMATION_SCHEMA` table functions (such as `TASK_HISTORY()`) can take from several seconds to minutes, and `ACCOUNT_USAGE` data lags by up to a few hours. Give each slow piece of data its own API route and its own loading state, so the fast parts of the page render first. When several sections read the same slow table function, one scan that returns tagged rows (`UNION ALL` of aggregates, each with a section label) is faster than one query per section. Aggregate and limit in SQL so responses stay small. If you cache a result on the server, key the cache by viewer (role and user) under caller's rights, and drop or refresh anything time-sensitive (an "up next" list) before it goes stale. Tell the viewer how fresh the data is.

### OBJECT, ARRAY and MAP columns need `format: "native"` or a VARIANT cast

The default JSON result format rejects OBJECT, ARRAY and MAP columns with `RESULT_CONVERSION_UNSUPPORTED`. That includes `DESCRIBE TABLE` output and `SELECT *` on any table that has such a column. Cast the column to VARIANT (`col::VARIANT`) to get its exact JSON text, or pass `{ format: "native" }` to `query()` for the driver's own conversion. When you don't know the columns in advance (a table browser, `SELECT *`), use `format: "native"`.

### Route files can only export route handlers

`app/api/**/route.ts` may export only `GET`, `POST` and the other handlers plus route config such as `dynamic`. Exporting anything else (a SQL constant, a helper) fails the build. Put SQL and helpers in `lib/` and import them.

### Result values are JSON-safe strings by default

`snowflake.query()` uses the SDK's default JSON format. NUMBER values are decimal strings, and `TIMESTAMP_*` values are strings such as `2026-06-03T09:14:52.000000000`, not JavaScript `Date` objects. `lib/format.ts` accepts both numbers and numeric strings. Convert a NUMBER to a number only when it is exactly representable; a value such as `9007199254740993` must stay a string. The SDK README's "Queries and Ownership" section lists every type.

`String(date)` on a real `Date` (only if you opt into `format: "native"`) produces locale text like `"Tue Jun 03 2026 09:14:52 GMT+0000 (UTC)"`, which breaks `.slice(0, 10)` and chronological sorts. This template does not use native format. If a route does, convert with `date.toISOString()` before putting the value in a response.

---

## Secrets

How this template reads sensitive values (API keys, username/password credentials, OAuth2 tokens) at runtime, both locally and in SPCS.

### Golden rule

**Always read secrets through `snowflake.secrets` from `@/lib/snowflake`.** Do NOT:

- Read `process.env.SNOWFLAKE_SECRET_*` directly ‚Äî `snowflake.secrets` prefers the mounted secret file in SPCS and only falls back to the env var for local dev; reading the env var yourself skips the mounted file.
- Query the `SECRET` object at runtime (e.g. `SYSTEM$GET_SECRET`, `SELECT ... FROM SECRET`) ‚Äî this is insecure and not supported in app code.

`snowflake.secrets` already abstracts the local-dev vs SPCS difference, so the same app code works in both environments. Call it only in server code (Server Components or API route handlers) ‚Äî never expose a secret value to a client component or include it in a response sent to the browser. Every method is async.

### API

```typescript
import { snowflake } from '@/lib/snowflake';

const apiKey = await snowflake.secrets.getString('API_KEY'); // => string
const { username, password } = await snowflake.secrets.getPassword('DB_CREDS'); // => { username, password }
const token = await snowflake.secrets.getAccessToken('MY_OAUTH'); // => string
```

### Supported secret types

| Method           | Snowflake `SECRET` type | Returns                           | Mounted file(s) in SPCS                                | Env-var fallback (local dev)                                                              |
| ---------------- | ----------------------- | --------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `getString`      | `GENERIC_STRING`        | `Promise<string>`                 | `/secrets/<name>/secret_string`                        | `SNOWFLAKE_SECRET_<NAME>_SECRET_STRING`                                                   |
| `getPassword`    | `PASSWORD`              | `Promise<{ username, password }>` | `/secrets/<name>/username`, `/secrets/<name>/password` | `SNOWFLAKE_SECRET_<NAME>_USERNAME`, `SNOWFLAKE_SECRET_<NAME>_PASSWORD`                    |
| `getAccessToken` | `OAUTH2`                | `Promise<string>`                 | `/secrets/<name>/access_token` (auto-rotated)          | client-credentials refresh flow (see [Local development setup](#local-development-setup)) |

OAuth tokens expire in minutes. In SPCS `getAccessToken` reads the auto-rotated mounted token fresh on every call. Locally it mints and refreshes tokens via the OAuth2 client-credentials grant (cached in memory, refreshed just before expiry). An empty mounted file fails closed and does not fall back to a stale env var.

### Resolution order

For string and password secrets, `snowflake.secrets`:

1. Reads the **mounted file** `/secrets/<name>/<field>` (present in SPCS). `<name>` matches the `secrets[].name` in `app.yml`.
2. If the file is absent (e.g. local dev), falls back to the **env var** `SNOWFLAKE_SECRET_<NAME>_<FIELD>` (upper-cased).
3. If neither is available, throws a `SarError`.

The env-var name is always upper-cased, so `getString("api_key")` and `getString("API_KEY")` resolve to the same fallback env var. Username and password must come from the same source.

### Required: declare the secret in `app.yml`

For a secret to be mounted in SPCS, it MUST be listed under `secrets:` in `app.yml`. Each entry maps a logical name (used in `snowflake.secrets`) to a fully-qualified Snowflake `SECRET` object.

> **CRITICAL ‚Äî `secrets:` is a TOP-LEVEL key.** It is a sibling of `install:` and `run:` ‚Äî at column 0. **Do NOT nest it under `run:`** (next to `command:`). A `secrets:` block placed under `run:` is ignored and the secret will not be mounted in SPCS. The same applies to the top-level `environment_variables:` block. This placement is identical in both manifest layouts.

Here is a complete `app.yml` showing the correct placement (note `secrets:` and `environment_variables:` are at the same indentation level as `install:`/`run:`):

```yaml
install:
  commands:
    - ['npm', 'ci', '--include=dev']

run:
  command: ['node', '.next/standalone/server.js']

profile: # ‚Üê build-only manifest (paired with snowflake.yml);
  label: 'My App' #   in a `version: 2` manifest these are top-level
  description: '...' #   `label:` / `description:` / `icon:` keys instead

secrets: # ‚Üê top-level, NOT under run:
  - name: SOME_API_KEY
    secret: DB.SCHEMA.API_KEY
  - name: SOME_USER_PASS
    secret: DB.SCHEMA.API_KEY_2

environment_variables: # ‚Üê also top-level (non-secret config)
  - name: SOME_ENV_TEST
    value: 'PIZZA'
  - name: LOG_LEVEL
    value: 'INFO'
```

- `name`: the logical name passed to `snowflake.secrets` (e.g. `snowflake.secrets.getString("SOME_API_KEY")`) and the directory name under `/secrets/`.
- `secret`: the fully-qualified name of an existing Snowflake `SECRET` object. In a `version: 2` manifest a bare name is also accepted and is qualified with the app's database and schema.
- Non-secret configuration goes under `environment_variables:` (plain `name`/`value` pairs), not `secrets:`.

If a secret is used in code but missing from `app.yml`, the app will work locally (if the fallback env var is set) but fail in SPCS. Always keep `app.yml` `secrets:` in sync with the `snowflake.secrets` calls in the code. In a `version: 2` manifest this cuts both ways: the deploy is declarative, so removing a secret from the manifest also unmounts it from the running service on the next deploy.

For the full list of accepted `app.yml` keys, see `references/debugging.md` (build-only manifest) and `references/manifests.md` (`version: 2` manifest).

### Local development setup

In SPCS the runtime mounts each secret as files under `/secrets/<name>/`. Locally there are no mounted files, so provide the fallback env vars yourself, typically in `.env.local` (already git-ignored):

```bash
# GENERIC_STRING
SNOWFLAKE_SECRET_SOME_API_KEY_SECRET_STRING=sk-local-dev-key

# PASSWORD
SNOWFLAKE_SECRET_SOME_USER_PASS_USERNAME=local_user
SNOWFLAKE_SECRET_SOME_USER_PASS_PASSWORD=local_pass

# OAUTH2 ‚Äî client-credentials refresh flow (recommended; auto-refreshes before expiry)
SNOWFLAKE_SECRET_MY_OAUTH_OAUTH_TOKEN_URL=https://provider.example.com/oauth2/token
SNOWFLAKE_SECRET_MY_OAUTH_OAUTH_CLIENT_ID=local-client-id
SNOWFLAKE_SECRET_MY_OAUTH_OAUTH_CLIENT_SECRET=local-client-secret
SNOWFLAKE_SECRET_MY_OAUTH_OAUTH_SCOPE=api.read        # optional
# OAUTH2 ‚Äî OR a static short-lived token (no auto-refresh; expires):
# SNOWFLAKE_SECRET_MY_OAUTH_ACCESS_TOKEN=eyJhbGci...
```

### Secret scenarios

**1. Use secrets while creating a new app** ‚Äî Implement the reads with `snowflake.secrets`, declare every secret under `secrets:` in `app.yml`, and tell the user which `SECRET` objects must exist in their account (and to set the fallback env vars for `npm run dev`). The skill does not create the `SECRET` object itself ‚Äî see scenario 3.

**2. Read an existing secret in an existing app**

1. Confirm the secret name and type (`GENERIC_STRING`, `PASSWORD`, or `OAUTH2`).
2. Add the `snowflake.secrets.getString` / `getPassword` / `getAccessToken` call in the relevant server code and `await` it. If the code currently reads `process.env.SNOWFLAKE_SECRET_*` or queries the `SECRET` object directly, replace it with `snowflake.secrets`.
3. Ensure the secret is declared under `secrets:` in `app.yml`.
4. Remind the user to set the matching fallback env var(s) for local dev.

**3. Create a new secret** ‚Äî **Delegate the creation of the `SECRET` object to Coco** (Cortex Code) ‚Äî do not author `CREATE SECRET` SQL as part of this skill. Once the secret exists in Snowflake, the **usage** in the app is this template's job:

1. Add it to `app.yml` under `secrets:` (`name` + fully-qualified `secret`).
2. Read it in code with `snowflake.secrets`.
3. Set the fallback env var(s) so it works under `npm run dev`.

---

## Add an MCP server (only when asked)

Serve the app's tools to agents such as the Cortex Code CLI at `/api/mcp`. Most apps do not need this, so the template does not ship the dependency; add it only when the user asks. `references/mcp.md` in the `snowflake-apps` skill is the contract (stateless, POST only, whose rights tools run with, how to connect); this section is the Next.js code.

1. Install the SDK and its schema library in this app:

   ```bash
   npm install @modelcontextprotocol/sdk zod
   ```

2. Add `app/api/mcp/route.ts`. Replace the example tool with tools that call the same `snowflake.query` queries the app's pages and routes already use, and `(await asCaller()).query` wherever those queries use caller's rights:

   ```typescript
   /**
    * MCP server for agents such as the Cortex Code CLI. Stateless: a new server and transport per
    * request, so it works across instances and restarts. The ingress has already signed the caller in.
    */
   import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
   import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
   import { z } from 'zod';
   import { snowflake } from '@/lib/snowflake';

   export const dynamic = 'force-dynamic';

   const MAX_ROWS = 200;

   function createServer(): McpServer {
     const server = new McpServer({ name: 'my-app', version: '1.0.0' });

     // Call the same helpers the app's pages and API routes use, so MCP and the UI agree.
     server.registerTool(
       'list_orders',
       {
         description:
           'Orders for one region, newest first. Returns ORDER_ID, ORDER_DATE (ISO date) and AMOUNT (USD).',
         inputSchema: {
           region: z.enum(['AMER', 'EMEA', 'APJ']).describe('Sales region'),
           limit: z.number().int().min(1).max(MAX_ROWS).default(50),
         },
       },
       async ({ region, limit }) => {
         try {
           const { rows } = await snowflake.query(
             'SELECT ORDER_ID, ORDER_DATE, AMOUNT FROM DB.SCHEMA.ORDERS WHERE REGION = ? ORDER BY ORDER_DATE DESC LIMIT ?',
             { binds: [region, limit] },
           );
           return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
         } catch (e) {
           console.error('[mcp] list_orders failed', e);
           return { content: [{ type: 'text', text: 'Query failed' }], isError: true };
         }
       },
     );

     return server;
   }

   async function handle(request: Request): Promise<Response> {
     const startedAt = Date.now();
     const server = createServer();
     const transport = new WebStandardStreamableHTTPServerTransport({
       sessionIdGenerator: undefined,
       enableJsonResponse: true,
     });
     await server.connect(transport);
     const response = await transport.handleRequest(request);
     console.log(`[mcp] ${request.method} status=${response.status} ms=${Date.now() - startedAt}`);
     return response;
   }

   // POST only. Next.js answers GET and DELETE with 405; in stateless mode the SDK would otherwise
   // hold a GET open as an empty event stream.
   export const POST = handle;
   ```

3. Test it as "Test it" in `references/mcp.md` describes, with the dev server running.

Each MCP request logs one `[mcp]` line, so the app's logs show what an agent called.

---

## Deploy

Deployment is driven by the `snowflake-apps` skill, not this template. It generates the deployment manifest via `snow app setup` ‚Äî either a `snowflake.yml` paired with this build-only `app.yml`, or a single `app.yml` with `version: 2` that absorbs both ‚Äî configures the app's display metadata, and runs `snow app deploy`. Once deployed, the app is reachable at its `.snowflakecomputing.app` endpoint URL.
*
Ä±éŸ 924aebf398823d582cb378f6cd86232c
‹
cedars_app/AGENTS.mdó# Snowflake App Runtime

This project deploys as an Application Service on Snowflake via `snow app deploy`.

Before you run, build, deploy, change, or operate this app, invoke the **snowflake-apps** skill with the `skill` tool. It says which commands to run and in what order.

## Key APPLICATION SERVICE Commands

| Command                                                                      | Description                            |
| ---------------------------------------------------------------------------- | -------------------------------------- |
| `DESCRIBE APPLICATION SERVICE <name>`                                        | View service details and configuration |
| `SHOW APPLICATION SERVICES`                                                  | List all deployed application services |
| `ALTER APPLICATION SERVICE <name> SUSPEND`                                   | Pause the service                      |
| `ALTER APPLICATION SERVICE <name> RESUME`                                    | Resume a suspended service             |
| `ALTER APPLICATION SERVICE <name> UPGRADE`                                   | Upgrade to a new version               |
| `CALL SYSTEM$GET_APPLICATION_SERVICE_LOGS('<database>.<schema>.<app_name>')` | Retrieve service logs                  |
| `GRANT USAGE ON APPLICATION SERVICE <name> TO ROLE <role>`                   | Grant access to roles                  |

## Key CLI Commands

- `snow app deploy` ‚Äî Deploy or update the application service
- `snow app events` ‚Äî Stream deployment events and logs
- `snow app open` ‚Äî Open the deployed app in your browser
- `snow app teardown --force` ‚Äî Remove the deployed service

## Project Structure

This Next.js project configures its build and runtime in `app.yml`. Where the _deployment_ configuration lives depends on the manifest layout: if `app.yml` has a top-level `version: 2` it holds both, and any `snowflake.yml` is ignored; otherwise `snowflake.yml` holds the deployment configuration and `app.yml` is build-only. The app runs on HTTPS and is accessible via the generated Application Service endpoint in Snowflake.

Note that a `version: 2` deploy applies the manifest declaratively, so `ALTER APPLICATION SERVICE ... SET` changes are reverted on the next deploy unless they are also in `app.yml`.

## Next Steps

For complete reference on building, developing, deploying, and operating Snowflake Apps, invoke the **snowflake-apps** skill.
*
∫ÇçŸ 45134323a56b89e72af4039b8b463ead
¿[
&References/CEDARS Rebuilt prototype.mdÈZPrototype on synthetic data. Not an official CPUC system. Rebuilt CEDARS ¬∑ December 2026

**CEDARS** California Energy Data and Reporting System *Rebuilt*

Viewing as

[Home](#home) [Business plans](#bplan) [TUAL](#tual) [Programs and Claims](#programs) [Evaluation](#eval) [CET sandbox](#cet) [Data Explorer](#data)

---

[AI Chats](#chats)

# Home

## Portfolio Pulse

Program year Program administrator

$241.6M

Total System Benefit

92% of target

$141.2M

Spending

80% of budget

$94.5M

Incentives

1.08

TRC

by quarter

1.71

PAC

130,389

Sites served

## Against plan

Bars

### TSB vs target

Stack

PG&E **97%** $65.7M / $67.9M

SCE **86%** $47.5M / $55.1M

SoCalGas **81%** $10.6M / $13.0M

SDG&E **97%** $62.9M / $65.0M

BayREN **86%** $16.5M / $19.2M

SoCalREN **87%** $7.6M / $8.8M

3C-REN **88%** $17.9M / $20.4M

MCE **93%** $13.0M / $14.1M

Residential Commercial Industrial Agricultural Public Target Expected by now

### Spending vs budget

Stack

PG&E **81%** $29.4M / $36.2M

SCE **78%** $20.1M / $25.9M

SoCalGas **73%** $12.5M / $17.1M

SDG&E **83%** $28.5M / $34.3M

BayREN **78%** $15.0M / $19.3M

SoCalREN **76%** $9.6M / $12.7M

3C-REN **81%** $15.2M / $18.8M

MCE **86%** $10.9M / $12.6M

Incentives Other program costs Budget Expected by now

## Measure mix

By

Heat pump space heating (MF) $26.4M

Heat pump water heater $23.0M

Commercial fryer $16.9M

Refrigerated case doors $14.6M

Attic insulation $12.6M

Heat pump space heating, gas to electric $9.1M

Residential heat pump HVAC $8.4M

Strategic energy management $8.4M

High-efficiency furnace $4.7M

Packaged rooftop unit $4.5M

Heat pump water heater, gas to electric $3.0M

Smart thermostat $2.5M

Incentives Other program costs

Top 12 of 19.

## Sites served

By

SCE Home Upgrade 15,138

SDG&E Home Upgrade 12,400

SCE Commercial Deemed Incentives 11,059

PG&E Home Upgrade 10,849

PG&E Commercial Deemed Incentives 10,535

SDG&E Commercial Deemed Incentives 10,141

3C-REN Home Upgrade 8,224

SDG&E Multifamily Equity Upgrades 8,013

BayREN Home Upgrade 6,287

BayREN Multifamily Equity Upgrades 6,206

SoCalREN Multifamily Equity Upgrades 4,875

MCE Multifamily Equity Upgrades 4,802

Top 12 of 24.

## Status Check

Done Upcoming

Apr Jul Oct Jan ‚Äô27 Apr Jul Oct Jan ‚Äô28

PY2028 TUAL ¬∑ Sep 1 ‚Äô27

PY2026 Q4 claims ¬∑ Mar 1 ‚Äô27

Today

## Evaluation Updates

99% PY2025 realization rate (TSB)

PY2024

PY2025

0.4 1.0 1.2

## CET

## Data Explorer

Business plan ¬∑ 8-year cycle

# Business plans

Build the 2028‚Äì2035 portfolio program by program. eTRM values fill in as you add measures, and the CET recalculates with every change.

Program administrator Version Draft

1. Draft Jun 15 ‚Äô26
2. File Feb 15 ‚Äô27
3. Decision Nov 15 ‚Äô27
4. Mid-cycle filing Mar 1 ‚Äô31
5. Mid-cycle decision Nov 15 ‚Äô31

Portfolio ¬∑ 2028‚Äì2031

**$55.3M** Budget **$113.8M** TSB **1.33** TRC **2.06** PAC **53** Net GWh / yr

### Programs

Upload a batch

One row per measure: Program, Measure ID, Climate zone, Building type, Quantity per year, Incentive per unit. eTRM fills what you leave out; new program names become new \_BP programs.

### Portfolio as built

Pick a program to add measures, or add a new one. Each bar updates as you build.

#### TRC by program

PG&E Commercial Deemed Incentives 1.74

PG&E Industrial Strategic Energy Mgmt 1.20

PG&E Home Upgrade 0.93 ‚ñæ

PG&E Ag Pumping Efficiency 0.90 ‚ñæ

#### Budget by program

PG&E Commercial Deemed Incentives $22.7M

PG&E Industrial Strategic Energy Mgmt $15.4M

PG&E Home Upgrade $14.6M

PG&E Ag Pumping Efficiency $2.7M

Incentives Administration Marketing and outreach Direct implementation EM&V

True-up advice letter

# TUAL

Set next year's budgets against what was authorized and what is being spent. Add programs with a \_TUAL suffix.

Program administrator TUAL for Open

$15.4M

Authorized for PY2027

$15.4M

Proposed budget

$5.0K

Under authorization

$1.4M

Projected unspent PY2026 (run rate)

1.32

Forecast TRC

**Quick adjustments**

### Budget against authorization

PG&E Home Upgrade **97%** $4.4M / $4.5M

PG&E Commercial Deemed Incentives **104%** $5.8M / $5.6M

PG&E Industrial Strategic Energy Mgmt **98%** $4.5M / $4.6M

PG&E Ag Pumping Efficiency **103%** $706.0K / $685.0K

Proposed Authorized

### Spending in PY2026

PG&E Home Upgrade **84%** $3.5M / $4.1M

PG&E Commercial Deemed Incentives **98%** $5.4M / $5.5M

PG&E Industrial Strategic Energy Mgmt **86%** $3.6M / $4.2M

PG&E Ag Pumping Efficiency **96%** $640.3K / $666.0K

Spent to date Projected rest of year Budget

### Programs

| Program | Authorized | PY2026 budget | PY2026 projected | Unspent | Proposed | Change | TRC |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PG&E Home Upgrade PGE_021 | $4.5M | $4.1M | $3.5M | $660.6K |  | ‚àí$158.0K | 0.91 |
| PG&E Commercial Deemed Incentives PGE_024 | $5.6M | $5.5M | $5.4M | $83.1K |  | +$235.0K | 1.75 |
| PG&E Industrial Strategic Energy Mgmt PGE_027 | $4.6M | $4.2M | $3.6M | $584.8K |  | ‚àí$103.0K | 1.24 |
| PG&E Ag Pumping Efficiency PGE_030 | $685.0K | $666.0K | $640.3K | $25.7K |  | +$21.0K | 0.76 |
| **Total** | **$15.4M** | **$14.5M** | **$13.2M** | **$1.4M** | **$15.4M** | **‚àí$5.0K** | **1.32** |

# Evaluation

Search Administrator Status [ ] Open for comment

| ID | Project | Administrator | Firm | Status | Deliverables | Ends |
| --- | --- | --- | --- | --- | --- | --- |
| EE-2026-006 | **Commercial HVAC market characterization** | SDG&E | Golden State Energy Research | Planning |  | Dec 31 ‚Äô27 |
| EE-2026-005 | **Gas water heating baseline study** | SoCalGas | Sierra Analytics | Active |  | Apr 30 ‚Äô27 |
| EE-2026-004 | **Contractor training market study** | SCE | Golden State Energy Research | Planning |  | Oct 31 ‚Äô27 |
| EE-2026-003 | **Home Upgrade process evaluation** | PG&E | Bayline Research | Active |  | Jun 30 ‚Äô27 |
| EE-2026-002 | **PY2026 fuel substitution heat pump evaluation** | CPUC | Redwood Metrics | Active |  | Dec 31 ‚Äô27 |
| EE-2026-001 | **PY2025 agricultural pumping impact evaluation** | CPUC | Sierra Analytics | Active |  | Feb 28 ‚Äô27 |
| EE-2025-005 | **Equity program participant study** | BayREN | Coastal Evaluation Group | Completed |  | Jun 30 ‚Äô26 |
| EE-2025-003 | **Industrial strategic energy management impact evaluation** | CPUC | Sierra Analytics | Completed |  | Oct 15 ‚Äô26 |
| EE-2025-002 | **PY2025 residential HVAC controls evaluation** | CPUC | Coastal Evaluation Group | Completed |  | Oct 12 ‚Äô26 |
| EE-2025-001 | **PY2025 commercial lighting impact evaluation** | CPUC | Bayline Research | Completed |  | Sep 30 ‚Äô26 |
| EE-2024-004 | **PY2024 portfolio impact evaluation** | CPUC | Redwood Metrics | Completed |  | Oct 31 ‚Äô25 |

11 of 11 projects Final Open for comment Draft Pending

# CET sandbox

[Try measures](#cet) [How measures deliver value](#story) [Under the hood](#hood)

Ad-hoc runs. Nothing here is filed.

‚úì Program

2 Claims

3 Review

4 Run

## 1. Program

Every claim belongs to a program, even here. Add what-if claims to a real program, sketch a hypothetical one, or use a shell just to see how measures perform.

Program

**PG&E Home Upgrade** PGE_021 Resource acquisition PG&E

| Program cost | Amount | Source |
| --- | --- | --- |
| AdminCostsOverheadAndGA | $235.2K | On record |
| AdminCostsOther | $192.4K | On record |
| MarketingOutreach | $97.2K | On record |
| DIActivity | $19.4K | On record |
| DIRebateAndInspection | $38.9K | On record |
| EMV | $77.7K | On record |

## 2. Claims

Seven fields are enough. Add more columns whenever you have them; your values always win over the lookup.

Program ID Date Measure ID Sector Climate zone Number of units Normalizing unit

Drop a CSV here, choose a file, or try a sample

Or paste CSV

## 3. Review assumptions and corrections

Load claims to see what the lookup filled in and what was corrected.

## 4. Run cost-effectiveness

Available once claims are loaded and reviewed.

Field reference: everything the CET uses, and where it comes from

| Field | Rule | Meaning | Source if you leave it out |
| --- | --- | --- | --- |
| `ClaimID` | Unique per row | Your ID for this claim line; links Claim and Measure tables | Derived |
| `PA` | Must be a CEDARS PA code | Who is filing | Derived |
| `PrgID` | Must exist in ProgramCost | Which program the measure belongs to | **Required** |
| `ClaimYearQuarter` | Format YYYYQn, e.g. 2025Q4 | When the measure was installed and paid | Derived |
| `MeasureID` | Persistent measure identifier | Which measure (deemed package or custom) | **Required** |
| `MeasDescription` | Free text | Plain description of the measure | eTRM lookup |
| `Sector` | Residential, Commercial, Industrial, Agricultural or Public | Customer sector served | **Required** |
| `MeasAppType` | e.g. NR, RET, AOE, ER, BRO | New, replace-on-burnout, retrofit, add-on, early replacement or behavioral | eTRM lookup |
| `E3ClimateZone` | CZ01 to CZ16 | Climate zone, used to pick avoided costs | **Required** |
| `E3TargetSector` | Res, Com, Ind, Ag | Sector used for avoided-cost and rate lookups | Derived |
| `E3MeaElecEndUseShape` | Must match a load shape | When during the year electricity is saved | eTRM lookup |
| `E3GasSavProfile` | Annual, Summer or Winter | When during the year gas is saved | eTRM lookup |
| `NumUnits` | Greater than 0 | How many units were installed | **Required** |
| `NormUnit` | e.g. each, ton, fixture | What one unit means | **Required** |
| `UnitkW1stBaseline` | Any number | Peak demand saved per unit | eTRM lookup |
| `UnitkWh1stBaseline` | Any number | Annual electricity saved per unit | eTRM lookup |
| `UnitTherm1stBaseline` | Any number | Annual gas saved per unit | eTRM lookup |
| `UnitMeaCost1stBaseline` | 0 or more | Incremental or installed cost per unit | eTRM lookup |
| `UnitEndUserRebate` | 0 or more | Incentive paid per unit | eTRM lookup |
| `NTGRkW` | 0 to 1 | Share of demand savings caused by the program | eTRM lookup |
| `NTGRkWh` | 0 to 1 | Share of electric savings caused by the program | eTRM lookup |
| `NTGRTherm` | 0 to 1 | Share of gas savings caused by the program | eTRM lookup |
| `NTGRCost` | 0 to 1 | Share of measure cost attributed to the program | eTRM lookup |
| `EUL_Yrs` | 1 to 40 | How many years savings last | eTRM lookup |
| `RealizationRatekWh` | 0 to 2 | Ex post adjustment to claimed savings | eTRM lookup |
| `InstallationRatekWh` | 0 to 1 | Share of units actually installed and operating | eTRM lookup |
| `IOU_AC_Territory` | PGE, SCE, SCG or SDGE | Whose avoided costs apply | Derived |

This tool shows the analysis pipeline following OpenBCA's structure.

# Results

Claims version Avoided costs Program administrator Segment Customer sector Quarter

## Outcomes by dimension

Group by Show

**Include** Click a value to filter it in or out. This applies to every chart on the page.

## Where the benefits come from

Lifecycle present value of avoided costs, grouped the same way as above.

## Where the costs go

TRC cost view: program costs plus net participant measure cost. Program costs are allocated to claims by incentive share.

## When the savings happen

Show for

Zoom

All programs, claims, costs and avoided-cost values here are synthetic and illustrative, and the eTRM lookup is simulated. Field names follow the public CEDARS CET specification (ProgramCost, Measure and Claim tables). Avoided cost components and 2026 changes follow the 2026 ACC documentation (v1b); the calculation layers follow Recurve's open-source OpenBCA. Calculations are simplified for demonstration.

PG&E\
Incentives: $21.9M (75%)*
æ åŸ 74cc04c2e268c2e2dc8bce0d75fb6cbc
K
	README.md# CEDARS_Prototype*
ü¬åŸ 04322f063af9f62cc47bf21c919ffdb7
˝
cedars_app/components.json≤{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "default",
  "rsc": true,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "app/globals.css",
    "baseColor": "slate",
    "cssVariables": true
  },
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils"
  }
}
*
∫ÇçŸ b0c3d9c94740b10a2d4a1c4826d385ea
ÑŸ
cedars_app/package-lock.json∂ÿ{
  "name": "snowflake-nextjs-app",
  "version": "0.1.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "snowflake-nextjs-app",
      "version": "0.1.0",
      "dependencies": {
        "@radix-ui/react-dialog": "^1.3.1",
        "@radix-ui/react-separator": "^1.2.0",
        "@radix-ui/react-slot": "^1.2.4",
        "@snowflake/sar-sdk": "0.1.0",
        "@tailwindcss/postcss": "^4.3.5",
        "@tanstack/react-query": "^5.108.4",
        "class-variance-authority": "^0.7.1",
        "clsx": "^2.1.1",
        "lucide-react": "^1.85.0",
        "next": "^16.4.6",
        "postcss": "^8.5.33",
        "react": "^19.3.1",
        "react-dom": "^19.3.1",
        "recharts": "^3.11.3",
        "snowflake-sdk": "^3.4.1",
        "tailwind-merge": "^3.7.2",
        "tailwindcss": "^4.3.4",
        "tw-animate-css": "^1.4.0"
      },
      "devDependencies": {
        "@types/node": "^26.6.11",
        "@types/react": "^19.3.3",
        "@types/react-dom": "^19.3.0",
        "typescript": "^7.0.2",
        "vitest": "^4.1.11"
      }
    },
    "node_modules/@alloc/quick-lru": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@alloc/quick-lru/-/quick-lru-5.2.0.tgz",
      "integrity": "sha512-UrcABB+4bUrFABwbluTIBErXwvbsU/V7TZWfmbgJfbkwiBuziS9gxdODUyuiecfdGQ85jglMW6juS3+z5TsKLw==",
      "license": "MIT",
      "engines": {
        "node": ">=10"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/@aws-crypto/crc32": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/crc32/-/crc32-5.2.0.tgz",
      "integrity": "sha512-nLbCWqQNgUiwwtFsen1AdzAtvuLRsQS8rYgMuxCrdKf9kOssamGLuPwyTY9wyYblNr9+1XM8v6zoDTPPSIeANg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/util": "^5.2.0",
        "@aws-sdk/types": "^3.222.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=16.0.0"
      }
    },
    "node_modules/@aws-crypto/crc32c": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/crc32c/-/crc32c-5.2.0.tgz",
      "integrity": "sha512-+iWb8qaHLYKrNvGRbiYRHSdKRWhto5XlZUEBwDjYNf+ly5SVYG6zEoYIdxvf5R3zyeP16w4PLBn3rH1xc74Rag==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/util": "^5.2.0",
        "@aws-sdk/types": "^3.222.0",
        "tslib": "^2.6.2"
      }
    },
    "node_modules/@aws-crypto/sha1-browser": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/sha1-browser/-/sha1-browser-5.2.0.tgz",
      "integrity": "sha512-OH6lveCFfcDjX4dbAvCFSYUjJZjDr/3XJ3xHtjn3Oj5b9RjojQo8npoLeA/bNwkOkrSQ0wgrHzXk4tDRxGKJeg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/supports-web-crypto": "^5.2.0",
        "@aws-crypto/util": "^5.2.0",
        "@aws-sdk/types": "^3.222.0",
        "@aws-sdk/util-locate-window": "^3.0.0",
        "@smithy/util-utf8": "^2.0.0",
        "tslib": "^2.6.2"
      }
    },
    "node_modules/@aws-crypto/sha256-browser": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/sha256-browser/-/sha256-browser-5.2.0.tgz",
      "integrity": "sha512-AXfN/lGotSQwu6HNcEsIASo7kWXZ5HYWvfOmSNKDsEqC4OashTp8alTmaz+F7TC2L083SFv5RdB+qU3Vs1kZqw==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha256-js": "^5.2.0",
        "@aws-crypto/supports-web-crypto": "^5.2.0",
        "@aws-crypto/util": "^5.2.0",
        "@aws-sdk/types": "^3.222.0",
        "@aws-sdk/util-locate-window": "^3.0.0",
        "@smithy/util-utf8": "^2.0.0",
        "tslib": "^2.6.2"
      }
    },
    "node_modules/@aws-crypto/sha256-js": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/sha256-js/-/sha256-js-5.2.0.tgz",
      "integrity": "sha512-FFQQyu7edu4ufvIZ+OadFpHHOt+eSTBaYaki44c+akjg7qZg9oOQeLlk77F6tSYqjDAFClrHJk9tMf0HdVyOvA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/util": "^5.2.0",
        "@aws-sdk/types": "^3.222.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=16.0.0"
      }
    },
    "node_modules/@aws-crypto/supports-web-crypto": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/supports-web-crypto/-/supports-web-crypto-5.2.0.tgz",
      "integrity": "sha512-iAvUotm021kM33eCdNfwIN//F77/IADDSs58i+MDaOqFrVjZo9bAal0NK7HurRuWLLpF1iLX7gbWrjHjeo+YFg==",
      "license": "Apache-2.0",
      "dependencies": {
        "tslib": "^2.6.2"
      }
    },
    "node_modules/@aws-crypto/util": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/@aws-crypto/util/-/util-5.2.0.tgz",
      "integrity": "sha512-4RkU9EsI6ZpBve5fseQlGNUWKMa1RLPQ1dnjnQoe07ldfIzcsGb5hC5W0Dm7u423KWzawlrpbjXBrXCEv9zazQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/types": "^3.222.0",
        "@smithy/util-utf8": "^2.0.0",
        "tslib": "^2.6.2"
      }
    },
    "node_modules/@aws-sdk/checksums": {
      "version": "3.1000.6",
      "resolved": "https://registry.npmjs.org/@aws-sdk/checksums/-/checksums-3.1000.6.tgz",
      "integrity": "sha512-RMCrCteiUwYTEv2G9zfP/BEuKHv57665vVieJyp9cf8VgilWxP/KrWVtMdfdDlIH8nFhvu3rIMc29z3ebGEZ1w==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/crc32": "5.2.0",
        "@aws-crypto/crc32c": "5.2.0",
        "@aws-crypto/util": "5.2.0",
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/client-s3": {
      "version": "3.1051.0",
      "resolved": "https://registry.npmjs.org/@aws-sdk/client-s3/-/client-s3-3.1051.0.tgz",
      "integrity": "sha512-0Yhq7AMw2te5YtxDHkm2KKpXF8IccOO4nmCsp12EzYB/e3IKQ73NHH4jA2ki8mQwvAQzFGB+1GoycT00U8sZCg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha1-browser": "5.2.0",
        "@aws-crypto/sha256-browser": "5.2.0",
        "@aws-crypto/sha256-js": "5.2.0",
        "@aws-sdk/core": "^3.974.12",
        "@aws-sdk/credential-provider-node": "^3.972.43",
        "@aws-sdk/middleware-bucket-endpoint": "^3.972.14",
        "@aws-sdk/middleware-expect-continue": "^3.972.12",
        "@aws-sdk/middleware-flexible-checksums": "^3.974.20",
        "@aws-sdk/middleware-location-constraint": "^3.972.10",
        "@aws-sdk/middleware-sdk-s3": "^3.972.41",
        "@aws-sdk/middleware-ssec": "^3.972.10",
        "@aws-sdk/signature-v4-multi-region": "^3.996.27",
        "@aws-sdk/types": "^3.973.8",
        "@smithy/core": "^3.24.2",
        "@smithy/fetch-http-handler": "^5.4.2",
        "@smithy/node-http-handler": "^4.7.2",
        "@smithy/types": "^4.14.1",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/client-sts": {
      "version": "3.1051.0",
      "resolved": "https://registry.npmjs.org/@aws-sdk/client-sts/-/client-sts-3.1051.0.tgz",
      "integrity": "sha512-7A3YcLSGNXqCMI4/W6NkMCgqDi0H+mER4d6wqGCk2PsgzpePgXzG2ufa4EAXFEH5qAhYft8PmAJZczhjhDmM2A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha256-browser": "5.2.0",
        "@aws-crypto/sha256-js": "5.2.0",
        "@aws-sdk/core": "^3.974.12",
        "@aws-sdk/credential-provider-node": "^3.972.43",
        "@aws-sdk/signature-v4-multi-region": "^3.996.27",
        "@aws-sdk/types": "^3.973.8",
        "@smithy/core": "^3.24.2",
        "@smithy/fetch-http-handler": "^5.4.2",
        "@smithy/node-http-handler": "^4.7.2",
        "@smithy/types": "^4.14.1",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/core": {
      "version": "3.974.21",
      "resolved": "https://registry.npmjs.org/@aws-sdk/core/-/core-3.974.21.tgz",
      "integrity": "sha512-P5JAHvn4dTi96UsAGS67LVOqqpUNNRhnfFXqzCYtdBIGZtqBue4CXvRr9YenOO7PALj/Pn8uuyw53FBCiCYw8w==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/types": "^3.973.13",
        "@aws-sdk/xml-builder": "^3.972.30",
        "@aws/lambda-invoke-store": "^0.2.2",
        "@smithy/core": "^3.24.6",
        "@smithy/signature-v4": "^5.4.6",
        "@smithy/types": "^4.14.3",
        "bowser": "^2.11.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-env": {
      "version": "3.972.47",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-env/-/credential-provider-env-3.972.47.tgz",
      "integrity": "sha512-3YoPwJczcc+MtX2xxXaYaOOWO6xKUJr1ZIIDIFuninr51BYONVVcF/CP8K2xfVRC/PztJjqKWxNGFH7BWQAw1Q==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-http": {
      "version": "3.972.49",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-http/-/credential-provider-http-3.972.49.tgz",
      "integrity": "sha512-2UtGUPy+x3lqyceHrtC1uEuVxBZbDalPF6KAFqBwYgm4edWdBrZKNnCqzDs7KynWUvEC6mrR+ojRk+ZgQz9C2w==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/fetch-http-handler": "^5.4.6",
        "@smithy/node-http-handler": "^4.7.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-ini": {
      "version": "3.972.54",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-ini/-/credential-provider-ini-3.972.54.tgz",
      "integrity": "sha512-Hx4gO4YRjFwitf3MVl3cDwYe1aryJthC4txVl9b+JAURovA50M2ywf9r8j1E/Q6SCTPT4qQpjOAbKYIC9CG+Vw==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/credential-provider-env": "^3.972.47",
        "@aws-sdk/credential-provider-http": "^3.972.49",
        "@aws-sdk/credential-provider-login": "^3.972.53",
        "@aws-sdk/credential-provider-process": "^3.972.47",
        "@aws-sdk/credential-provider-sso": "^3.972.53",
        "@aws-sdk/credential-provider-web-identity": "^3.972.53",
        "@aws-sdk/nested-clients": "^3.997.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/credential-provider-imds": "^4.3.7",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-login": {
      "version": "3.972.53",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-login/-/credential-provider-login-3.972.53.tgz",
      "integrity": "sha512-+71sluhkgPqdhbbD3UDwUpj24GCkng9HQx6z7qoBFb8dwkF4ktpOcVKDeHpgg8PvBgLYwAnUYLTEGRC/PniCiQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/nested-clients": "^3.997.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-node": {
      "version": "3.972.56",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-node/-/credential-provider-node-3.972.56.tgz",
      "integrity": "sha512-iI+4o0dvQQ4NHel4FMDiFy5q2gaU/ryLK3niOsoPccAt9WLFRkV4XTYPWRr9XvmBUqEzXG73S4p/8gm0Lu/W3A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/credential-provider-env": "^3.972.47",
        "@aws-sdk/credential-provider-http": "^3.972.49",
        "@aws-sdk/credential-provider-ini": "^3.972.54",
        "@aws-sdk/credential-provider-process": "^3.972.47",
        "@aws-sdk/credential-provider-sso": "^3.972.53",
        "@aws-sdk/credential-provider-web-identity": "^3.972.53",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/credential-provider-imds": "^4.3.7",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-process": {
      "version": "3.972.47",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-process/-/credential-provider-process-3.972.47.tgz",
      "integrity": "sha512-tAizPm9IFo/PHn06c+LQJlzfY2AGOlyF0CUljFejrU6LcZBjnk8pmbZK3/xoIDdnIzjEdbClfvY3mXfr818ZEg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-sso": {
      "version": "3.972.53",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-sso/-/credential-provider-sso-3.972.53.tgz",
      "integrity": "sha512-pUXE3fu4tfEDV8BksIgf4dXvuIH10FhwHMl/wu8rBD5T1sMpryQWFVitH3kdPS90wlgrGYJQ/meQTSPacyZfeg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/nested-clients": "^3.997.21",
        "@aws-sdk/token-providers": "3.1069.0",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/credential-provider-web-identity": {
      "version": "3.972.53",
      "resolved": "https://registry.npmjs.org/@aws-sdk/credential-provider-web-identity/-/credential-provider-web-identity-3.972.53.tgz",
      "integrity": "sha512-JmMGlhVvSj8uSG9CpeDkJAXT35H89tc6v84iMgEIE75q4yp1MKVVKvopv6Gg28HJIR7hMNkojRF8H2m5W44wyg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/nested-clients": "^3.997.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/ec2-metadata-service": {
      "version": "3.1051.0",
      "resolved": "https://registry.npmjs.org/@aws-sdk/ec2-metadata-service/-/ec2-metadata-service-3.1051.0.tgz",
      "integrity": "sha512-CnwWoHbbFXFyri9qwT6aD79v9b0tg6lGKUHdiqRTNyPLhjQHTJRsfDEkUP2oKewRAO+xrxr15nxjVAwEhudnKA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/types": "^3.973.8",
        "@smithy/core": "^3.24.2",
        "@smithy/node-http-handler": "^4.7.2",
        "@smithy/types": "^4.14.1",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-bucket-endpoint": {
      "version": "3.972.25",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-bucket-endpoint/-/middleware-bucket-endpoint-3.972.25.tgz",
      "integrity": "sha512-zcRjdhS46gQ+omEKod2Q83A+42dQlFgQP9GfsK2XcDCli8kzA3q1QH+hDpIZUDbKaXmkTSn0JG3WP5yds5j38g==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/middleware-sdk-s3": "^3.972.52",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-expect-continue": {
      "version": "3.972.21",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-expect-continue/-/middleware-expect-continue-3.972.21.tgz",
      "integrity": "sha512-LmmKxy26I++tBdJVTGnghGFff2xrv+vryfKfbxoRb1la50DY77N1ePclYdDat8/tO6nRXA2EFXUBjY72jfHEcw==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/middleware-sdk-s3": "^3.972.52",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-flexible-checksums": {
      "version": "3.974.31",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-flexible-checksums/-/middleware-flexible-checksums-3.974.31.tgz",
      "integrity": "sha512-Yzj6NRYVZdBaCp7o1BwHGyeDBfixdeToLIAMprshIITEdl9wKVSiidVOfeaiH8FyeC1hBmBfDZFvs/aH1Y3xpw==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/checksums": "^3.1000.6",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-location-constraint": {
      "version": "3.972.18",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-location-constraint/-/middleware-location-constraint-3.972.18.tgz",
      "integrity": "sha512-pnAGLICTuUV+79LC5rEtCapqSBzNU8LUMgNP5mdfFsfQXxDcwyTEP1mcVwz3id18QOcB6jSqHbqd0MJZodyN+A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/middleware-sdk-s3": "^3.972.52",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-sdk-s3": {
      "version": "3.972.52",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-sdk-s3/-/middleware-sdk-s3-3.972.52.tgz",
      "integrity": "sha512-rerjP08onRqkBh0AcCqip6GkKvESapmLoTgi1xysZ4C6a1xMrIMtTBcEbUb6EY71oeajnigeUD4KwZjtIO+aWQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/signature-v4-multi-region": "^3.996.35",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/middleware-ssec": {
      "version": "3.972.18",
      "resolved": "https://registry.npmjs.org/@aws-sdk/middleware-ssec/-/middleware-ssec-3.972.18.tgz",
      "integrity": "sha512-Emeqtr7HJbVmkcMeiz86nxVbekdEYRMKkKuYKqSSE3M5GMOkG1eKacgQn3LS/iZ3m0mzApGN/6LRnyomgHjpKA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/middleware-sdk-s3": "^3.972.52",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/nested-clients": {
      "version": "3.997.21",
      "resolved": "https://registry.npmjs.org/@aws-sdk/nested-clients/-/nested-clients-3.997.21.tgz",
      "integrity": "sha512-eC7Vl7Qom/BGhZjG9GEqPwdQ/fk45hg1t5LP4EUxG5d1fdshLbaxCiwh/tszUzDX/4mW40mu2QsbeJJRPBbqUw==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha256-browser": "5.2.0",
        "@aws-crypto/sha256-js": "5.2.0",
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/signature-v4-multi-region": "^3.996.35",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/fetch-http-handler": "^5.4.6",
        "@smithy/node-http-handler": "^4.7.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/signature-v4-multi-region": {
      "version": "3.996.35",
      "resolved": "https://registry.npmjs.org/@aws-sdk/signature-v4-multi-region/-/signature-v4-multi-region-3.996.35.tgz",
      "integrity": "sha512-6L/VWs+Wch2stHemCGTmUNqKLMzURxQDK5boNG3Jn3kAOp71meDUuS5sbObpEvFxHDq0uWeSLFDNSYsjNt+Dlg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/types": "^3.973.13",
        "@smithy/signature-v4": "^5.4.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/token-providers": {
      "version": "3.1069.0",
      "resolved": "https://registry.npmjs.org/@aws-sdk/token-providers/-/token-providers-3.1069.0.tgz",
      "integrity": "sha512-ks4X+kngC3PA5howV7Qu1TgG4bfC4jPykKdvw3nmBSXR9yZxRJouBholFSNQ5kY3L+Fgwyw+LCjzQmNi+KR91g==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-sdk/core": "^3.974.21",
        "@aws-sdk/nested-clients": "^3.997.21",
        "@aws-sdk/types": "^3.973.13",
        "@smithy/core": "^3.24.6",
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/types": {
      "version": "3.973.13",
      "resolved": "https://registry.npmjs.org/@aws-sdk/types/-/types-3.973.13.tgz",
      "integrity": "sha512-pEHZqRkAlHfnfAU9tK+WpKv/gBNjGJrHMgA3A0iYRGyswBS2t0pfez+lWlwktb3Bqa0ovh7w/QJTFwp3fDxLNg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/types": "^4.14.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/util-locate-window": {
      "version": "3.965.8",
      "resolved": "https://registry.npmjs.org/@aws-sdk/util-locate-window/-/util-locate-window-3.965.8.tgz",
      "integrity": "sha512-uUbMs1cBZPafD0ohUj6EwNf0fPZ534NvBxHox4hjX+0Rxq5paSYUem7+hi833pYrzrcnBATKIYpR02MDXT5M9g==",
      "license": "Apache-2.0",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/xml-builder": {
      "version": "3.972.30",
      "resolved": "https://registry.npmjs.org/@aws-sdk/xml-builder/-/xml-builder-3.972.30.tgz",
      "integrity": "sha512-StElZPEoBquWwNqw1AcfpzEyZqJvFxouG+mpDNYlcH6ZOrqd2CuIryv+8LV8gNHZUOyKyJF3Dq9vxaXEmDR9TQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/types": "^4.14.3",
        "fast-xml-parser": "5.7.3",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@aws-sdk/xml-builder/node_modules/fast-xml-parser": {
      "version": "5.7.3",
      "resolved": "https://registry.npmjs.org/fast-xml-parser/-/fast-xml-parser-5.7.3.tgz",
      "integrity": "sha512-C0AaNuC+mscy6vrAQKAc/rMq+zAPHodfHGZu4sGVehvAQt/JLG1O5zEcYcXSY5zSqr4YVgxsB+pHXTq0i7eDlg==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "@nodable/entities": "^2.1.0",
        "fast-xml-builder": "^1.1.7",
        "path-expression-matcher": "^1.5.0",
        "strnum": "^2.2.3"
      },
      "bin": {
        "fxparser": "src/cli/cli.js"
      }
    },
    "node_modules/@aws/lambda-invoke-store": {
      "version": "0.2.4",
      "resolved": "https://registry.npmjs.org/@aws/lambda-invoke-store/-/lambda-invoke-store-0.2.4.tgz",
      "integrity": "sha512-iY8yvjE0y651BixKNPgmv1WrQc+GZ142sb0z4gYnChDDY2YqI4P/jsSopBWrKfAt7LOJAkOXt7rC/hms+WclQQ==",
      "license": "Apache-2.0",
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@azure/abort-controller": {
      "version": "2.1.2",
      "resolved": "https://registry.npmjs.org/@azure/abort-controller/-/abort-controller-2.1.2.tgz",
      "integrity": "sha512-nBrLsEWm4J2u5LpAPjxADTlq3trDgVZZXHNKabeXZtpq3d3AbN/KGO82R87rdDz5/lYB024rtEf10/q0urNgsA==",
      "license": "MIT",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@azure/core-auth": {
      "version": "1.10.1",
      "resolved": "https://registry.npmjs.org/@azure/core-auth/-/core-auth-1.10.1.tgz",
      "integrity": "sha512-ykRMW8PjVAn+RS6ww5cmK9U2CyH9p4Q88YJwvUslfuMmN98w/2rdGRLPqJYObapBCdzBVeDgYWdJnFPFb7qzpg==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2",
        "@azure/core-util": "^1.13.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/core-client": {
      "version": "1.10.2",
      "resolved": "https://registry.npmjs.org/@azure/core-client/-/core-client-1.10.2.tgz",
      "integrity": "sha512-1D2LpsU7y9xrqKjdIbsB7PlrRePw0xsVV8p+AKTlzITrWmscajryfJCdDJB/oGwvDI5HmRo04eMMADB67uwAwQ==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2",
        "@azure/core-auth": "^1.10.0",
        "@azure/core-rest-pipeline": "^1.22.0",
        "@azure/core-tracing": "^1.3.0",
        "@azure/core-util": "^1.13.0",
        "@azure/logger": "^1.3.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/core-http-compat": {
      "version": "2.4.0",
      "resolved": "https://registry.npmjs.org/@azure/core-http-compat/-/core-http-compat-2.4.0.tgz",
      "integrity": "sha512-f1P96IB399YiN2ARYHP7EpZi3Bf3wH4SN2lGzrw7JVwm7bbsVYtf2iKSBwTywD2P62NOPZGHFSZi+6jjb75JuA==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2"
      },
      "engines": {
        "node": ">=20.0.0"
      },
      "peerDependencies": {
        "@azure/core-client": "^1.10.0",
        "@azure/core-rest-pipeline": "^1.22.0"
      }
    },
    "node_modules/@azure/core-lro": {
      "version": "2.7.2",
      "resolved": "https://registry.npmjs.org/@azure/core-lro/-/core-lro-2.7.2.tgz",
      "integrity": "sha512-0YIpccoX8m/k00O7mDDMdJpbr6mf1yWo2dfmxt5A8XVZVVMz2SSKaEbMCeJRvgQ0IaSlqhjT47p4hVIRRy90xw==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.0.0",
        "@azure/core-util": "^1.2.0",
        "@azure/logger": "^1.0.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@azure/core-paging": {
      "version": "1.6.2",
      "resolved": "https://registry.npmjs.org/@azure/core-paging/-/core-paging-1.6.2.tgz",
      "integrity": "sha512-YKWi9YuCU04B55h25cnOYZHxXYtEvQEbKST5vqRga7hWY9ydd3FZHdeQF8pyh+acWZvppw13M/LMGx0LABUVMA==",
      "license": "MIT",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@azure/core-rest-pipeline": {
      "version": "1.24.0",
      "resolved": "https://registry.npmjs.org/@azure/core-rest-pipeline/-/core-rest-pipeline-1.24.0.tgz",
      "integrity": "sha512-PpLsoDQ3AMmKZ0VU+0GrmqMxgp/sExjlVm4R+nLWngeoEGAzOIPVifaxKGU5gMv+nWELUoHfvrolWD+ZS/nFJg==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2",
        "@azure/core-auth": "^1.10.0",
        "@azure/core-tracing": "^1.3.0",
        "@azure/core-util": "^1.13.0",
        "@azure/logger": "^1.3.0",
        "@typespec/ts-http-runtime": "^0.3.4",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/core-tracing": {
      "version": "1.3.1",
      "resolved": "https://registry.npmjs.org/@azure/core-tracing/-/core-tracing-1.3.1.tgz",
      "integrity": "sha512-9MWKevR7Hz8kNzzPLfX4EAtGM2b8mr50HPDBvio96bURP/9C+HjdH3sBlLSNNrvRAr5/k/svoH457gB5IKpmwQ==",
      "license": "MIT",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/core-util": {
      "version": "1.13.1",
      "resolved": "https://registry.npmjs.org/@azure/core-util/-/core-util-1.13.1.tgz",
      "integrity": "sha512-XPArKLzsvl0Hf0CaGyKHUyVgF7oDnhKoP85Xv6M4StF/1AhfORhZudHtOyf2s+FcbuQ9dPRAjB8J2KvRRMUK2A==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2",
        "@typespec/ts-http-runtime": "^0.3.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/core-xml": {
      "version": "1.5.1",
      "resolved": "https://registry.npmjs.org/@azure/core-xml/-/core-xml-1.5.1.tgz",
      "integrity": "sha512-xcNRHqCoSp4AunOALEae6A8f3qATb83gSrm31Iqb01OzblvC3/W/bfXozcq78EzIdzZzuH1bZ2NvRR0TdX709w==",
      "license": "MIT",
      "dependencies": {
        "fast-xml-parser": "^5.5.9",
        "tslib": "^2.8.1"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/identity": {
      "version": "4.13.1",
      "resolved": "https://registry.npmjs.org/@azure/identity/-/identity-4.13.1.tgz",
      "integrity": "sha512-5C/2WD5Vb1lHnZS16dNQRPMjN6oV/Upba+C9nBIs15PmOi6A3ZGs4Lr2u60zw4S04gi+u3cEXiqTVP7M4Pz3kw==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.0.0",
        "@azure/core-auth": "^1.9.0",
        "@azure/core-client": "^1.9.2",
        "@azure/core-rest-pipeline": "^1.17.0",
        "@azure/core-tracing": "^1.0.0",
        "@azure/core-util": "^1.11.0",
        "@azure/logger": "^1.0.0",
        "@azure/msal-browser": "^5.5.0",
        "@azure/msal-node": "^5.1.0",
        "open": "^10.1.0",
        "tslib": "^2.2.0"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/identity/node_modules/open": {
      "version": "10.2.0",
      "resolved": "https://registry.npmjs.org/open/-/open-10.2.0.tgz",
      "integrity": "sha512-YgBpdJHPyQ2UE5x+hlSXcnejzAvD0b22U2OuAP+8OnlJT+PjWPxtgmGqKKc+RgTM63U9gN0YzrYc71R2WT/hTA==",
      "license": "MIT",
      "dependencies": {
        "default-browser": "^5.2.1",
        "define-lazy-prop": "^3.0.0",
        "is-inside-container": "^1.0.0",
        "wsl-utils": "^0.1.0"
      },
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/@azure/logger": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/@azure/logger/-/logger-1.3.0.tgz",
      "integrity": "sha512-fCqPIfOcLE+CGqGPd66c8bZpwAji98tZ4JI9i/mlTNTlsIWslCfpg48s/ypyLxZTump5sypjrKn2/kY7q8oAbA==",
      "license": "MIT",
      "dependencies": {
        "@typespec/ts-http-runtime": "^0.3.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@azure/msal-browser": {
      "version": "5.13.0",
      "resolved": "https://registry.npmjs.org/@azure/msal-browser/-/msal-browser-5.13.0.tgz",
      "integrity": "sha512-Ea23x0U8XNFY+qJ9T44zO2BbY+AHdb+WdjmYnx36OhJ/KO+PGU5pmsNHf1DCElYX+6wyVRJz1HFeCPC/cHbRug==",
      "license": "MIT",
      "dependencies": {
        "@azure/msal-common": "16.8.0"
      },
      "engines": {
        "node": ">=0.8.0"
      }
    },
    "node_modules/@azure/msal-common": {
      "version": "16.8.0",
      "resolved": "https://registry.npmjs.org/@azure/msal-common/-/msal-common-16.8.0.tgz",
      "integrity": "sha512-5S4RHOcInL2Nu2U217tDZbWGI6StMfcWCrA7TWvWdJmXQ+cYrrIqr84AsN62fGh2MDBysiBJPt6CfWceJfloEA==",
      "license": "MIT",
      "engines": {
        "node": ">=0.8.0"
      }
    },
    "node_modules/@azure/msal-node": {
      "version": "5.2.4",
      "resolved": "https://registry.npmjs.org/@azure/msal-node/-/msal-node-5.2.4.tgz",
      "integrity": "sha512-rpBUg9dA8UpC2WiFt3KeDKVQmmmVrfxdRnW+F1ebgou/jX/0tAvYuonaq5RUo8OaqzOrj4x/HaI8DmY56RXZ2Q==",
      "license": "MIT",
      "dependencies": {
        "@azure/msal-common": "16.8.0",
        "jsonwebtoken": "^9.0.0"
      },
      "engines": {
        "node": ">=20"
      }
    },
    "node_modules/@azure/storage-blob": {
      "version": "12.26.0",
      "resolved": "https://registry.npmjs.org/@azure/storage-blob/-/storage-blob-12.26.0.tgz",
      "integrity": "sha512-SriLPKezypIsiZ+TtlFfE46uuBIap2HeaQVS78e1P7rz5OSbq0rsd52WE1mC5f7vAeLiXqv7I7oRhL3WFZEw3Q==",
      "license": "MIT",
      "dependencies": {
        "@azure/abort-controller": "^2.1.2",
        "@azure/core-auth": "^1.4.0",
        "@azure/core-client": "^1.6.2",
        "@azure/core-http-compat": "^2.0.0",
        "@azure/core-lro": "^2.2.0",
        "@azure/core-paging": "^1.1.1",
        "@azure/core-rest-pipeline": "^1.10.1",
        "@azure/core-tracing": "^1.1.2",
        "@azure/core-util": "^1.6.1",
        "@azure/core-xml": "^1.4.3",
        "@azure/logger": "^1.0.0",
        "events": "^3.0.0",
        "tslib": "^2.2.0"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@colors/colors": {
      "version": "1.6.0",
      "resolved": "https://registry.npmjs.org/@colors/colors/-/colors-1.6.0.tgz",
      "integrity": "sha512-Ir+AOibqzrIsL6ajt3Rz3LskB7OiMVHqltZmspbW/TJuTVuyOMirVqAkjfY6JISiLHgyNqicAC8AyHHGzNd/dA==",
      "license": "MIT",
      "engines": {
        "node": ">=0.1.90"
      }
    },
    "node_modules/@dabh/diagnostics": {
      "version": "2.0.8",
      "resolved": "https://registry.npmjs.org/@dabh/diagnostics/-/diagnostics-2.0.8.tgz",
      "integrity": "sha512-R4MSXTVnuMzGD7bzHdW2ZhhdPC/igELENcq5IjEverBvq5hn1SXCWcsi6eSsdWP0/Ur+SItRRjAktmdoX/8R/Q==",
      "license": "MIT",
      "dependencies": {
        "@so-ric/colorspace": "^1.1.6",
        "enabled": "2.0.x",
        "kuler": "^2.0.0"
      }
    },
    "node_modules/@emnapi/runtime": {
      "version": "1.11.3",
      "resolved": "https://registry.npmjs.org/@emnapi/runtime/-/runtime-1.11.3.tgz",
      "integrity": "sha512-Xz4Tpyki7XyrpbUK1jR1AhdAdaXyhhY4lZ3neLodmhpuWfy2PAQN5B46sAiU4liOXGLkHypn/qU+jvfWSCYYLA==",
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "tslib": "^2.4.0"
      }
    },
    "node_modules/@img/colour": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/@img/colour/-/colour-1.1.0.tgz",
      "integrity": "sha512-Td76q7j57o/tLVdgS746cYARfSyxk8iEfRxewL9h4OMzYhbW4TAcppl0mT4eyqXddh6L/jwoM75mo7ixa/pCeQ==",
      "license": "MIT",
      "optional": true,
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@img/sharp-darwin-arm64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-darwin-arm64/-/sharp-darwin-arm64-0.35.5.tgz",
      "integrity": "sha512-QRUlFQ0WxvdWyqqG/WtI3iupfD5rBzmCHXSdPsY91sAtVtTo7Q4cb6zOccZ3gqEqkr0f1As1ehLqmEpDsRf+lg==",
      "cpu": [
        "arm64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-darwin-arm64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-darwin-x64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-darwin-x64/-/sharp-darwin-x64-0.35.5.tgz",
      "integrity": "sha512-+BR255RhDlpygUpOc/Jdt1nT6DQ3XG/ERo5wbcdOf5Q320dKtPCKPLR1LJs9VGXRaMa8l1uUa0tkCNOXiAxZUw==",
      "cpu": [
        "x64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-darwin-x64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-freebsd-wasm32": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-freebsd-wasm32/-/sharp-freebsd-wasm32-0.35.5.tgz",
      "integrity": "sha512-Y/z91nEZ4uIBX5X3nfTovjU9lHNKFYbL2lpHCLVNmXQK03VIZvXBBt0KxbPGp2SdGSF+2mQU4e+hQaWOt86iAw==",
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "dependencies": {
        "@img/sharp-wasm32": "0.35.5"
      },
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-darwin-arm64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-darwin-arm64/-/sharp-libvips-darwin-arm64-1.3.4.tgz",
      "integrity": "sha512-5R89nBYiRdUlSWJxPhO+GVtaXzXSxKnRu/xqMn3KTA3L9EB9Oy/P+Nn2f2vlhPuUdy/Zusb2DarbyTpGCfEDuw==",
      "cpu": [
        "arm64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "darwin"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-darwin-x64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-darwin-x64/-/sharp-libvips-darwin-x64-1.3.4.tgz",
      "integrity": "sha512-iR2OKH80yi0U+dUplyh3/xdpFvps6YkCwsXenIJxqxR1v9o+xtKTGbS9H7cps+2Vxjc8B1j96p75NmTGjIhtpQ==",
      "cpu": [
        "x64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "darwin"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-arm": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-arm/-/sharp-libvips-linux-arm-1.3.4.tgz",
      "integrity": "sha512-LmRtTsOHuvM2+wlO2Db37dx5MiZhB0FvSunciw48YjdOkZz9KAiRbm8ujeMOA1INqmei5NapFxYEK1D1ZSidmw==",
      "cpu": [
        "arm"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-arm64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-arm64/-/sharp-libvips-linux-arm64-1.3.4.tgz",
      "integrity": "sha512-Y3dgX/6lE2QhQb+Gxy0WZxfg9MEm/JBjamZpS2IklP7xIQoKN4hzAm7KcMVGtaVDt3neE9OKBC7vAfonA/Lr1A==",
      "cpu": [
        "arm64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-ppc64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-ppc64/-/sharp-libvips-linux-ppc64-1.3.4.tgz",
      "integrity": "sha512-Le6boB8Tai0Nis+gIxIpKx68UDVVIqdR8Tin5Yf1z2LJJQLDJvCDRqRu+jC2qCoD+eIomonmOwB4smBRxfVpYQ==",
      "cpu": [
        "ppc64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-riscv64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-riscv64/-/sharp-libvips-linux-riscv64-1.3.4.tgz",
      "integrity": "sha512-aHkkIEHPRdQEegJN20MLmGtxYD9R2wQr3Cwpddnu5+YKMt6Uzax7S9h5gpZTo8wyrGuZSlfQ63OevL5mTyOC7Q==",
      "cpu": [
        "riscv64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-s390x": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-s390x/-/sharp-libvips-linux-s390x-1.3.4.tgz",
      "integrity": "sha512-ra/mB6MikESDUO7Yg+Mi95bFBb9GsObURuhnOv3OqknjGe9sZrG8tCe9q0xSIGrtLgvgw0gKnFWcK4blSgQOuQ==",
      "cpu": [
        "s390x"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linux-x64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linux-x64/-/sharp-libvips-linux-x64-1.3.4.tgz",
      "integrity": "sha512-GJ//SSXbnwSDes02umB3nDJLFcQzw8a18V8fyhqr6tV515tOEMdImjjxj1AoafMRz56F3PHgftnj1QEKSU1zkw==",
      "cpu": [
        "x64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linuxmusl-arm64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linuxmusl-arm64/-/sharp-libvips-linuxmusl-arm64-1.3.4.tgz",
      "integrity": "sha512-hvulFwtjUcagsis6BBxHwGFwWoNZjgYmULGVrZcyfNbjA8hKILbRxGg15/7w5HDyXHXUos/j6baAWqnCyQ2DWA==",
      "cpu": [
        "arm64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-libvips-linuxmusl-x64": {
      "version": "1.3.4",
      "resolved": "https://registry.npmjs.org/@img/sharp-libvips-linuxmusl-x64/-/sharp-libvips-linuxmusl-x64-1.3.4.tgz",
      "integrity": "sha512-6zXKeE/p39I1AmA3cJG35eyBGNqNddLnUXjhwBnsGjFPWqf5VKkDBEqaEkPDoTEtkxwi2vv8Tcr2mDyP4So7Fg==",
      "cpu": [
        "x64"
      ],
      "license": "LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "linux"
      ],
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-linux-arm": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-arm/-/sharp-linux-arm-0.35.5.tgz",
      "integrity": "sha512-LEaXK2WdXVK5ykcw0buWyPMsmLLL2vpHLD6yrNSW+JGEL3BZPA4tpKN6iaMc4AxTTAoaX/sU1rOL51lcIz48ZQ==",
      "cpu": [
        "arm"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-arm": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linux-arm64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-arm64/-/sharp-linux-arm64-0.35.5.tgz",
      "integrity": "sha512-LYVx5JTsOM2CBzmxreh+nl64/3H6Xb09iSLknqH47z2T2DFFxDeFLP5y4dJwe6H7uGQlHPyEEtIqyo3DYsRwdQ==",
      "cpu": [
        "arm64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-arm64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linux-ppc64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-ppc64/-/sharp-linux-ppc64-0.35.5.tgz",
      "integrity": "sha512-QVxAAq8evVRI9ia2vqgwrmWucn5Dfv+JdWzj75pD8omHLPSP7f8p20O8jxzjCcuCEQEOtYOZUmX1hkiZ0kdevA==",
      "cpu": [
        "ppc64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-ppc64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linux-riscv64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-riscv64/-/sharp-linux-riscv64-0.35.5.tgz",
      "integrity": "sha512-LtdreXguaavKODPIfzJ4kffx7UNt1omwtK0rch4EBbbSTXPnxWmYSayXdLJw0fJzQ97kHt1gL/yh4tvU+nCyRQ==",
      "cpu": [
        "riscv64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-riscv64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linux-s390x": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-s390x/-/sharp-linux-s390x-0.35.5.tgz",
      "integrity": "sha512-UZasTOFiYzotTsGOCu42BfUzP6Tu6Do/947iRm1RsLKvlllxwGcn4RN27LibGWceix4Y+Pmw3jsnTcCQIgWjqA==",
      "cpu": [
        "s390x"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-s390x": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linux-x64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linux-x64/-/sharp-linux-x64-0.35.5.tgz",
      "integrity": "sha512-SxFtLTeJInhAA9Q836kux2vZNeOBQEx658qvbboZScr0wIARym3IcGmW7KpVD5sbVg0Ojy+udFQdayYIZyoNog==",
      "cpu": [
        "x64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linux-x64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linuxmusl-arm64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linuxmusl-arm64/-/sharp-linuxmusl-arm64-0.35.5.tgz",
      "integrity": "sha512-9HbMclmI1zlNkFRs3z9/eBtDjfD0sGlrX1z6b1qwmiFY5ElDLh4BC0LPBdVp7z1DXFiKlIcznf+ZlsuZzLxQqg==",
      "cpu": [
        "arm64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linuxmusl-arm64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-linuxmusl-x64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-linuxmusl-x64/-/sharp-linuxmusl-x64-0.35.5.tgz",
      "integrity": "sha512-4KOphqB035HrVdqLZfCgMzzERrQkkzOwRhl4OAkRO1YCldbaFjySXMaK534Mo0V+LndnlJk+sbUyLeU0ULyD1A==",
      "cpu": [
        "x64"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-libvips-linuxmusl-x64": "1.3.4"
      }
    },
    "node_modules/@img/sharp-wasm32": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-wasm32/-/sharp-wasm32-0.35.5.tgz",
      "integrity": "sha512-Ptsga1su4tQx+LLF1ECS9U6nz5kmrXKo6XVbtR48Ke3ZRxxgaWBu7IDtEe1quo8hiupwm6WFqxVlXaSf7IINGQ==",
      "license": "Apache-2.0 AND LGPL-3.0-or-later AND MIT",
      "optional": true,
      "dependencies": {
        "@emnapi/runtime": "^1.11.3"
      },
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-webcontainers-wasm32": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-webcontainers-wasm32/-/sharp-webcontainers-wasm32-0.35.5.tgz",
      "integrity": "sha512-hfhF/FmoQyTUkA0bIKFOtw536BQSeBMe6BF6QyWlrPxT754+TFLaZ7sKKTfvvM0yJgKgaYTwnFCIZ/GuDw5SUA==",
      "cpu": [
        "wasm32"
      ],
      "license": "Apache-2.0",
      "optional": true,
      "dependencies": {
        "@img/sharp-wasm32": "0.35.5"
      },
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-win32-arm64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-win32-arm64/-/sharp-win32-arm64-0.35.5.tgz",
      "integrity": "sha512-X4t7g+7ZA5DKblCBEXGjUqqemj4vczING/5viFwAL8h4N3qYeyjwdCvRLHi4EdOUI+2Z7UFlp1VM+p/AuEtm6Q==",
      "cpu": [
        "arm64"
      ],
      "license": "Apache-2.0 AND LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-win32-ia32": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-win32-ia32/-/sharp-win32-ia32-0.35.5.tgz",
      "integrity": "sha512-5Zm82LoBc43nhwNybZlG7Y1KO//Zhsn306fQl29ZOuStHLGTo3BWL83q3cznX0poxSAMuYL1On/BHBxkBeKr6A==",
      "cpu": [
        "ia32"
      ],
      "license": "Apache-2.0 AND LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": "^20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@img/sharp-win32-x64": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/@img/sharp-win32-x64/-/sharp-win32-x64-0.35.5.tgz",
      "integrity": "sha512-x76eH0vEiHlcMQu8Y8IenntaACtddpT6W0wmXtWrnKcnKI7ME5DdgqhAD6SEWOEl1v2zDvkZDhFA9KnURwpfqg==",
      "cpu": [
        "x64"
      ],
      "license": "Apache-2.0 AND LGPL-3.0-or-later",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      }
    },
    "node_modules/@jridgewell/gen-mapping": {
      "version": "0.3.13",
      "resolved": "https://registry.npmjs.org/@jridgewell/gen-mapping/-/gen-mapping-0.3.13.tgz",
      "integrity": "sha512-2kkt/7niJ6MgEPxF0bYdQ6etZaA+fQvDcLKckhy1yIQOzaoKjBBjSj63/aLVjYE3qhRt5dvM+uUyfCg6UKCBbA==",
      "license": "MIT",
      "dependencies": {
        "@jridgewell/sourcemap-codec": "^1.5.0",
        "@jridgewell/trace-mapping": "^0.3.24"
      }
    },
    "node_modules/@jridgewell/remapping": {
      "version": "2.3.5",
      "resolved": "https://registry.npmjs.org/@jridgewell/remapping/-/remapping-2.3.5.tgz",
      "integrity": "sha512-LI9u/+laYG4Ds1TDKSJW2YPrIlcVYOwi2fUC6xB43lueCjgxV4lffOCZCtYFiH6TNOX+tQKXx97T4IKHbhyHEQ==",
      "license": "MIT",
      "dependencies": {
        "@jridgewell/gen-mapping": "^0.3.5",
        "@jridgewell/trace-mapping": "^0.3.24"
      }
    },
    "node_modules/@jridgewell/resolve-uri": {
      "version": "3.1.2",
      "resolved": "https://registry.npmjs.org/@jridgewell/resolve-uri/-/resolve-uri-3.1.2.tgz",
      "integrity": "sha512-bRISgCIjP20/tbWSPWMEi54QVPRZExkuD9lJL+UIxUKtwVJA8wW1Trb1jMs1RFXo1CBTNZ/5hpC9QvmKWdopKw==",
      "license": "MIT",
      "engines": {
        "node": ">=6.0.0"
      }
    },
    "node_modules/@jridgewell/sourcemap-codec": {
      "version": "1.6.0",
      "resolved": "https://registry.npmjs.org/@jridgewell/sourcemap-codec/-/sourcemap-codec-1.6.0.tgz",
      "integrity": "sha512-T7jf+5zgsZHwNJ4lvQ7/aezbyk0nNX+zJVWpmHA7VYsEx7a7qr5Rg5IbtJFqkgze5Y2sruq1RUY8Q837Od7iFw==",
      "license": "MIT"
    },
    "node_modules/@jridgewell/trace-mapping": {
      "version": "0.3.31",
      "resolved": "https://registry.npmjs.org/@jridgewell/trace-mapping/-/trace-mapping-0.3.31.tgz",
      "integrity": "sha512-zzNR+SdQSDJzc8joaeP8QQoCQr8NuYx2dIIytl1QeBEZHJ9uW6hebsrYgbz8hJwUQao3TWCMtmfV8Nu1twOLAw==",
      "license": "MIT",
      "dependencies": {
        "@jridgewell/resolve-uri": "^3.1.0",
        "@jridgewell/sourcemap-codec": "^1.4.14"
      }
    },
    "node_modules/@next/env": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/env/-/env-16.4.6.tgz",
      "integrity": "sha512-SunBjJ6t+oBtecS3dTjdVuMhUogP5wD/vrGL5EVuQYM1iS4O5ilL51HkiJ3sPjMzRHiCChvr4dbaSJbR7F3lxA==",
      "license": "MIT"
    },
    "node_modules/@next/swc-darwin-arm64": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-darwin-arm64/-/swc-darwin-arm64-16.4.6.tgz",
      "integrity": "sha512-kJ4VVZkley17xKaJx72QN2IBqjrj7zenCQZaUF0l9ShS/1Mt2kW4+Z5KGG6vgr3L/J562xTOizVyM1iA/u5nlg==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-darwin-x64": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-darwin-x64/-/swc-darwin-x64-16.4.6.tgz",
      "integrity": "sha512-eIPGZIqC+8JKaeZmvnCANJQF4xWkkHqSnAAajtFxgwDMAOnCgxNvP52SeWZ41PyVwoe+Le/NQuZSaQ8j7YshSA==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-linux-arm64-gnu": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-linux-arm64-gnu/-/swc-linux-arm64-gnu-16.4.6.tgz",
      "integrity": "sha512-9nI6O8vvczH2D9ZNdMGqb/3NuT15T9ksOZnAmx9/gjF2cOi74+xxyf1Hk96uIMfm14c9y6wHeBq6SH8g6udvcA==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-linux-arm64-musl": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-linux-arm64-musl/-/swc-linux-arm64-musl-16.4.6.tgz",
      "integrity": "sha512-7/qPhTxDp2ScluOJOhLuhWmlA17o1yZ0SIgpISBCpBxXgtnK4+KGywBpFkfLPiU1rnSM1faFGzYkH6i7JdTrqA==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-linux-x64-gnu": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-linux-x64-gnu/-/swc-linux-x64-gnu-16.4.6.tgz",
      "integrity": "sha512-oOpbNa8XOW1qCGd9VvzC4fbkkRxEls7/WI6tz+YHC0xRA7KpV1U7DrAnCPjzVyOk/karzWEepCOcTIDmwK8FwQ==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-linux-x64-musl": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-linux-x64-musl/-/swc-linux-x64-musl-16.4.6.tgz",
      "integrity": "sha512-aM8CZ+OR2EwXaAYw7KGkW2GDmNDsLBIRe1MMRZCJPTdw/xhTD0IMUVO4sf3KqrzuRouGzwwLZn34+gFeVXiUQA==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-win32-arm64-msvc": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-win32-arm64-msvc/-/swc-win32-arm64-msvc-16.4.6.tgz",
      "integrity": "sha512-U0p7/tEtqvHX2crhd841CDwKtp5CFkKXVjOhmfccR3Pvp64sj8KBwRqsvltqLOwVBbj0NtkxwXSDpEHYGbxeXQ==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@next/swc-win32-x64-msvc": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/@next/swc-win32-x64-msvc/-/swc-win32-x64-msvc-16.4.6.tgz",
      "integrity": "sha512-3ZG15/5WIdlTQsIEvc9sPTTSL5XFrlLklIKmfF4fwsDnoAhu6NcBDXsk3mbGxNyo6aVLEGex+fHCv2MahY7a9g==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 10"
      }
    },
    "node_modules/@nodable/entities": {
      "version": "2.2.0",
      "resolved": "https://registry.npmjs.org/@nodable/entities/-/entities-2.2.0.tgz",
      "integrity": "sha512-9uGyhaQavEUMC8AIddIjau4NsnsXhou+j5sBAGojCM1oxmQpVKTWR/9JxABD6UAv12vpIms55fPZKFQEhG6uBg==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/nodable"
        }
      ],
      "license": "MIT"
    },
    "node_modules/@oxc-project/types": {
      "version": "0.146.0",
      "resolved": "https://registry.npmjs.org/@oxc-project/types/-/types-0.146.0.tgz",
      "integrity": "sha512-XC0QsnnhVe7sLIWmYmdPw7x5P0h4W8vUU3Nv1ySgWXtvCz8NizoAEpGXA0sOYoJQV2Rl13LgURAHQ5cI5ILCSA==",
      "dev": true,
      "license": "MIT",
      "funding": {
        "url": "https://github.com/sponsors/Boshen"
      }
    },
    "node_modules/@radix-ui/primitive": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/primitive/-/primitive-1.2.0.tgz",
      "integrity": "sha512-KABY+VMIRPJL+Vyzv/335FEhXXD/xDv8BMb1kl48/aXJZMH0LtHCTx5ga5RnxaEP3nZHtmTLf1P9vanmFX46bw==",
      "license": "MIT"
    },
    "node_modules/@radix-ui/react-compose-refs": {
      "version": "1.1.5",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-compose-refs/-/react-compose-refs-1.1.5.tgz",
      "integrity": "sha512-+48PbAAbq3didjJxa+OaWY2ZwgAKsNiRGyeHKszblZMQ+kcpd9pAaT11cMkGEie0vsOi3QdeTE6d5Fe3Gn61kA==",
      "license": "MIT",
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-context": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-context/-/react-context-1.3.0.tgz",
      "integrity": "sha512-v5AYEocMISkbJ+1fTXzZpiFv7NRr3D2WiYbLIKf+FkmJ8VkP6d503eV2n34MFussHXY1pcoq3yfJiQH77dc4Mg==",
      "license": "MIT",
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-dialog": {
      "version": "1.3.1",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-dialog/-/react-dialog-1.3.1.tgz",
      "integrity": "sha512-+0E4qvVTwjAWra9sEhJ+9BTsvHE00zkUuNw1VGh7S+Gc13dfYk+S1PVQdchWDj+XYHhAai7Z7IpzXVDCGsDplg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/primitive": "1.2.0",
        "@radix-ui/react-compose-refs": "1.1.5",
        "@radix-ui/react-context": "1.3.0",
        "@radix-ui/react-dismissable-layer": "1.2.1",
        "@radix-ui/react-focus-guards": "1.2.0",
        "@radix-ui/react-focus-scope": "1.3.1",
        "@radix-ui/react-id": "1.1.4",
        "@radix-ui/react-portal": "1.2.0",
        "@radix-ui/react-presence": "1.1.11",
        "@radix-ui/react-primitive": "2.2.0",
        "@radix-ui/react-slot": "1.5.0",
        "@radix-ui/react-use-controllable-state": "1.3.0",
        "@radix-ui/react-use-layout-effect": "1.1.4",
        "aria-hidden": "^1.2.4",
        "react-remove-scroll": "^2.7.2"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-dismissable-layer": {
      "version": "1.2.1",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-dismissable-layer/-/react-dismissable-layer-1.2.1.tgz",
      "integrity": "sha512-KIfDcAsx+oVylFZ4xryVKusJUrLLhTQmfnJW4kwk4Km5myvhHCrj04hnWWUC166+xD4DHdH8tQGylwYX1h6+Pg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/primitive": "1.2.0",
        "@radix-ui/react-compose-refs": "1.1.5",
        "@radix-ui/react-primitive": "2.2.0",
        "@radix-ui/react-use-callback-ref": "1.1.5",
        "@radix-ui/react-use-effect-event": "0.0.5"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-focus-guards": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-focus-guards/-/react-focus-guards-1.2.0.tgz",
      "integrity": "sha512-MPm5R0iRGUDrDnPNxmLBkv+X7pN4XKzt+MbWJEuJQsH3NFH4omrbpXpucyYCCKTSt+na/ZxGhEWQrWTZ0285cA==",
      "license": "MIT",
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-focus-scope": {
      "version": "1.3.1",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-focus-scope/-/react-focus-scope-1.3.1.tgz",
      "integrity": "sha512-ugeMhbXt4y5S2T1GnIqbWDKEN962PDwnX1fN0eKOOgf5f63Dh2mn8F1FUySlgW0iF6GiVsRF32DzuDIWTUyQJg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-compose-refs": "1.1.5",
        "@radix-ui/react-primitive": "2.2.0",
        "@radix-ui/react-use-callback-ref": "1.1.5"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-id": {
      "version": "1.1.4",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-id/-/react-id-1.1.4.tgz",
      "integrity": "sha512-TMQp2llA+RYn7JcjnrMnz7wN4pcVttPZnRZo52PLQsoLVKzNlVwUeHmfePgTgRluXFvlD3GD5g5MOVVTJCO0qA==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-portal": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-portal/-/react-portal-1.2.0.tgz",
      "integrity": "sha512-StX7xXnaRU41VvFtMm9zlhVGz8XF6GmWWTXftkQaY+tqVkbs/R9UmAp5mLzHHapk5hM9RMZQvO/3usyIP/g42g==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-primitive": "2.2.0",
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-presence": {
      "version": "1.1.11",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-presence/-/react-presence-1.1.11.tgz",
      "integrity": "sha512-Z7/atlkab36Z8hm+V8zYc79r0W+tiOB1o0tun1By94JyadkekLQmtEAnBSP9XKXBNQsStoStS4+gX10JpS5akA==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-primitive": {
      "version": "2.2.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-primitive/-/react-primitive-2.2.0.tgz",
      "integrity": "sha512-HCTSPMNqv55Qk0IX4geJbpyXazmqulcimwuyjxTkKi29v+QZbG2Zho9BnbBq4YS2PF+KlNb2CXoLz66uUmblkg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-slot": "1.5.0"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-separator": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-separator/-/react-separator-1.2.0.tgz",
      "integrity": "sha512-1jUAap0wZEqVP05Ou7kJgRxe/W+Qftng+rUNWGa0qkKbv9r5pWTG3E7a3ELKo2eJoHKMECnzuYrZpSyO1YgcYQ==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-primitive": "2.2.0"
      },
      "peerDependencies": {
        "@types/react": "*",
        "@types/react-dom": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc",
        "react-dom": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "@types/react-dom": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-slot": {
      "version": "1.5.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-slot/-/react-slot-1.5.0.tgz",
      "integrity": "sha512-tyYd9ddPXAysAbdbD9eYxgwpCSv6f3PncqVSNKQFSR5lcJVLz3cb/pANDoYrLiHBpXv7skortyUgGUWsYuPPFQ==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-compose-refs": "1.1.5"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-use-callback-ref": {
      "version": "1.1.5",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-use-callback-ref/-/react-use-callback-ref-1.1.5.tgz",
      "integrity": "sha512-Y5GBf4NKeADoXI1geiMlMuMoURT3k9MizzzKhGb/m55H94aGigZ01PIpkvsO6lML13BA6XYAXSJ6gza7vTn5nw==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-use-controllable-state": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-use-controllable-state/-/react-use-controllable-state-1.3.0.tgz",
      "integrity": "sha512-TAcBI7bw2ljYCbv4+zuTSd6zICu8pRt6SDN2vJ/Z06K2MXh6I9WYFe/A9ovlFDtR5HVHGm5iDxDoABm/++dbKg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/primitive": "1.2.0",
        "@radix-ui/react-use-effect-event": "0.0.5",
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-use-effect-event": {
      "version": "0.0.5",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-use-effect-event/-/react-use-effect-event-0.0.5.tgz",
      "integrity": "sha512-7cshFL8HGS/7HEiHH+9kL9HBwp2sa9yX18Knwek6KYWmXwM7pegMgta2AXMQKI+rq3JnfSj9x8wYqFMTdG1Jgg==",
      "license": "MIT",
      "dependencies": {
        "@radix-ui/react-use-layout-effect": "1.1.4"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@radix-ui/react-use-layout-effect": {
      "version": "1.1.4",
      "resolved": "https://registry.npmjs.org/@radix-ui/react-use-layout-effect/-/react-use-layout-effect-1.1.4.tgz",
      "integrity": "sha512-K20DkRkUwDnxEYMBPcg3Y6voLkEy5p5QQmszZgLngKKiC7dzBR/aEuK3w1qlx2JWDUNH6FluahYdgR3BP+QbYw==",
      "license": "MIT",
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@reduxjs/toolkit": {
      "version": "2.13.0",
      "resolved": "https://registry.npmjs.org/@reduxjs/toolkit/-/toolkit-2.13.0.tgz",
      "integrity": "sha512-f6jwVRfwW30+tnllz4YcsHHpPYYOE7abcHkyUCovD+P7DyhdAI5prz2Fh/8TLhakjpN+7aIEion1s5L/tvlYlA==",
      "license": "MIT",
      "dependencies": {
        "@standard-schema/spec": "^1.0.0",
        "@standard-schema/utils": "^0.3.0",
        "immer": "^11.0.0",
        "redux": "^5.0.1",
        "redux-thunk": "^3.1.0",
        "reselect": "^5.1.0"
      },
      "peerDependencies": {
        "react": "^16.9.0 || ^17.0.0 || ^18 || ^19",
        "react-redux": "^7.2.1 || ^8.1.3 || ^9.0.0"
      },
      "peerDependenciesMeta": {
        "react": {
          "optional": true
        },
        "react-redux": {
          "optional": true
        }
      }
    },
    "node_modules/@rolldown/binding-android-arm-eabi": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-android-arm-eabi/-/binding-android-arm-eabi-1.2.5.tgz",
      "integrity": "sha512-DLe/i+l8ynIBY7XEQ191TeZvCoowIGa18R+dIV30GW7DiOtp74i/xX8hs8GUjW5ARV7VZuie3d6AumSmCwbeRA==",
      "cpu": [
        "arm"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-android-arm64": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-android-arm64/-/binding-android-arm64-1.2.5.tgz",
      "integrity": "sha512-zXcwKlQApYAOELHd8PwKDFkagYF9Wy4e0RJ+0qnzl9Pjnpj75TEG8ufv40p2J7kCEfwZAsNiuzRIyNNMWT38ig==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-darwin-arm64": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-darwin-arm64/-/binding-darwin-arm64-1.2.5.tgz",
      "integrity": "sha512-dK4QakI42nzWgJT5sm4y4y/O//D4OxM75/cH28RLV+nzIN9AY+YsbuUVrUTjlLjXR6vpyxFbSsbmNuJ6BP9sww==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-darwin-x64": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-darwin-x64/-/binding-darwin-x64-1.2.5.tgz",
      "integrity": "sha512-fqSALaUu1Wjd1nK2uW2kJDWdLCc8lx1IcY+MTY26Aurfdx19anlzhqXOgCFbBFQnlFDTn4TC1/7Nz4Bl2mLP3A==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-freebsd-x64": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-freebsd-x64/-/binding-freebsd-x64-1.2.5.tgz",
      "integrity": "sha512-/vCnNxlkxs9tKxNDcyWUePpJ/PgTzxIaVhoM5SmG8UV+GR/IcPam4VYxi7GIMo7PSDuNqlJqvprqii9NqqVCMw==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-arm-gnueabihf": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-arm-gnueabihf/-/binding-linux-arm-gnueabihf-1.2.5.tgz",
      "integrity": "sha512-abk0NLA519LxRCszmbE0jYKuQ9YPocOXTiOXOo6Yr+YAT95VH+PtqYAjOJvGKt3viEd/x4qzabAlwd5bHOOARg==",
      "cpu": [
        "arm"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-arm64-gnu": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-arm64-gnu/-/binding-linux-arm64-gnu-1.2.5.tgz",
      "integrity": "sha512-Y7eALiJ8lr0M2HH103Js+g7V34wf6snlpZLAsHI90uLhr3PVlNsbFVAXJC9d/V6BnPyKtpSwI+NcB/RLxsQxuA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-arm64-musl": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-arm64-musl/-/binding-linux-arm64-musl-1.2.5.tgz",
      "integrity": "sha512-xMvZgnbZg4YVnR/AX2b3oOPDTFYJvUVaJg5FedA/LuvexAtXibZQej4cnTkw3rjsJ/ggUROB64TdtETiim+FYA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-ppc64-gnu": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-ppc64-gnu/-/binding-linux-ppc64-gnu-1.2.5.tgz",
      "integrity": "sha512-GRjeqTUDHTo5GwntsLaAMcBahG3nlpjftXWZLN73HiYQlhwEowvarFgQnRnQZtIp4keXX7quXFbG38uPZBa2EA==",
      "cpu": [
        "ppc64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-s390x-gnu": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-s390x-gnu/-/binding-linux-s390x-gnu-1.2.5.tgz",
      "integrity": "sha512-vLNTR45F2Uwc8AufkNXPmB4VliaXs+FvcheEogIzOXzO4l+LzieXF5A/TWxLy5HtqpsRCHUfd0lPVrrdgXdLHQ==",
      "cpu": [
        "s390x"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-x64-gnu": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-x64-gnu/-/binding-linux-x64-gnu-1.2.5.tgz",
      "integrity": "sha512-Mgj59/HTuYeK9Gz2MA+mBWKnHsAgkBSec15ZMb1st3oIfFbX7gCjOae7GydHhzcyQi9Z/7M1QuN9bR3oFqF0jQ==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-linux-x64-musl": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-linux-x64-musl/-/binding-linux-x64-musl-1.2.5.tgz",
      "integrity": "sha512-mY8AP0/ichsbhAxGnLa3d3+MwV0EfgrPND2bplI3Ym8T6R2pJ0N87bvrKVwNXmdy3jnr6eQBecdqx/HMknBmpA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-openharmony-arm64": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-openharmony-arm64/-/binding-openharmony-arm64-1.2.5.tgz",
      "integrity": "sha512-8SLssA2oweAxyRgDp789ACfRb/3P+zNRJpzZxSizxF9m8NUDQ4+3xjo8ttjhVGGw6Qxb70oZiEtIjaKikCO7Yw==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "openharmony"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-win32-arm64-msvc": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-win32-arm64-msvc/-/binding-win32-arm64-msvc-1.2.5.tgz",
      "integrity": "sha512-vGbruD5zquhoc8D9SViXgN2FBJtNdTyQ4DtG+SWiEGlJiAzoKcZ2xp+xuXCffhubVdt0NJlTZqkeRuERy7g8Cw==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/binding-win32-x64-msvc": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/@rolldown/binding-win32-x64-msvc/-/binding-win32-x64-msvc-1.2.5.tgz",
      "integrity": "sha512-e/SXpgISz+IoqVcSSI0rx/d/he8zqLex+/rCWpnHpmVfmPIUjag9H6P7zotf0gJHwPUhQxZ/mF8tr6acebT9yw==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      }
    },
    "node_modules/@rolldown/pluginutils": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/@rolldown/pluginutils/-/pluginutils-1.0.1.tgz",
      "integrity": "sha512-2j9bGt5Jh8hj+vPtgzPtl72j0yRxHAyumoo6TNfAjsLB04UtpSvPbPcDcBMxz7n+9CYB0c1GxQFxYRg2jimqGw==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/@smithy/core": {
      "version": "3.25.0",
      "resolved": "https://registry.npmjs.org/@smithy/core/-/core-3.25.0.tgz",
      "integrity": "sha512-TTD6el7tvKyafkXBf7XO3jLOE+qVxOTrLjp/fEGiV3BMfUHK/LfdYlQO9YgZvzxC7kqA3H/IhJXNqQgnbgjb7A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/crc32": "5.2.0",
        "@smithy/types": "^4.15.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/credential-provider-imds": {
      "version": "4.4.0",
      "resolved": "https://registry.npmjs.org/@smithy/credential-provider-imds/-/credential-provider-imds-4.4.0.tgz",
      "integrity": "sha512-pPQmNdEvMJttv9z2kdYxoui83p/nr32zjMf0aMfmzmGmFEgKXUfy0vXiNg0fx4R5XLQzmJBLM9Wg0guEq2/q8A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/core": "^3.25.0",
        "@smithy/types": "^4.15.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/fetch-http-handler": {
      "version": "5.5.0",
      "resolved": "https://registry.npmjs.org/@smithy/fetch-http-handler/-/fetch-http-handler-5.5.0.tgz",
      "integrity": "sha512-OG8kBYAgX7lf32+xLzgirvuLffn1KNoszaSiButt45i2cRa5irk8LQXLYQ5Smij1SBTN4KMNcBsRwRrLPfIGyA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/core": "^3.25.0",
        "@smithy/types": "^4.15.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/is-array-buffer": {
      "version": "2.2.0",
      "resolved": "https://registry.npmjs.org/@smithy/is-array-buffer/-/is-array-buffer-2.2.0.tgz",
      "integrity": "sha512-GGP3O9QFD24uGeAXYUjwSTXARoqpZykHadOmA8G5vfJPK0/DC67qa//0qvqrJzL1xc8WQWX7/yc7fwudjPHPhA==",
      "license": "Apache-2.0",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=14.0.0"
      }
    },
    "node_modules/@smithy/node-http-handler": {
      "version": "4.8.0",
      "resolved": "https://registry.npmjs.org/@smithy/node-http-handler/-/node-http-handler-4.8.0.tgz",
      "integrity": "sha512-Mq7TNt/VhlEWiYRLQGpzUWeUxh899UGpjKh7Ru0WVIDIjnE+cTRAn0NYlFQ6bWfsQnKnpCbWJj86HzmcG0qEdg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/core": "^3.25.0",
        "@smithy/types": "^4.15.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/protocol-http": {
      "version": "5.5.0",
      "resolved": "https://registry.npmjs.org/@smithy/protocol-http/-/protocol-http-5.5.0.tgz",
      "integrity": "sha512-gqvRWWZIcqmj7iS68p+hrxiOg1fGQcfzNPUlSGJ69hzLHyCyIRApasCpAp/xMGRgb6QqVH/YQhztOYgs+ZI3kA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/core": "^3.25.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/signature-v4": {
      "version": "5.5.0",
      "resolved": "https://registry.npmjs.org/@smithy/signature-v4/-/signature-v4-5.5.0.tgz",
      "integrity": "sha512-vW6UdK7e7gV2wU/tXRsPq4pMQMusb8VymdVOyIFNA1FtyRmEClRFkYDtYI8UcO/HM0wK3qqjvvQs3HOlbgMbdg==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/core": "^3.25.0",
        "@smithy/types": "^4.15.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/types": {
      "version": "4.15.0",
      "resolved": "https://registry.npmjs.org/@smithy/types/-/types-4.15.0.tgz",
      "integrity": "sha512-Z5TAOxygoFvybJV3igo5SloFflSokHx2hu1eFA+DxDTcn+FtKxUSui+rbTRG1pAafMA888Z3MVvCWUuvCrTXjg==",
      "license": "Apache-2.0",
      "dependencies": {
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=18.0.0"
      }
    },
    "node_modules/@smithy/util-buffer-from": {
      "version": "2.2.0",
      "resolved": "https://registry.npmjs.org/@smithy/util-buffer-from/-/util-buffer-from-2.2.0.tgz",
      "integrity": "sha512-IJdWBbTcMQ6DA0gdNhh/BwrLkDR+ADW5Kr1aZmd4k3DIF6ezMV4R2NIAmT08wQJ3yUK82thHWmC/TnK/wpMMIA==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/is-array-buffer": "^2.2.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=14.0.0"
      }
    },
    "node_modules/@smithy/util-utf8": {
      "version": "2.3.0",
      "resolved": "https://registry.npmjs.org/@smithy/util-utf8/-/util-utf8-2.3.0.tgz",
      "integrity": "sha512-R8Rdn8Hy72KKcebgLiv8jQcQkXoLMOGGv5uI1/k0l+snqkOzQ1R0ChUBCxWMlBsFMekWjq0wRudIweFs7sKT5A==",
      "license": "Apache-2.0",
      "dependencies": {
        "@smithy/util-buffer-from": "^2.2.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=14.0.0"
      }
    },
    "node_modules/@snowflake/sar-sdk": {
      "version": "0.1.0",
      "resolved": "https://registry.npmjs.org/@snowflake/sar-sdk/-/sar-sdk-0.1.0.tgz",
      "integrity": "sha512-yKV+QQO8V4DCtrW5dycoIUm4S0DyHuCQNhKU1pHehQORS8qhw2zeBLECt7KvA+lZozX5FR8HZXk000CTPHcjkg==",
      "license": "Apache-2.0",
      "dependencies": {
        "smol-toml": "1.9.1",
        "snowflake-sdk": "3.4.0",
        "undici": "6.29.1"
      },
      "engines": {
        "node": ">=22"
      }
    },
    "node_modules/@snowflake/sar-sdk/node_modules/snowflake-sdk": {
      "version": "3.4.0",
      "resolved": "https://registry.npmjs.org/snowflake-sdk/-/snowflake-sdk-3.4.0.tgz",
      "integrity": "sha512-hUTlJH0nXBs3RBBLmkYUt2n9K3k6DanwbfCgvR7kOpMXuodMDrkCM++tJMo0uEq2kIrKJ7S3wJ3F2v/IRPBDUQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha256-js": "^5.2.0",
        "@aws-sdk/client-s3": "^3.1051.0",
        "@aws-sdk/client-sts": "^3.1051.0",
        "@aws-sdk/credential-provider-node": "^3.972.43",
        "@aws-sdk/ec2-metadata-service": "^3.1051.0",
        "@azure/identity": "^4.10.1",
        "@azure/storage-blob": "12.26.x",
        "@smithy/node-http-handler": "^4.4.9",
        "@smithy/protocol-http": "^5.3.8",
        "@smithy/signature-v4": "^5.3.8",
        "@techteamer/ocsp": "1.0.1",
        "asn1.js": "^5.0.0",
        "asn1.js-rfc2560": "^5.0.0",
        "asn1.js-rfc5280": "^3.0.0",
        "axios": "^1.15.1",
        "big-integer": "^1.6.43",
        "bignumber.js": "^9.1.2",
        "expand-tilde": "^2.0.2",
        "fast-xml-parser": "^5.4.1",
        "fastest-levenshtein": "^1.0.16",
        "generic-pool": "^3.8.2",
        "google-auth-library": "^10.1.0",
        "https-proxy-agent": "^7.0.2",
        "jsonwebtoken": "^9.0.3",
        "mime-types": "^2.1.29",
        "moment": "^2.29.4",
        "moment-timezone": "^0.5.15",
        "oauth4webapi": "^3.0.1",
        "open": "^7.3.1",
        "simple-lru-cache": "^0.0.2",
        "toml": "^5.0.0",
        "winston": "^3.1.0"
      },
      "engines": {
        "node": ">=20"
      },
      "peerDependencies": {
        "asn1.js": "^5.4.1"
      }
    },
    "node_modules/@so-ric/colorspace": {
      "version": "1.1.6",
      "resolved": "https://registry.npmjs.org/@so-ric/colorspace/-/colorspace-1.1.6.tgz",
      "integrity": "sha512-/KiKkpHNOBgkFJwu9sh48LkHSMYGyuTcSFK/qMBdnOAlrRJzRSXAOFB5qwzaVQuDl8wAvHVMkaASQDReTahxuw==",
      "license": "MIT",
      "dependencies": {
        "color": "^5.0.2",
        "text-hex": "1.0.x"
      }
    },
    "node_modules/@standard-schema/spec": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/@standard-schema/spec/-/spec-1.1.0.tgz",
      "integrity": "sha512-l2aFy5jALhniG5HgqrD6jXLi/rUWrKvqN/qJx6yoJsgKhblVd+iqqU4RCXavm/jPityDo5TCvKMnpjKnOriy0w==",
      "license": "MIT"
    },
    "node_modules/@standard-schema/utils": {
      "version": "0.3.0",
      "resolved": "https://registry.npmjs.org/@standard-schema/utils/-/utils-0.3.0.tgz",
      "integrity": "sha512-e7Mew686owMaPJVNNLs55PUvgz371nKgwsc4vxE49zsODpJEnxgxRo2y/OKrqueavXgZNMDVj3DdHFlaSAeU8g==",
      "license": "MIT"
    },
    "node_modules/@swc/helpers": {
      "version": "0.5.23",
      "resolved": "https://registry.npmjs.org/@swc/helpers/-/helpers-0.5.23.tgz",
      "integrity": "sha512-5lSsMOTXURePglDfvuAQUqkGek9Hg2kksOYay2m0+XR++b2NWYL/4sWyuvVBIs8oKnJaxkdi9whaL/sqN13afw==",
      "license": "Apache-2.0",
      "dependencies": {
        "tslib": "^2.8.0"
      }
    },
    "node_modules/@tailwindcss/node": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/node/-/node-4.3.5.tgz",
      "integrity": "sha512-yT53FzV4ke0cr/BguDxhWMpm5MJu1O2muzk+tKw6lKHjODAsYArBbWwFbJiaksfzFv1tpkO9QHGzmfs1hJT66g==",
      "license": "MIT",
      "dependencies": {
        "@jridgewell/remapping": "^2.3.5",
        "enhanced-resolve": "^5.24.5",
        "jiti": "^2.7.0",
        "lightningcss": "1.33.0",
        "magic-string": "^1.1.0",
        "source-map-js": "^1.2.1",
        "tailwindcss": "4.3.5"
      }
    },
    "node_modules/@tailwindcss/node/node_modules/magic-string": {
      "version": "1.4.5",
      "resolved": "https://registry.npmjs.org/magic-string/-/magic-string-1.4.5.tgz",
      "integrity": "sha512-oLLC2+YvQUfAa+vxoufE/yc1icb87M9iXIRqAoR/2EhE/8cb3SF/+Gi0c2By1B+5Vz2e2vQtUvHiu1+63Znh+w==",
      "license": "MIT",
      "dependencies": {
        "@jridgewell/sourcemap-codec": "^1.6.0"
      }
    },
    "node_modules/@tailwindcss/oxide": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide/-/oxide-4.3.5.tgz",
      "integrity": "sha512-PynqGLZsZvwM9tqD/CUxkOIfyd6K5elZ2MooauzJryP/UqXYgi3yYbtt3N0Xe+MHV/eFKPFQCEfIKAqlAS1CBg==",
      "license": "MIT",
      "engines": {
        "node": ">= 20"
      },
      "optionalDependencies": {
        "@tailwindcss/oxide-android-arm64": "4.3.5",
        "@tailwindcss/oxide-darwin-arm64": "4.3.5",
        "@tailwindcss/oxide-darwin-x64": "4.3.5",
        "@tailwindcss/oxide-freebsd-x64": "4.3.5",
        "@tailwindcss/oxide-linux-arm-gnueabihf": "4.3.5",
        "@tailwindcss/oxide-linux-arm64-gnu": "4.3.5",
        "@tailwindcss/oxide-linux-arm64-musl": "4.3.5",
        "@tailwindcss/oxide-linux-x64-gnu": "4.3.5",
        "@tailwindcss/oxide-linux-x64-musl": "4.3.5",
        "@tailwindcss/oxide-wasm32-wasi": "4.3.5",
        "@tailwindcss/oxide-win32-arm64-msvc": "4.3.5",
        "@tailwindcss/oxide-win32-x64-msvc": "4.3.5"
      }
    },
    "node_modules/@tailwindcss/oxide-android-arm64": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-android-arm64/-/oxide-android-arm64-4.3.5.tgz",
      "integrity": "sha512-Se0z5xMqcSQanJD1IYmO0cGpK3iv0fp3ZsIT7xRJZ1Da5PghvNoc46zz4jIQn+aan3dV9T8AermFNN9QPmsh0Q==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-darwin-arm64": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-darwin-arm64/-/oxide-darwin-arm64-4.3.5.tgz",
      "integrity": "sha512-UPrgTDuUbvmqGMZuCnmI3FKee/tYKzKdp00/kuB4oSGB213VYg8QTdF7lVhnPoBXq/mIfJ+ILoBFqNOboWcMwQ==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-darwin-x64": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-darwin-x64/-/oxide-darwin-x64-4.3.5.tgz",
      "integrity": "sha512-E+p7HEtjI0b8D7kbbWxH067cGui6d4c79COGko9fAPVE3rwc1E7ld2HFCbaG86AOGWS5VKQYqZOaf38ya4uxTQ==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-freebsd-x64": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-freebsd-x64/-/oxide-freebsd-x64-4.3.5.tgz",
      "integrity": "sha512-yWEWcWyAG7rWOcTpJTjdhQ3pcaFY2h+0bqTRfgU3G2fz87ZU3AKdvdZKhslD+kyHnjBUWKvNdRYwIYC5dI1tIg==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-linux-arm-gnueabihf": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-linux-arm-gnueabihf/-/oxide-linux-arm-gnueabihf-4.3.5.tgz",
      "integrity": "sha512-WmeVjtJhZlr+smpqcdR2kQkkn6arHIJnUIBxTO2EJcTLGY1ecVXNo2hbSn8xc0IH2aEtys936iMWKGyj0GaKnA==",
      "cpu": [
        "arm"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-linux-arm64-gnu": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-linux-arm64-gnu/-/oxide-linux-arm64-gnu-4.3.5.tgz",
      "integrity": "sha512-DTCSyucc6ShMp1QMqV5R94Z7xlgNgUzkGmFF1rL5HH2Qjy4eSmEqy+YLGkqqYvWa4sILtgrBt1JjRKbneQtiFQ==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-linux-arm64-musl": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-linux-arm64-musl/-/oxide-linux-arm64-musl-4.3.5.tgz",
      "integrity": "sha512-H9lsvO4x9E4nE4Hi8h7NHHw0O/kcVSu+iOyFHNGdYzazGgDjFHZbE6S3hQ8kMcbNXSBlMdNi67LV5EVqtpaJtw==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-linux-x64-gnu": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-linux-x64-gnu/-/oxide-linux-x64-gnu-4.3.5.tgz",
      "integrity": "sha512-4uxQvtBvPuIdl13WfUBj9xMZHH14PtHZ8OZdtLmdyDtG66sCa1t599NZT+jagkUzRtWhuul1qRZQ1nAJscXN5g==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-linux-x64-musl": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-linux-x64-musl/-/oxide-linux-x64-musl-4.3.5.tgz",
      "integrity": "sha512-0JQAzs7jwbA7O6+z/adU+Jk3AXwsu3npAhtr5escXS7TqEqWcaDV7qHuI+0Vy/KQRuVGnLQREcSJWYauyV3oqg==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-wasm32-wasi/-/oxide-wasm32-wasi-4.3.5.tgz",
      "integrity": "sha512-OJhFmlEfdzMr+avACdi40RPtnkW0B6hXyxL/8r+tnEHBWZji36CYRjEXrrvgBmaYsD3oEOBqwYFRKsYvzFe7Bw==",
      "bundleDependencies": [
        "@napi-rs/wasm-runtime",
        "@emnapi/core",
        "@emnapi/runtime",
        "@tybys/wasm-util",
        "@emnapi/wasi-threads",
        "tslib"
      ],
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "@emnapi/core": "^1.11.3",
        "@emnapi/runtime": "^1.11.3",
        "@emnapi/wasi-threads": "^1.2.3",
        "@napi-rs/wasm-runtime": "^1.2.2",
        "@tybys/wasm-util": "^0.10.3",
        "tslib": "^2.8.1"
      },
      "engines": {
        "node": "^20.19.0 || ^22.13.0 || >=23.5.0"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/core": {
      "version": "1.11.3",
      "inBundle": true,
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "@emnapi/wasi-threads": "1.2.3",
        "tslib": "^2.4.0"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/runtime": {
      "version": "1.11.3",
      "inBundle": true,
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "tslib": "^2.4.0"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@emnapi/wasi-threads": {
      "version": "1.2.3",
      "inBundle": true,
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "tslib": "^2.4.0"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@napi-rs/wasm-runtime": {
      "version": "1.2.2",
      "inBundle": true,
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "@tybys/wasm-util": "^0.10.3"
      },
      "engines": {
        "node": "^20.19.0 || ^22.13.0 || >=23.5.0"
      },
      "funding": {
        "type": "github",
        "url": "https://github.com/sponsors/Brooooooklyn"
      },
      "peerDependencies": {
        "@emnapi/core": "^1.7.1 || ^2.0.0-alpha.3",
        "@emnapi/runtime": "^1.7.1 || ^2.0.0-alpha.3"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/@tybys/wasm-util": {
      "version": "0.10.3",
      "inBundle": true,
      "license": "MIT",
      "optional": true,
      "dependencies": {
        "tslib": "^2.4.0"
      }
    },
    "node_modules/@tailwindcss/oxide-wasm32-wasi/node_modules/tslib": {
      "version": "2.8.1",
      "inBundle": true,
      "license": "0BSD",
      "optional": true
    },
    "node_modules/@tailwindcss/oxide-win32-arm64-msvc": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-win32-arm64-msvc/-/oxide-win32-arm64-msvc-4.3.5.tgz",
      "integrity": "sha512-9o8jgthi+QE5eandnboiJT64VQfnIArfZzSTdgbhEK5aafdiu2jTW9Honi/mwYHxBZuH1vAC57IFyrh+0iK5Gg==",
      "cpu": [
        "arm64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/oxide-win32-x64-msvc": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/oxide-win32-x64-msvc/-/oxide-win32-x64-msvc-4.3.5.tgz",
      "integrity": "sha512-XiKFfIy1RWe7qK4WqByxNW7Oz1/nkOy8o/BWhHminyV1PmpUd8Eedj5v2A8h2kpqeVlz6xRnwk9Fr/ZXNLcZfg==",
      "cpu": [
        "x64"
      ],
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 20"
      }
    },
    "node_modules/@tailwindcss/postcss": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/@tailwindcss/postcss/-/postcss-4.3.5.tgz",
      "integrity": "sha512-FAV37Tlx9wBiT/hkfgVD0Q6CWsP2oUX3lf28nrfjW8+ksILjnpuFulUqWDfNR4/ZiEHHDRBX8DUTzD1Rys687A==",
      "license": "MIT",
      "dependencies": {
        "@alloc/quick-lru": "^5.2.0",
        "@tailwindcss/node": "4.3.5",
        "@tailwindcss/oxide": "4.3.5",
        "postcss": "^8.5.25",
        "tailwindcss": "4.3.5"
      }
    },
    "node_modules/@tanstack/query-core": {
      "version": "5.108.4",
      "resolved": "https://registry.npmjs.org/@tanstack/query-core/-/query-core-5.108.4.tgz",
      "integrity": "sha512-2Ks5dlLWz4eXJrthOyG0qW3SLt3xx0RrQmAmN0rnmogiaaOYuWiAe6HAm9KE2b2v8nig+vraNz8fsfZ6fF6zFg==",
      "license": "MIT",
      "funding": {
        "type": "github",
        "url": "https://github.com/sponsors/tannerlinsley"
      }
    },
    "node_modules/@tanstack/react-query": {
      "version": "5.108.4",
      "resolved": "https://registry.npmjs.org/@tanstack/react-query/-/react-query-5.108.4.tgz",
      "integrity": "sha512-GlTa94kfEKTVsbzXe58rFA3GZ0ZE7N1aFtbZAfOS3XxMv8YNn4C+8rsz40LorHLazdm5PsqCroWaYAR+ZkMXMQ==",
      "license": "MIT",
      "dependencies": {
        "@tanstack/query-core": "5.108.4"
      },
      "funding": {
        "type": "github",
        "url": "https://github.com/sponsors/tannerlinsley"
      },
      "peerDependencies": {
        "@types/react": "^18 || ^19",
        "react": "^18 || ^19"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/@techteamer/ocsp": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/@techteamer/ocsp/-/ocsp-1.0.1.tgz",
      "integrity": "sha512-q4pW5wAC6Pc3JI8UePwE37CkLQ5gDGZMgjSX4MEEm4D4Di59auDQ8UNIDzC4gRnPNmmcwjpPxozq8p5pjiOmOw==",
      "license": "MIT",
      "dependencies": {
        "asn1.js": "^5.4.1",
        "asn1.js-rfc2560": "^5.0.1",
        "asn1.js-rfc5280": "^3.0.0",
        "async": "^3.2.4",
        "simple-lru-cache": "^0.0.2"
      }
    },
    "node_modules/@types/chai": {
      "version": "5.2.3",
      "resolved": "https://registry.npmjs.org/@types/chai/-/chai-5.2.3.tgz",
      "integrity": "sha512-Mw558oeA9fFbv65/y4mHtXDs9bPnFMZAL/jxdPFUpOHHIXX91mcgEHbS5Lahr+pwZFR8A7GQleRWeI6cGFC2UA==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@types/deep-eql": "*",
        "assertion-error": "^2.0.1"
      }
    },
    "node_modules/@types/d3-array": {
      "version": "3.2.2",
      "resolved": "https://registry.npmjs.org/@types/d3-array/-/d3-array-3.2.2.tgz",
      "integrity": "sha512-hOLWVbm7uRza0BYXpIIW5pxfrKe0W+D5lrFiAEYR+pb6w3N2SwSMaJbXdUfSEv+dT4MfHBLtn5js0LAWaO6otw==",
      "license": "MIT"
    },
    "node_modules/@types/d3-color": {
      "version": "3.1.3",
      "resolved": "https://registry.npmjs.org/@types/d3-color/-/d3-color-3.1.3.tgz",
      "integrity": "sha512-iO90scth9WAbmgv7ogoq57O9YpKmFBbmoEoCHDB2xMBY0+/KVrqAaCDyCE16dUspeOvIxFFRI+0sEtqDqy2b4A==",
      "license": "MIT"
    },
    "node_modules/@types/d3-ease": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/@types/d3-ease/-/d3-ease-3.0.2.tgz",
      "integrity": "sha512-NcV1JjO5oDzoK26oMzbILE6HW7uVXOHLQvHshBUW4UMdZGfiY6v5BeQwh9a9tCzv+CeefZQHJt5SRgK154RtiA==",
      "license": "MIT"
    },
    "node_modules/@types/d3-interpolate": {
      "version": "3.0.4",
      "resolved": "https://registry.npmjs.org/@types/d3-interpolate/-/d3-interpolate-3.0.4.tgz",
      "integrity": "sha512-mgLPETlrpVV1YRJIglr4Ez47g7Yxjl1lj7YKsiMCb27VJH9W8NVM6Bb9d8kkpG/uAQS5AmbA48q2IAolKKo1MA==",
      "license": "MIT",
      "dependencies": {
        "@types/d3-color": "*"
      }
    },
    "node_modules/@types/d3-path": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/@types/d3-path/-/d3-path-3.1.1.tgz",
      "integrity": "sha512-VMZBYyQvbGmWyWVea0EHs/BwLgxc+MKi1zLDCONksozI4YJMcTt8ZEuIR4Sb1MMTE8MMW49v0IwI5+b7RmfWlg==",
      "license": "MIT"
    },
    "node_modules/@types/d3-scale": {
      "version": "4.0.9",
      "resolved": "https://registry.npmjs.org/@types/d3-scale/-/d3-scale-4.0.9.tgz",
      "integrity": "sha512-dLmtwB8zkAeO/juAMfnV+sItKjlsw2lKdZVVy6LRr0cBmegxSABiLEpGVmSJJ8O08i4+sGR6qQtb6WtuwJdvVw==",
      "license": "MIT",
      "dependencies": {
        "@types/d3-time": "*"
      }
    },
    "node_modules/@types/d3-shape": {
      "version": "3.2.0",
      "resolved": "https://registry.npmjs.org/@types/d3-shape/-/d3-shape-3.2.0.tgz",
      "integrity": "sha512-kVd74ta9eof3eJOvbNd1vGKS/XERRyQbT26Og63hIsvDO84cjD5gEOhsXf26w3FSoNlPVz84DOFcKv/oou+fMw==",
      "license": "MIT",
      "dependencies": {
        "@types/d3-path": "*"
      }
    },
    "node_modules/@types/d3-time": {
      "version": "3.0.4",
      "resolved": "https://registry.npmjs.org/@types/d3-time/-/d3-time-3.0.4.tgz",
      "integrity": "sha512-yuzZug1nkAAaBlBBikKZTgzCeA+k1uy4ZFwWANOfKw5z5LRhV0gNA7gNkKm7HoK+HRN0wX3EkxGk0fpbWhmB7g==",
      "license": "MIT"
    },
    "node_modules/@types/d3-timer": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/@types/d3-timer/-/d3-timer-3.0.2.tgz",
      "integrity": "sha512-Ps3T8E8dZDam6fUyNiMkekK3XUsaUEik+idO9/YjPtfj2qruF8tFBXS7XhtE4iIXBLxhmLjP3SXpLhVf21I9Lw==",
      "license": "MIT"
    },
    "node_modules/@types/deep-eql": {
      "version": "4.0.2",
      "resolved": "https://registry.npmjs.org/@types/deep-eql/-/deep-eql-4.0.2.tgz",
      "integrity": "sha512-c9h9dVVMigMPc4bwTvC5dxqtqJZwQPePsWjPlpSOnojbor6pGqdk541lfA7AqFQr5pB1BRdq0juY9db81BwyFw==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/@types/estree": {
      "version": "1.0.9",
      "resolved": "https://registry.npmjs.org/@types/estree/-/estree-1.0.9.tgz",
      "integrity": "sha512-GhdPgy1el4/ImP05X05Uw4cw2/M93BCUmnEvWZNStlCzEKME4Fkk+YpoA5OiHNQmoS7Cafb8Xa3Pya8m1Qrzeg==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/@types/node": {
      "version": "26.6.11",
      "resolved": "https://registry.npmjs.org/@types/node/-/node-26.6.11.tgz",
      "integrity": "sha512-uUyQ2XLEz+EXh34lmS3GhKrkqn/8FU7KUiKRpk347At2bmnMVWss45yz8b4FG/tUtmV1tV/+TVkITItPROyeeQ==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "undici-types": "~8.9.0"
      }
    },
    "node_modules/@types/react": {
      "version": "19.3.3",
      "resolved": "https://registry.npmjs.org/@types/react/-/react-19.3.3.tgz",
      "integrity": "sha512-K8uWpJc4teiuOPdiP1umjeA9rGMgVPiXuoL66fcS1QlwBT1WMqY8PORmub9FadopIs+RCW6siYEs7Lpq+vDlog==",
      "devOptional": true,
      "license": "MIT",
      "dependencies": {
        "csstype": "^3.2.2"
      }
    },
    "node_modules/@types/react-dom": {
      "version": "19.3.0",
      "resolved": "https://registry.npmjs.org/@types/react-dom/-/react-dom-19.3.0.tgz",
      "integrity": "sha512-ZI7bU42mZXXKHn/qNLEw2IrbiINU7X5+vfgdixBHkCNpYWXjKgfQ/P+uyGb5CjOLB9UcnTeg3rylQtV2hym44Q==",
      "devOptional": true,
      "license": "MIT",
      "peerDependencies": {
        "@types/react": "^19.3.0"
      }
    },
    "node_modules/@types/triple-beam": {
      "version": "1.3.5",
      "resolved": "https://registry.npmjs.org/@types/triple-beam/-/triple-beam-1.3.5.tgz",
      "integrity": "sha512-6WaYesThRMCl19iryMYP7/x2OVgCtbIVflDGFpWnb9irXI3UjYE4AzmYuiUKY1AJstGijoY+MgUszMgRxIYTYw==",
      "license": "MIT"
    },
    "node_modules/@types/use-sync-external-store": {
      "version": "0.0.6",
      "resolved": "https://registry.npmjs.org/@types/use-sync-external-store/-/use-sync-external-store-0.0.6.tgz",
      "integrity": "sha512-zFDAD+tlpf2r4asuHEj0XH6pY6i0g5NeAHPn+15wk3BV6JA69eERFXC1gyGThDkVa1zCyKr5jox1+2LbV/AMLg==",
      "license": "MIT"
    },
    "node_modules/@typescript/typescript-aix-ppc64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-aix-ppc64/-/typescript-aix-ppc64-7.0.2.tgz",
      "integrity": "sha512-MTKKkWB7p/0E9xi1d1tHtZ5PiLkGEMIq88pK2CubZjOsLtYTLqhgIgi6zepFa+9GHZ6h05NMCkQxGKiPXMxXtQ==",
      "cpu": [
        "ppc64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "aix"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-darwin-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-darwin-arm64/-/typescript-darwin-arm64-7.0.2.tgz",
      "integrity": "sha512-gowzar9MwS/aRWp6f3a4KUqzRjAZjOsmGNCM6LcTgXum+dBfgsBVMN+AgvOCCbguXyick6LJhpBszxMebJ8syA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-darwin-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-darwin-x64/-/typescript-darwin-x64-7.0.2.tgz",
      "integrity": "sha512-SZ9xZInqApNlNGc9s0W1VSsktYSOe9cFqNOIqmN1Gs8SmkjKZYFt017G4VwPxASInODuAdbTW7sXiFUf893RgA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-freebsd-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-freebsd-arm64/-/typescript-freebsd-arm64-7.0.2.tgz",
      "integrity": "sha512-W5NH4y/J0plIIS5b2xvTEkU7JFxyqdMAOgf+Ilhl0vHQXKO5dZoxd+C/jEtq56c4F3wk71RB4BMRQ2XdI+bwYQ==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-freebsd-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-freebsd-x64/-/typescript-freebsd-x64-7.0.2.tgz",
      "integrity": "sha512-UMGDx5sTpzNw3WiPebH7l90IWfJggEd+egHt/q6p7/Cm3zqoV7VxkGXt+3DxPIw8CcmvAB0j3sVVfbhX+M4Tpw==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-arm": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-arm/-/typescript-linux-arm-7.0.2.tgz",
      "integrity": "sha512-gffT3xPz9sR7j/YJExkyPntrI0P2EP9XbOyWzth2/Gs0RstK+90RBcO0ncXoXy/beYll1SXw846Nf2zdnEz0QQ==",
      "cpu": [
        "arm"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-arm64/-/typescript-linux-arm64-7.0.2.tgz",
      "integrity": "sha512-Qh4eU4/y3yDjnfjjyPYihMj5/ODIlmt+Bzu17OI+fiSRDW57QmU5SiN63exPRNJPKUzcc1INa1NXdrJ+MqHjUQ==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-loong64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-loong64/-/typescript-linux-loong64-7.0.2.tgz",
      "integrity": "sha512-uEHck9i8hoAzXPiYRib1O7miOnz23SxIeVl6F4LXox+qov1K35jHcEW6VHKvZI+pyvl7fZEP4MCU5LYvIq1GuQ==",
      "cpu": [
        "loong64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-mips64el": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-mips64el/-/typescript-linux-mips64el-7.0.2.tgz",
      "integrity": "sha512-R4KvAMnE43W5Qeqb0Ly56O3mWMWIAgsMyz36DCaycd5nbg/9kzm0liw3JocfRqyJY0KPmzFjbswozXyW0DnIYA==",
      "cpu": [
        "mips64el"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-ppc64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-ppc64/-/typescript-linux-ppc64-7.0.2.tgz",
      "integrity": "sha512-DORx5b3sd/4S7eayxm4FQv+A7CrkUIGRaHiwI8oiHTAI1fAPWhF4J0vAlkC8biAlHSVVwxMQ3tjZ2/DVbnQiiA==",
      "cpu": [
        "ppc64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-riscv64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-riscv64/-/typescript-linux-riscv64-7.0.2.tgz",
      "integrity": "sha512-wf0jqEDOjrPRnKwYRyyJDRo11KMbvMFrU+q4zqKyChODBzvlkbhNQfKvLxQCcwTpdDaXSHZTVuh0JoCrKCUMHQ==",
      "cpu": [
        "riscv64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-s390x": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-s390x/-/typescript-linux-s390x-7.0.2.tgz",
      "integrity": "sha512-IkwJc3L7yhytWd/ewjyxNDfOmswCm9GWMJT/ue/dU4aZNbwZeYAetq42VyLmsmSjvoX7z74X6ZaYCtzAr0EuGw==",
      "cpu": [
        "s390x"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-linux-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-linux-x64/-/typescript-linux-x64-7.0.2.tgz",
      "integrity": "sha512-EYdf2cNg7rgCWJnxCdJ+F3V39O8ihb37eHAu1LK8oAFizgTQbPOK7zHHXbPt8rX24COqODXeI3sIf0fCXG7H/A==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-netbsd-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-netbsd-arm64/-/typescript-netbsd-arm64-7.0.2.tgz",
      "integrity": "sha512-+polYF4MF04aPpO5FTkHran9yUQDSXqy5GiSDKpsll5jy3l3+g9QLhpf39T+ePtefhXLOGrLl0QIjkQP6VnelA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "netbsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-netbsd-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-netbsd-x64/-/typescript-netbsd-x64-7.0.2.tgz",
      "integrity": "sha512-8YIT0EHM/3dq10ZOVF/A7pc/YSMtbcecct4rWtexrnSCHOPcpC2KTLXfTCR6vDpnSiY12heNb1GiN/wu+T/FyA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "netbsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-openbsd-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-openbsd-arm64/-/typescript-openbsd-arm64-7.0.2.tgz",
      "integrity": "sha512-APT8+ClYnuYm1u9+kgGXoMj2VzWzcymwh2gNSQVySHfkRDGOTVkoWLjCmOQSaO+PoqQ57B0flRp9SA+7GnnkzQ==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "openbsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-openbsd-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-openbsd-x64/-/typescript-openbsd-x64-7.0.2.tgz",
      "integrity": "sha512-yX7s+Q0Dln0Dt9tEzZsAjXXR/+ytBM7AlglaqyeMPxQszJ1JhlJdZ6jLA+IzldHtflX81em7lDao1xXu+aRRkg==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "openbsd"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-sunos-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-sunos-x64/-/typescript-sunos-x64-7.0.2.tgz",
      "integrity": "sha512-dLJDGaLZ1D4HPQn62u1n8mBDkJREwMsAkCdkwd4Ieqw+x3TUyTsqY0YiBCtE6H6OzzgGk3iuZ3vFWRS+E8/d1g==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "sunos"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-win32-arm64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-win32-arm64/-/typescript-win32-arm64-7.0.2.tgz",
      "integrity": "sha512-Gyl1Vy6OsWesLzmq+EP0Fb7b4Nid5232AvcA2SFcdYreldpNtYFFofPjnt62y9hQy7VTaZp65ICJjuAQRaVcIQ==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typescript/typescript-win32-x64": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/@typescript/typescript-win32-x64/-/typescript-win32-x64-7.0.2.tgz",
      "integrity": "sha512-0BQ3HkAHHlKLSp1qRvf3SUhGpGsDuhB/jgFw75guyqbxJqEaS0Cw/VFO8i2nHglJUzQCRtMMR/IBAKE3ETMC4g==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "Apache-2.0",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=16.20.0"
      }
    },
    "node_modules/@typespec/ts-http-runtime": {
      "version": "0.3.6",
      "resolved": "https://registry.npmjs.org/@typespec/ts-http-runtime/-/ts-http-runtime-0.3.6.tgz",
      "integrity": "sha512-jIXhD0eWQ1JA6ln/5Dltyx22UxWNrw0hZmhy2rlv6m6KgF7kplHx3g0fzi09lNmTJQRR91OlemYp3xFnvDK9og==",
      "license": "MIT",
      "dependencies": {
        "http-proxy-agent": "^7.0.0",
        "https-proxy-agent": "^7.0.0",
        "tslib": "^2.6.2"
      },
      "engines": {
        "node": ">=20.0.0"
      }
    },
    "node_modules/@vitest/expect": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/expect/-/expect-4.1.11.tgz",
      "integrity": "sha512-VX2x5vNJXET47KAFzwERI+KRMtTTCSWTfSMKsW7JsUsXV4psq++e3DvZpuTDOpHcxytiDs6p2nhVb2tVDiiUYw==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@standard-schema/spec": "^1.1.0",
        "@types/chai": "^5.2.2",
        "@vitest/spy": "4.1.11",
        "@vitest/utils": "4.1.11",
        "chai": "^6.2.2",
        "tinyrainbow": "^3.1.0"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/@vitest/mocker": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/mocker/-/mocker-4.1.11.tgz",
      "integrity": "sha512-2XJVD55d1o5AZous5CCGKS74g/riOj9odEt2bQpCVZeblHyHdnMeFl4jl0XjU21stf4mbjUkew2eXQZt65g5CQ==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@vitest/spy": "4.1.11",
        "estree-walker": "^3.0.3",
        "magic-string": "^0.30.21"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      },
      "peerDependencies": {
        "msw": "^2.4.9",
        "vite": "^6.0.0 || ^7.0.0 || ^8.0.0"
      },
      "peerDependenciesMeta": {
        "msw": {
          "optional": true
        },
        "vite": {
          "optional": true
        }
      }
    },
    "node_modules/@vitest/pretty-format": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/pretty-format/-/pretty-format-4.1.11.tgz",
      "integrity": "sha512-yiZzPbGTS9Sr/JpFl8zHrcIkAofNbFV6k21vIgQN/cY/oxZeXhJv5sc/MBJ5jFKWmWs+oJHw0UXLZjmf931+Vw==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "tinyrainbow": "^3.1.0"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/@vitest/runner": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/runner/-/runner-4.1.11.tgz",
      "integrity": "sha512-LztvUgdwMNJMIkj3hQnnxiC2Xy1zNxq928W/xhjCLaNCzqTZOudjwbQf6v9IntZGPw132i2Lq2rgTRZHD3JHNw==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@vitest/utils": "4.1.11",
        "pathe": "^2.0.3"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/@vitest/snapshot": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/snapshot/-/snapshot-4.1.11.tgz",
      "integrity": "sha512-pN7ikn1ON7h8ee4gIAp4AzyK+zBtJPzVbqOgu5LCEh4VaJVbPQcgYQYJIMGQPXVeJJq1fnfazis7a5pFNPahog==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@vitest/pretty-format": "4.1.11",
        "@vitest/utils": "4.1.11",
        "magic-string": "^0.30.21",
        "pathe": "^2.0.3"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/@vitest/spy": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/spy/-/spy-4.1.11.tgz",
      "integrity": "sha512-apNa/prQy2qCeywhnixOHPRCgGNhvg7T4Dapfl1GahLp/R+uhBm5cPyFoNVyqsNd2h1nJxL6BqqdIjiABL60YA==",
      "dev": true,
      "license": "MIT",
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/@vitest/utils": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/@vitest/utils/-/utils-4.1.11.tgz",
      "integrity": "sha512-zTCVGpyFsGWBhllOyKlTw/vnr6D9qxsfSDyfbyZmTyjHw5N/VuvzHpHoQjm2ZJzn4RJgx5w4r7V0er69CmLgPQ==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@vitest/pretty-format": "4.1.11",
        "convert-source-map": "^2.0.0",
        "tinyrainbow": "^3.1.0"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      }
    },
    "node_modules/agent-base": {
      "version": "7.1.4",
      "resolved": "https://registry.npmjs.org/agent-base/-/agent-base-7.1.4.tgz",
      "integrity": "sha512-MnA+YT8fwfJPgBx3m60MNqakm30XOkyIoH1y6huTQvC0PwZG7ki8NacLBcrPbNoo8vEZy7Jpuk7+jMO+CUovTQ==",
      "license": "MIT",
      "engines": {
        "node": ">= 14"
      }
    },
    "node_modules/anynum": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/anynum/-/anynum-1.0.0.tgz",
      "integrity": "sha512-xjR9/zBVnUOP6ztMIIgShjsxui80nQUQH+5xJnvrYLs+90bF25/KJqaAi8mk+B4RDtX1Nspi6fmp4YTEts8SfA==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT"
    },
    "node_modules/aria-hidden": {
      "version": "1.2.6",
      "resolved": "https://registry.npmjs.org/aria-hidden/-/aria-hidden-1.2.6.tgz",
      "integrity": "sha512-ik3ZgC9dY/lYVVM++OISsaYDeg1tb0VtP5uL3ouh1koGOaUMDPpbFIei4JkFimWUFPn90sbMNMXQAIVOlnYKJA==",
      "license": "MIT",
      "dependencies": {
        "tslib": "^2.0.0"
      },
      "engines": {
        "node": ">=10"
      }
    },
    "node_modules/asn1.js": {
      "version": "5.4.1",
      "resolved": "https://registry.npmjs.org/asn1.js/-/asn1.js-5.4.1.tgz",
      "integrity": "sha512-+I//4cYPccV8LdmBLiX8CYvf9Sp3vQsrqu2QNXRcrbiWvcx/UdlFiqUJJzxRQxgsZmvhXhn4cSKeSmoFjVdupA==",
      "license": "MIT",
      "dependencies": {
        "bn.js": "^4.0.0",
        "inherits": "^2.0.1",
        "minimalistic-assert": "^1.0.0",
        "safer-buffer": "^2.1.0"
      }
    },
    "node_modules/asn1.js-rfc2560": {
      "version": "5.0.1",
      "resolved": "https://registry.npmjs.org/asn1.js-rfc2560/-/asn1.js-rfc2560-5.0.1.tgz",
      "integrity": "sha512-1PrVg6kuBziDN3PGFmRk3QrjpKvP9h/Hv5yMrFZvC1kpzP6dQRzf5BpKstANqHBkaOUmTpakJWhicTATOA/SbA==",
      "license": "MIT",
      "dependencies": {
        "asn1.js-rfc5280": "^3.0.0"
      },
      "peerDependencies": {
        "asn1.js": "^5.0.0"
      }
    },
    "node_modules/asn1.js-rfc5280": {
      "version": "3.0.0",
      "resolved": "https://registry.npmjs.org/asn1.js-rfc5280/-/asn1.js-rfc5280-3.0.0.tgz",
      "integrity": "sha512-Y2LZPOWeZ6qehv698ZgOGGCZXBQShObWnGthTrIFlIQjuV1gg2B8QOhWFRExq/MR1VnPpIIe7P9vX2vElxv+Pg==",
      "license": "MIT",
      "dependencies": {
        "asn1.js": "^5.0.0"
      }
    },
    "node_modules/assertion-error": {
      "version": "2.0.1",
      "resolved": "https://registry.npmjs.org/assertion-error/-/assertion-error-2.0.1.tgz",
      "integrity": "sha512-Izi8RQcffqCeNVgFigKli1ssklIbpHnCYc6AknXGYoB6grJqyeby7jv12JUQgmTAnIDnbck1uxksT4dzN3PWBA==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/async": {
      "version": "3.2.6",
      "resolved": "https://registry.npmjs.org/async/-/async-3.2.6.tgz",
      "integrity": "sha512-htCUDlxyyCLMgaM3xXg0C0LW2xqfuQ6p05pCEIsXuyQ+a1koYKTuBMzRNwmybfLgvJDMd0r1LTn4+E0Ti6C2AA==",
      "license": "MIT"
    },
    "node_modules/asynckit": {
      "version": "0.4.0",
      "resolved": "https://registry.npmjs.org/asynckit/-/asynckit-0.4.0.tgz",
      "integrity": "sha512-Oei9OH4tRh0YqU3GxhX79dM/mwVgvbZJaSNaRk+bshkj0S5cfHcgYakreBjrHwatXKbz+IoIdYLxrKim2MjW0Q==",
      "license": "MIT"
    },
    "node_modules/axios": {
      "version": "1.18.0",
      "resolved": "https://registry.npmjs.org/axios/-/axios-1.18.0.tgz",
      "integrity": "sha512-E32NzpYKp++W7XRe52rHiXV2ehxmh3wbdgO7MHeFM+vqxLBYHzt0ElkiImtOBxtOmyp0yoC8C6uESVV84Y2/hw==",
      "license": "MIT",
      "dependencies": {
        "follow-redirects": "^1.16.0",
        "form-data": "^4.0.5",
        "https-proxy-agent": "^5.0.1",
        "proxy-from-env": "^2.1.0"
      }
    },
    "node_modules/axios/node_modules/agent-base": {
      "version": "6.0.2",
      "resolved": "https://registry.npmjs.org/agent-base/-/agent-base-6.0.2.tgz",
      "integrity": "sha512-RZNwNclF7+MS/8bDg70amg32dyeZGZxiDuQmZxKLAlQjr3jGyLx+4Kkk58UO7D2QdgFIQCovuSuZESne6RG6XQ==",
      "license": "MIT",
      "dependencies": {
        "debug": "4"
      },
      "engines": {
        "node": ">= 6.0.0"
      }
    },
    "node_modules/axios/node_modules/https-proxy-agent": {
      "version": "5.0.1",
      "resolved": "https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-5.0.1.tgz",
      "integrity": "sha512-dFcAjpTQFgoLMzC2VwU+C/CbS7uRL0lWmxDITmqm7C+7F0Odmj6s9l6alZc6AELXhrnggM2CeWSXHGOdX2YtwA==",
      "license": "MIT",
      "dependencies": {
        "agent-base": "6",
        "debug": "4"
      },
      "engines": {
        "node": ">= 6"
      }
    },
    "node_modules/base64-js": {
      "version": "1.5.1",
      "resolved": "https://registry.npmjs.org/base64-js/-/base64-js-1.5.1.tgz",
      "integrity": "sha512-AKpaYlHn8t4SVbOHCy+b5+KKgvR4vrsD8vbvrbiQJps7fKDTkjkDry6ji0rUJjC0kzbNePLwzxq8iypo41qeWA==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/feross"
        },
        {
          "type": "patreon",
          "url": "https://www.patreon.com/feross"
        },
        {
          "type": "consulting",
          "url": "https://feross.org/support"
        }
      ],
      "license": "MIT"
    },
    "node_modules/baseline-browser-mapping": {
      "version": "2.10.37",
      "resolved": "https://registry.npmjs.org/baseline-browser-mapping/-/baseline-browser-mapping-2.10.37.tgz",
      "integrity": "sha512-girxaJ7WZssDOFhzCGZTDKoTa1gk6A1TbflaYTpykLJ4UU9Fz9kx1aREM8JCuoVHbL8X8T/mJg7w2oYSq72Oig==",
      "license": "Apache-2.0",
      "bin": {
        "baseline-browser-mapping": "dist/cli.cjs"
      },
      "engines": {
        "node": ">=6.0.0"
      }
    },
    "node_modules/big-integer": {
      "version": "1.6.52",
      "resolved": "https://registry.npmjs.org/big-integer/-/big-integer-1.6.52.tgz",
      "integrity": "sha512-QxD8cf2eVqJOOz63z6JIN9BzvVs/dlySa5HGSBH5xtR8dPteIRQnBxxKqkNTiT6jbDTF6jAfrd4oMcND9RGbQg==",
      "license": "Unlicense",
      "engines": {
        "node": ">=0.6"
      }
    },
    "node_modules/bignumber.js": {
      "version": "9.3.1",
      "resolved": "https://registry.npmjs.org/bignumber.js/-/bignumber.js-9.3.1.tgz",
      "integrity": "sha512-Ko0uX15oIUS7wJ3Rb30Fs6SkVbLmPBAKdlm7q9+ak9bbIeFf0MwuBsQV6z7+X768/cHsfg+WlysDWJcmthjsjQ==",
      "license": "MIT",
      "engines": {
        "node": "*"
      }
    },
    "node_modules/bn.js": {
      "version": "4.12.3",
      "resolved": "https://registry.npmjs.org/bn.js/-/bn.js-4.12.3.tgz",
      "integrity": "sha512-fGTi3gxV/23FTYdAoUtLYp6qySe2KE3teyZitipKNRuVYcBkoP/bB3guXN/XVKUe9mxCHXnc9C4ocyz8OmgN0g==",
      "license": "MIT"
    },
    "node_modules/bowser": {
      "version": "2.14.1",
      "resolved": "https://registry.npmjs.org/bowser/-/bowser-2.14.1.tgz",
      "integrity": "sha512-tzPjzCxygAKWFOJP011oxFHs57HzIhOEracIgAePE4pqB3LikALKnSzUyU4MGs9/iCEUuHlAJTjTc5M+u7YEGg==",
      "license": "MIT"
    },
    "node_modules/buffer-equal-constant-time": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/buffer-equal-constant-time/-/buffer-equal-constant-time-1.0.1.tgz",
      "integrity": "sha512-zRpUiDwd/xk6ADqPMATG8vc9VPrkck7T07OIx0gnjmJAnHnTVXNQG3vfvWNuiZIkwu9KrKdA1iJKfsfTVxE6NA==",
      "license": "BSD-3-Clause"
    },
    "node_modules/bundle-name": {
      "version": "4.1.0",
      "resolved": "https://registry.npmjs.org/bundle-name/-/bundle-name-4.1.0.tgz",
      "integrity": "sha512-tjwM5exMg6BGRI+kNmTntNsvdZS1X8BFYS6tnJ2hdH0kVxM6/eVZ2xy+FqStSWvYmtfFMDLIxurorHwDKfDz5Q==",
      "license": "MIT",
      "dependencies": {
        "run-applescript": "^7.0.0"
      },
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/call-bind-apply-helpers": {
      "version": "1.0.2",
      "resolved": "https://registry.npmjs.org/call-bind-apply-helpers/-/call-bind-apply-helpers-1.0.2.tgz",
      "integrity": "sha512-Sp1ablJ0ivDkSzjcaJdxEunN5/XvksFJ2sMBFfq6x0ryhQV/2b/KwFe21cMpmHtPOSij8K99/wSfoEuTObmuMQ==",
      "license": "MIT",
      "dependencies": {
        "es-errors": "^1.3.0",
        "function-bind": "^1.1.2"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/caniuse-lite": {
      "version": "1.0.30001799",
      "resolved": "https://registry.npmjs.org/caniuse-lite/-/caniuse-lite-1.0.30001799.tgz",
      "integrity": "sha512-hG1bReV+OUU+MOqK4t/ZWI0tZOyz3rqS9XuhOUz1cIcbwBKjOyJEJuw9ER5JuNyqxNk8u/JUVbGibBOL1yrjFw==",
      "funding": [
        {
          "type": "opencollective",
          "url": "https://opencollective.com/browserslist"
        },
        {
          "type": "tidelift",
          "url": "https://tidelift.com/funding/github/npm/caniuse-lite"
        },
        {
          "type": "github",
          "url": "https://github.com/sponsors/ai"
        }
      ],
      "license": "CC-BY-4.0"
    },
    "node_modules/chai": {
      "version": "6.2.2",
      "resolved": "https://registry.npmjs.org/chai/-/chai-6.2.2.tgz",
      "integrity": "sha512-NUPRluOfOiTKBKvWPtSD4PhFvWCqOi0BGStNWs57X9js7XGTprSmFoz5F0tWhR4WPjNeR9jXqdC7/UpSJTnlRg==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/class-variance-authority": {
      "version": "0.7.1",
      "resolved": "https://registry.npmjs.org/class-variance-authority/-/class-variance-authority-0.7.1.tgz",
      "integrity": "sha512-Ka+9Trutv7G8M6WT6SeiRWz792K5qEqIGEGzXKhAE6xOWAY6pPH8U+9IY3oCMv6kqTmLsv7Xh/2w2RigkePMsg==",
      "license": "Apache-2.0",
      "dependencies": {
        "clsx": "^2.1.1"
      },
      "funding": {
        "url": "https://polar.sh/cva"
      }
    },
    "node_modules/client-only": {
      "version": "0.0.1",
      "resolved": "https://registry.npmjs.org/client-only/-/client-only-0.0.1.tgz",
      "integrity": "sha512-IV3Ou0jSMzZrd3pZ48nLkT9DA7Ag1pnPzaiQhpW7c3RbcqqzvzzVu+L8gfqMp/8IM2MQtSiqaCxrrcfu8I8rMA==",
      "license": "MIT"
    },
    "node_modules/clsx": {
      "version": "2.1.1",
      "resolved": "https://registry.npmjs.org/clsx/-/clsx-2.1.1.tgz",
      "integrity": "sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==",
      "license": "MIT",
      "engines": {
        "node": ">=6"
      }
    },
    "node_modules/color": {
      "version": "5.0.3",
      "resolved": "https://registry.npmjs.org/color/-/color-5.0.3.tgz",
      "integrity": "sha512-ezmVcLR3xAVp8kYOm4GS45ZLLgIE6SPAFoduLr6hTDajwb3KZ2F46gulK3XpcwRFb5KKGCSezCBAY4Dw4HsyXA==",
      "license": "MIT",
      "dependencies": {
        "color-convert": "^3.1.3",
        "color-string": "^2.1.3"
      },
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/color-convert": {
      "version": "3.1.3",
      "resolved": "https://registry.npmjs.org/color-convert/-/color-convert-3.1.3.tgz",
      "integrity": "sha512-fasDH2ont2GqF5HpyO4w0+BcewlhHEZOFn9c1ckZdHpJ56Qb7MHhH/IcJZbBGgvdtwdwNbLvxiBEdg336iA9Sg==",
      "license": "MIT",
      "dependencies": {
        "color-name": "^2.0.0"
      },
      "engines": {
        "node": ">=14.6"
      }
    },
    "node_modules/color-name": {
      "version": "2.1.0",
      "resolved": "https://registry.npmjs.org/color-name/-/color-name-2.1.0.tgz",
      "integrity": "sha512-1bPaDNFm0axzE4MEAzKPuqKWeRaT43U/hyxKPBdqTfmPF+d6n7FSoTFxLVULUJOmiLp01KjhIPPH+HrXZJN4Rg==",
      "license": "MIT",
      "engines": {
        "node": ">=12.20"
      }
    },
    "node_modules/color-string": {
      "version": "2.1.4",
      "resolved": "https://registry.npmjs.org/color-string/-/color-string-2.1.4.tgz",
      "integrity": "sha512-Bb6Cq8oq0IjDOe8wJmi4JeNn763Xs9cfrBcaylK1tPypWzyoy2G3l90v9k64kjphl/ZJjPIShFztenRomi8WTg==",
      "license": "MIT",
      "dependencies": {
        "color-name": "^2.0.0"
      },
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/combined-stream": {
      "version": "1.0.8",
      "resolved": "https://registry.npmjs.org/combined-stream/-/combined-stream-1.0.8.tgz",
      "integrity": "sha512-FQN4MRfuJeHf7cBbBMJFXhKSDq+2kAArBlmRBvcvFE5BB1HZKXtSFASDhdlz9zOYwxh8lDdnvmMOe/+5cdoEdg==",
      "license": "MIT",
      "dependencies": {
        "delayed-stream": "~1.0.0"
      },
      "engines": {
        "node": ">= 0.8"
      }
    },
    "node_modules/convert-source-map": {
      "version": "2.0.0",
      "resolved": "https://registry.npmjs.org/convert-source-map/-/convert-source-map-2.0.0.tgz",
      "integrity": "sha512-Kvp459HrV2FEJ1CAsi1Ku+MY3kasH19TFykTz2xWmMeq6bk2NU3XXvfJ+Q61m0xktWwt+1HSYf3JZsTms3aRJg==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/csstype": {
      "version": "3.2.3",
      "resolved": "https://registry.npmjs.org/csstype/-/csstype-3.2.3.tgz",
      "integrity": "sha512-z1HGKcYy2xA8AGQfwrn0PAy+PB7X/GSj3UVJW9qKyn43xWa+gl5nXmU4qqLMRzWVLFC8KusUX8T/0kCiOYpAIQ==",
      "devOptional": true,
      "license": "MIT"
    },
    "node_modules/d3-array": {
      "version": "3.2.5",
      "resolved": "https://registry.npmjs.org/d3-array/-/d3-array-3.2.5.tgz",
      "integrity": "sha512-Th8qGXoBalmWsstpkuhmBuTsBQIFqYOJtjlBvNVvBfJ8E3uYusBUwUR8HU20U0qKKQkgCvKyR1YjiozWadk5QA==",
      "license": "ISC",
      "dependencies": {
        "internmap": "1 - 2"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-color": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/d3-color/-/d3-color-3.1.1.tgz",
      "integrity": "sha512-lfab8x0Bj0UO7SNsY8dZSbNIA6ipbkE3X0NG9nqjCu6CfCHZseuDnOSJY7hidKrjpP++i1M2qT+FlAdPKYRilA==",
      "license": "ISC",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-ease": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/d3-ease/-/d3-ease-3.0.2.tgz",
      "integrity": "sha512-B5znKqRmKROAN4oHWQ50W/qisVjA9GXh2WMsVKdFVp4DxWmcrOsweqgUOUVsv5th96kwaZlokU6SlV4J3gak1w==",
      "license": "BSD-3-Clause",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-format": {
      "version": "3.1.3",
      "resolved": "https://registry.npmjs.org/d3-format/-/d3-format-3.1.3.tgz",
      "integrity": "sha512-+F+/49swqmGuQJmSKnVMIDH/QkEFV5li9QRj0xm/KhyAUBv099O5PrvpQFxBp24PYph17Mnvt9mjKQV0ii0nMA==",
      "license": "ISC",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-interpolate": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/d3-interpolate/-/d3-interpolate-3.0.2.tgz",
      "integrity": "sha512-IRzGU62DtxhvsnSTWMQIdnoZ6gA+BCWwBon1EJI6SjoN595799b6z/QRBzXfFhE8iupUPp3042yBNo0STPqnzQ==",
      "license": "ISC",
      "dependencies": {
        "d3-color": "1 - 3"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-path": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/d3-path/-/d3-path-3.1.1.tgz",
      "integrity": "sha512-jsbgV8zIT38ReB9O7X7gcLndTQRONSqNNd+oGIaTBdUug4r5jFmp0N6RY9R5GWbdUDucn0qoTGyfjapT4tDhcg==",
      "license": "ISC",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-scale": {
      "version": "4.0.3",
      "resolved": "https://registry.npmjs.org/d3-scale/-/d3-scale-4.0.3.tgz",
      "integrity": "sha512-66cWobCNzcMvlfoaDHCxuIv9TBUWG1BLOWdv9kHHFuCr1JdqAWPvTmsaEYDD5NRMyWZ5+7u0GqiCDfMXMqh3hg==",
      "license": "ISC",
      "dependencies": {
        "d3-array": "2.10.0 - 3",
        "d3-format": "1 - 3",
        "d3-interpolate": "1.2.0 - 3",
        "d3-time": "2.1.1 - 3",
        "d3-time-format": "2 - 4"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-shape": {
      "version": "3.2.1",
      "resolved": "https://registry.npmjs.org/d3-shape/-/d3-shape-3.2.1.tgz",
      "integrity": "sha512-dm2o+lbKdzg9tY7GEag/dB9hcbodLfwkE/DkvqbELJXaMz0yKzWWhZqhbI7CKubukA7HnRyz0avdtvi7EPxPvw==",
      "license": "ISC",
      "dependencies": {
        "d3-path": "^3.1.1"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-time": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/d3-time/-/d3-time-3.1.1.tgz",
      "integrity": "sha512-Ze7rjrhMzdeulh0/hjcfFj7XLAHOfowtEMfsoG6DU866HPynQNW7Wfen6hzXcqKTv8XzxvF6Hzr5XD6bMHr2ug==",
      "license": "ISC",
      "dependencies": {
        "d3-array": "2 - 3"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-time-format": {
      "version": "4.1.1",
      "resolved": "https://registry.npmjs.org/d3-time-format/-/d3-time-format-4.1.1.tgz",
      "integrity": "sha512-22XaqjyCjpqgda20erhsOjGmC3vvYwTNYniKAd45W5UWLDF43moeOuV9qYpRqobIlsnK0UhnKZjUUJm3VgORUA==",
      "license": "ISC",
      "dependencies": {
        "d3-time": "1 - 3"
      },
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/d3-timer": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/d3-timer/-/d3-timer-3.0.2.tgz",
      "integrity": "sha512-1Il1aliroVSErrv5aulRBxAY+7+DnaoLIWGd1C6SsBTWDeobWiP/V69vwb8vT6abR1kKwaNe1196pmaQ1fK90A==",
      "license": "ISC",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/data-uri-to-buffer": {
      "version": "4.0.1",
      "resolved": "https://registry.npmjs.org/data-uri-to-buffer/-/data-uri-to-buffer-4.0.1.tgz",
      "integrity": "sha512-0R9ikRb668HB7QDxT1vkpuUBtqc53YyAwMwGeUFKRojY/NWKvdZ+9UYtRfGmhqNbRkTSVpMbmyhXipFFv2cb/A==",
      "license": "MIT",
      "engines": {
        "node": ">= 12"
      }
    },
    "node_modules/debug": {
      "version": "4.4.3",
      "resolved": "https://registry.npmjs.org/debug/-/debug-4.4.3.tgz",
      "integrity": "sha512-RGwwWnwQvkVfavKVt22FGLw+xYSdzARwm0ru6DhTVA3umU5hZc28V3kO4stgYryrTlLpuvgI9GiijltAjNbcqA==",
      "license": "MIT",
      "dependencies": {
        "ms": "^2.1.3"
      },
      "engines": {
        "node": ">=6.0"
      },
      "peerDependenciesMeta": {
        "supports-color": {
          "optional": true
        }
      }
    },
    "node_modules/decimal.js-light": {
      "version": "2.5.1",
      "resolved": "https://registry.npmjs.org/decimal.js-light/-/decimal.js-light-2.5.1.tgz",
      "integrity": "sha512-qIMFpTMZmny+MMIitAB6D7iVPEorVw6YQRWkvarTkT4tBeSLLiHzcwj6q0MmYSFCiVpiqPJTJEYIrpcPzVEIvg==",
      "license": "MIT"
    },
    "node_modules/default-browser": {
      "version": "5.5.0",
      "resolved": "https://registry.npmjs.org/default-browser/-/default-browser-5.5.0.tgz",
      "integrity": "sha512-H9LMLr5zwIbSxrmvikGuI/5KGhZ8E2zH3stkMgM5LpOWDutGM2JZaj460Udnf1a+946zc7YBgrqEWwbk7zHvGw==",
      "license": "MIT",
      "dependencies": {
        "bundle-name": "^4.1.0",
        "default-browser-id": "^5.0.0"
      },
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/default-browser-id": {
      "version": "5.0.1",
      "resolved": "https://registry.npmjs.org/default-browser-id/-/default-browser-id-5.0.1.tgz",
      "integrity": "sha512-x1VCxdX4t+8wVfd1so/9w+vQ4vx7lKd2Qp5tDRutErwmR85OgmfX7RlLRMWafRMY7hbEiXIbudNrjOAPa/hL8Q==",
      "license": "MIT",
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/define-lazy-prop": {
      "version": "3.0.0",
      "resolved": "https://registry.npmjs.org/define-lazy-prop/-/define-lazy-prop-3.0.0.tgz",
      "integrity": "sha512-N+MeXYoqr3pOgn8xfyRPREN7gHakLYjhsHhWGT3fWAiL4IkAt0iDw14QiiEm2bE30c5XX5q0FtAA3CK5f9/BUg==",
      "license": "MIT",
      "engines": {
        "node": ">=12"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/delayed-stream": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/delayed-stream/-/delayed-stream-1.0.0.tgz",
      "integrity": "sha512-ZySD7Nf91aLB0RxL4KGrKHBXl7Eds1DAmEdcoVawXnLD7SDhpNgtuII2aAkg7a7QS41jxPSZ17p4VdGnMHk3MQ==",
      "license": "MIT",
      "engines": {
        "node": ">=0.4.0"
      }
    },
    "node_modules/detect-libc": {
      "version": "2.1.2",
      "resolved": "https://registry.npmjs.org/detect-libc/-/detect-libc-2.1.2.tgz",
      "integrity": "sha512-Btj2BOOO83o3WyH59e8MgXsxEQVcarkUOpEYrubB0urwnN10yQ364rsiByU11nZlqWYZm05i/of7io4mzihBtQ==",
      "license": "Apache-2.0",
      "engines": {
        "node": ">=8"
      }
    },
    "node_modules/detect-node-es": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/detect-node-es/-/detect-node-es-1.1.0.tgz",
      "integrity": "sha512-ypdmJU/TbBby2Dxibuv7ZLW3Bs1QEmM7nHjEANfohJLvE0XVujisn1qPJcZxg+qDucsr+bP6fLD1rPS3AhJ7EQ==",
      "license": "MIT"
    },
    "node_modules/dunder-proto": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/dunder-proto/-/dunder-proto-1.0.1.tgz",
      "integrity": "sha512-KIN/nDJBQRcXw0MLVhZE9iQHmG68qAVIBg9CqmUYjmQIhgij9U5MFvrqkUL5FbtyyzZuOeOt0zdeRe4UY7ct+A==",
      "license": "MIT",
      "dependencies": {
        "call-bind-apply-helpers": "^1.0.1",
        "es-errors": "^1.3.0",
        "gopd": "^1.2.0"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/ecdsa-sig-formatter": {
      "version": "1.0.11",
      "resolved": "https://registry.npmjs.org/ecdsa-sig-formatter/-/ecdsa-sig-formatter-1.0.11.tgz",
      "integrity": "sha512-nagl3RYrbNv6kQkeJIpt6NJZy8twLB/2vtz6yN9Z4vRKHN4/QZJIEbqohALSgwKdnksuY3k5Addp5lg8sVoVcQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "safe-buffer": "^5.0.1"
      }
    },
    "node_modules/enabled": {
      "version": "2.0.0",
      "resolved": "https://registry.npmjs.org/enabled/-/enabled-2.0.0.tgz",
      "integrity": "sha512-AKrN98kuwOzMIdAizXGI86UFBoo26CL21UM763y1h/GMSJ4/OHU9k2YlsmBpyScFo/wbLzWQJBMCW4+IO3/+OQ==",
      "license": "MIT"
    },
    "node_modules/enhanced-resolve": {
      "version": "5.26.1",
      "resolved": "https://registry.npmjs.org/enhanced-resolve/-/enhanced-resolve-5.26.1.tgz",
      "integrity": "sha512-PPnnSJq3azKOIewXR/uppBV/6h98dprBJ/WaQ9Qgj10xX1lJLNfg+XShpbsrSqcDSy2yYYyhfXM1wWhftqgyzw==",
      "license": "MIT",
      "dependencies": {
        "graceful-fs": "^4.2.4",
        "tapable": "^2.3.3"
      },
      "engines": {
        "node": ">=10.13.0"
      }
    },
    "node_modules/es-define-property": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/es-define-property/-/es-define-property-1.0.1.tgz",
      "integrity": "sha512-e3nRfgfUZ4rNGL232gUgX06QNyyez04KdjFrF+LTRoOXmrOgFKDg4BCdsjW8EnT69eqdYGmRpJwiPVYNrCaW3g==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/es-errors": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/es-errors/-/es-errors-1.3.0.tgz",
      "integrity": "sha512-Zf5H2Kxt2xjTvbJvP2ZWLEICxA6j+hAmMzIlypy4xcBg1vKVnx89Wy0GbS+kf5cwCVFFzdCFh2XSCFNULS6csw==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/es-module-lexer": {
      "version": "2.1.0",
      "resolved": "https://registry.npmjs.org/es-module-lexer/-/es-module-lexer-2.1.0.tgz",
      "integrity": "sha512-n27zTYMjYu1aj4MjCWzSP7G9r75utsaoc8m61weK+W8JMBGGQybd43GstCXZ3WNmSFtGT9wi59qQTW6mhTR5LQ==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/es-object-atoms": {
      "version": "1.1.2",
      "resolved": "https://registry.npmjs.org/es-object-atoms/-/es-object-atoms-1.1.2.tgz",
      "integrity": "sha512-HWcBoN6NileqtSydK2FqHbS/LoDd2pqrnQHLyJzBj4kOp/ky2MWMN694xOfkK8/SnUsW2DH7EfyVlydKCsm1Zw==",
      "license": "MIT",
      "dependencies": {
        "es-errors": "^1.3.0"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/es-set-tostringtag": {
      "version": "2.1.0",
      "resolved": "https://registry.npmjs.org/es-set-tostringtag/-/es-set-tostringtag-2.1.0.tgz",
      "integrity": "sha512-j6vWzfrGVfyXxge+O0x5sh6cvxAog0a/4Rdd2K36zCMV5eJ+/+tOAngRO8cODMNWbVRdVlmGZQL2YS3yR8bIUA==",
      "license": "MIT",
      "dependencies": {
        "es-errors": "^1.3.0",
        "get-intrinsic": "^1.2.6",
        "has-tostringtag": "^1.0.2",
        "hasown": "^2.0.2"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/es-toolkit": {
      "version": "1.52.0",
      "resolved": "https://registry.npmjs.org/es-toolkit/-/es-toolkit-1.52.0.tgz",
      "integrity": "sha512-XTNEJQh1tY1ZJVcf6ayP/2n4ZPyaHlW2FWs7xvw5ddPuhUVjLD3olQVQS7kf58JbAB48iL0uL/jerTrjtV3lDA==",
      "license": "MIT",
      "workspaces": [
        "docs",
        "benchmarks",
        "tests/types",
        "tests/browser-compat"
      ]
    },
    "node_modules/estree-walker": {
      "version": "3.0.3",
      "resolved": "https://registry.npmjs.org/estree-walker/-/estree-walker-3.0.3.tgz",
      "integrity": "sha512-7RUKfXgSMMkzt6ZuXmqapOurLGPPfgj6l9uRZ7lRGolvk0y2yocc35LdcxKC5PQZdn2DMqioAQ2NoWcrTKmm6g==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@types/estree": "^1.0.0"
      }
    },
    "node_modules/eventemitter3": {
      "version": "5.0.4",
      "resolved": "https://registry.npmjs.org/eventemitter3/-/eventemitter3-5.0.4.tgz",
      "integrity": "sha512-mlsTRyGaPBjPedk6Bvw+aqbsXDtoAyAzm5MO7JgU+yVRyMQ5O8bD4Kcci7BS85f93veegeCPkL8R4GLClnjLFw==",
      "license": "MIT"
    },
    "node_modules/events": {
      "version": "3.3.0",
      "resolved": "https://registry.npmjs.org/events/-/events-3.3.0.tgz",
      "integrity": "sha512-mQw+2fkQbALzQ7V0MY0IqdnXNOeTtP4r0lN9z7AAawCXgqea7bDii20AYrIBrFd/Hx0M2Ocz6S111CaFkUcb0Q==",
      "license": "MIT",
      "engines": {
        "node": ">=0.8.x"
      }
    },
    "node_modules/expand-tilde": {
      "version": "2.0.2",
      "resolved": "https://registry.npmjs.org/expand-tilde/-/expand-tilde-2.0.2.tgz",
      "integrity": "sha512-A5EmesHW6rfnZ9ysHQjPdJRni0SRar0tjtG5MNtm9n5TUvsYU8oozprtRD4AqHxcZWWlVuAmQo2nWKfN9oyjTw==",
      "license": "MIT",
      "dependencies": {
        "homedir-polyfill": "^1.0.1"
      },
      "engines": {
        "node": ">=0.10.0"
      }
    },
    "node_modules/expect-type": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/expect-type/-/expect-type-1.3.0.tgz",
      "integrity": "sha512-knvyeauYhqjOYvQ66MznSMs83wmHrCycNEN6Ao+2AeYEfxUIkuiVxdEa1qlGEPK+We3n0THiDciYSsCcgW/DoA==",
      "dev": true,
      "license": "Apache-2.0",
      "engines": {
        "node": ">=12.0.0"
      }
    },
    "node_modules/extend": {
      "version": "3.0.2",
      "resolved": "https://registry.npmjs.org/extend/-/extend-3.0.2.tgz",
      "integrity": "sha512-fjquC59cD7CyW6urNXK0FBufkZcoiGG80wTuPujX590cB5Ttln20E2UB4S/WARVqhXffZl2LNgS+gQdPIIim/g==",
      "license": "MIT"
    },
    "node_modules/fast-xml-builder": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/fast-xml-builder/-/fast-xml-builder-1.2.0.tgz",
      "integrity": "sha512-00aAWieqff+ZJhsXA4g1g7M8k+7AYoMUUHF+/zFb5U6Uv/P0Vl4QZo84/IcufzYalLuEj9928bXN9PbbFzMF0Q==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "path-expression-matcher": "^1.5.0",
        "xml-naming": "^0.1.0"
      }
    },
    "node_modules/fast-xml-parser": {
      "version": "5.9.0",
      "resolved": "https://registry.npmjs.org/fast-xml-parser/-/fast-xml-parser-5.9.0.tgz",
      "integrity": "sha512-duBuXbyIhEeNO4GjFuVqr0nF047oNwr18aum+zJyqo0MUG/n7Afgs3Qv3D6VN3ONedUKxiuFlPiMGIa0Z11chA==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "@nodable/entities": "^2.2.0",
        "fast-xml-builder": "^1.2.0",
        "is-unsafe": "^1.0.1",
        "path-expression-matcher": "^1.5.0",
        "strnum": "^2.4.0",
        "xml-naming": "^0.1.0"
      },
      "bin": {
        "fxparser": "src/cli/cli.js"
      }
    },
    "node_modules/fastest-levenshtein": {
      "version": "1.0.16",
      "resolved": "https://registry.npmjs.org/fastest-levenshtein/-/fastest-levenshtein-1.0.16.tgz",
      "integrity": "sha512-eRnCtTTtGZFpQCwhJiUOuxPQWRXVKYDn0b2PeHfXL6/Zi53SLAzAHfVhVWK2AryC/WH05kGfxhFIPvTF0SXQzg==",
      "license": "MIT",
      "engines": {
        "node": ">= 4.9.1"
      }
    },
    "node_modules/fdir": {
      "version": "6.5.0",
      "resolved": "https://registry.npmjs.org/fdir/-/fdir-6.5.0.tgz",
      "integrity": "sha512-tIbYtZbucOs0BRGqPJkshJUYdL+SDH7dVM8gjy+ERp3WAUjLEFJE+02kanyHtwjWOnwrKYBiwAmM0p4kLJAnXg==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=12.0.0"
      },
      "peerDependencies": {
        "picomatch": "^3 || ^4"
      },
      "peerDependenciesMeta": {
        "picomatch": {
          "optional": true
        }
      }
    },
    "node_modules/fecha": {
      "version": "4.2.3",
      "resolved": "https://registry.npmjs.org/fecha/-/fecha-4.2.3.tgz",
      "integrity": "sha512-OP2IUU6HeYKJi3i0z4A19kHMQoLVs4Hc+DPqqxI2h/DPZHTm/vjsfC6P0b4jCMy14XizLBqvndQ+UilD7707Jw==",
      "license": "MIT"
    },
    "node_modules/fetch-blob": {
      "version": "3.2.0",
      "resolved": "https://registry.npmjs.org/fetch-blob/-/fetch-blob-3.2.0.tgz",
      "integrity": "sha512-7yAQpD2UMJzLi1Dqv7qFYnPbaPx7ZfFK6PiIxQ4PfkGPyNyl2Ugx+a/umUonmKqjhM4DnfbMvdX6otXq83soQQ==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/jimmywarting"
        },
        {
          "type": "paypal",
          "url": "https://paypal.me/jimmywarting"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "node-domexception": "^1.0.0",
        "web-streams-polyfill": "^3.0.3"
      },
      "engines": {
        "node": "^12.20 || >= 14.13"
      }
    },
    "node_modules/fn.name": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/fn.name/-/fn.name-1.1.0.tgz",
      "integrity": "sha512-GRnmB5gPyJpAhTQdSZTSp9uaPSvl09KoYcMQtsB9rQoOmzs9dH6ffeccH+Z+cv6P68Hu5bC6JjRh4Ah/mHSNRw==",
      "license": "MIT"
    },
    "node_modules/follow-redirects": {
      "version": "1.16.0",
      "resolved": "https://registry.npmjs.org/follow-redirects/-/follow-redirects-1.16.0.tgz",
      "integrity": "sha512-y5rN/uOsadFT/JfYwhxRS5R7Qce+g3zG97+JrtFZlC9klX/W5hD7iiLzScI4nZqUS7DNUdhPgw4xI8W2LuXlUw==",
      "funding": [
        {
          "type": "individual",
          "url": "https://github.com/sponsors/RubenVerborgh"
        }
      ],
      "license": "MIT",
      "engines": {
        "node": ">=4.0"
      },
      "peerDependenciesMeta": {
        "debug": {
          "optional": true
        }
      }
    },
    "node_modules/form-data": {
      "version": "4.0.6",
      "resolved": "https://registry.npmjs.org/form-data/-/form-data-4.0.6.tgz",
      "integrity": "sha512-vKatAh4SlVfgbv+YtmhiRjhEMJsYpsG1Y2rMQtR+SVSbytsSD1YGzDIcrAJmdFec88u/+VoGmxnl+80gL1tRCQ==",
      "license": "MIT",
      "dependencies": {
        "asynckit": "^0.4.0",
        "combined-stream": "^1.0.8",
        "es-set-tostringtag": "^2.1.0",
        "hasown": "^2.0.4",
        "mime-types": "^2.1.35"
      },
      "engines": {
        "node": ">= 6"
      }
    },
    "node_modules/formdata-polyfill": {
      "version": "4.0.10",
      "resolved": "https://registry.npmjs.org/formdata-polyfill/-/formdata-polyfill-4.0.10.tgz",
      "integrity": "sha512-buewHzMvYL29jdeQTVILecSaZKnt/RJWjoZCF5OW60Z67/GmSLBkOFM7qh1PI3zFNtJbaZL5eQu1vLfazOwj4g==",
      "license": "MIT",
      "dependencies": {
        "fetch-blob": "^3.1.2"
      },
      "engines": {
        "node": ">=12.20.0"
      }
    },
    "node_modules/fsevents": {
      "version": "2.3.3",
      "resolved": "https://registry.npmjs.org/fsevents/-/fsevents-2.3.3.tgz",
      "integrity": "sha512-5xoDfX+fL7faATnagmWPpbFtwh/R77WmMMqqHGS65C3vvB0YHrgF+B1YmZ3441tMj5n63k0212XNoJwzlhffQw==",
      "dev": true,
      "hasInstallScript": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": "^8.16.0 || ^10.6.0 || >=11.0.0"
      }
    },
    "node_modules/function-bind": {
      "version": "1.1.2",
      "resolved": "https://registry.npmjs.org/function-bind/-/function-bind-1.1.2.tgz",
      "integrity": "sha512-7XHNxH7qX9xG5mIwxkhumTox/MIRNcOgDrxWsMt2pAr23WHp6MrRlN7FBSFpCpr+oVO0F744iUgR82nJMfG2SA==",
      "license": "MIT",
      "funding": {
        "url": "https://github.com/sponsors/ljharb"
      }
    },
    "node_modules/gaxios": {
      "version": "7.1.5",
      "resolved": "https://registry.npmjs.org/gaxios/-/gaxios-7.1.5.tgz",
      "integrity": "sha512-5FZy72Rh8LhtjmvDrKkI+lVhrsQrVKVsItxMoDm5mNQE+xR0WVIIs+jzPSJgBvKVsLi24fZhXJIsNI0bihDzFg==",
      "license": "Apache-2.0",
      "dependencies": {
        "extend": "^3.0.2",
        "https-proxy-agent": "^7.0.1",
        "node-fetch": "^3.3.2"
      },
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/gcp-metadata": {
      "version": "8.1.2",
      "resolved": "https://registry.npmjs.org/gcp-metadata/-/gcp-metadata-8.1.2.tgz",
      "integrity": "sha512-zV/5HKTfCeKWnxG0Dmrw51hEWFGfcF2xiXqcA3+J90WDuP0SvoiSO5ORvcBsifmx/FoIjgQN3oNOGaQ5PhLFkg==",
      "license": "Apache-2.0",
      "dependencies": {
        "gaxios": "^7.0.0",
        "google-logging-utils": "^1.0.0",
        "json-bigint": "^1.0.0"
      },
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/generic-pool": {
      "version": "3.9.0",
      "resolved": "https://registry.npmjs.org/generic-pool/-/generic-pool-3.9.0.tgz",
      "integrity": "sha512-hymDOu5B53XvN4QT9dBmZxPX4CWhBPPLguTZ9MMFeFa/Kg0xWVfylOVNlJji/E7yTZWFd/q9GO5TxDLq156D7g==",
      "license": "MIT",
      "engines": {
        "node": ">= 4"
      }
    },
    "node_modules/get-intrinsic": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/get-intrinsic/-/get-intrinsic-1.3.0.tgz",
      "integrity": "sha512-9fSjSaos/fRIVIp+xSJlE6lfwhES7LNtKaCBIamHsjr2na1BiABJPo0mOjjz8GJDURarmCPGqaiVg5mfjb98CQ==",
      "license": "MIT",
      "dependencies": {
        "call-bind-apply-helpers": "^1.0.2",
        "es-define-property": "^1.0.1",
        "es-errors": "^1.3.0",
        "es-object-atoms": "^1.1.1",
        "function-bind": "^1.1.2",
        "get-proto": "^1.0.1",
        "gopd": "^1.2.0",
        "has-symbols": "^1.1.0",
        "hasown": "^2.0.2",
        "math-intrinsics": "^1.1.0"
      },
      "engines": {
        "node": ">= 0.4"
      },
      "funding": {
        "url": "https://github.com/sponsors/ljharb"
      }
    },
    "node_modules/get-nonce": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/get-nonce/-/get-nonce-1.0.1.tgz",
      "integrity": "sha512-FJhYRoDaiatfEkUK8HKlicmu/3SGFD51q3itKDGoSTysQJBnfOcxU5GxnhE1E6soB76MbT0MBtnKJuXyAx+96Q==",
      "license": "MIT",
      "engines": {
        "node": ">=6"
      }
    },
    "node_modules/get-proto": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/get-proto/-/get-proto-1.0.1.tgz",
      "integrity": "sha512-sTSfBjoXBp89JvIKIefqw7U2CCebsc74kiY6awiGogKtoSGbgjYE/G/+l9sF3MWFPNc9IcoOC4ODfKHfxFmp0g==",
      "license": "MIT",
      "dependencies": {
        "dunder-proto": "^1.0.1",
        "es-object-atoms": "^1.0.0"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/google-auth-library": {
      "version": "10.7.0",
      "resolved": "https://registry.npmjs.org/google-auth-library/-/google-auth-library-10.7.0.tgz",
      "integrity": "sha512-QpTAbNJ36TliZLx3TTtahR8HG0hN9RllL1e3FymOvQSIKK8JmgV58H924ub2wa2DsS3ANjjP1Aw1N+Ramc8hqQ==",
      "license": "Apache-2.0",
      "dependencies": {
        "base64-js": "^1.3.0",
        "ecdsa-sig-formatter": "^1.0.11",
        "gaxios": "^7.1.4",
        "gcp-metadata": "8.1.2",
        "google-logging-utils": "1.1.3",
        "jws": "^4.0.0"
      },
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/google-logging-utils": {
      "version": "1.1.3",
      "resolved": "https://registry.npmjs.org/google-logging-utils/-/google-logging-utils-1.1.3.tgz",
      "integrity": "sha512-eAmLkjDjAFCVXg7A1unxHsLf961m6y17QFqXqAXGj/gVkKFrEICfStRfwUlGNfeCEjNRa32JEWOUTlYXPyyKvA==",
      "license": "Apache-2.0",
      "engines": {
        "node": ">=14"
      }
    },
    "node_modules/gopd": {
      "version": "1.2.0",
      "resolved": "https://registry.npmjs.org/gopd/-/gopd-1.2.0.tgz",
      "integrity": "sha512-ZUKRh6/kUFoAiTAtTYPZJ3hw9wNxx+BIBOijnlG9PnrJsCcSjs1wyyD6vJpaYtgnzDrKYRSqf3OO6Rfa93xsRg==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.4"
      },
      "funding": {
        "url": "https://github.com/sponsors/ljharb"
      }
    },
    "node_modules/graceful-fs": {
      "version": "4.2.11",
      "resolved": "https://registry.npmjs.org/graceful-fs/-/graceful-fs-4.2.11.tgz",
      "integrity": "sha512-RbJ5/jmFcNNCcDV5o9eTnBLJ/HszWV0P73bc+Ff4nS/rJj+YaS6IGyiOL0VoBYX+l1Wrl3k63h/KrH+nhJ0XvQ==",
      "license": "ISC"
    },
    "node_modules/has-symbols": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/has-symbols/-/has-symbols-1.1.0.tgz",
      "integrity": "sha512-1cDNdwJ2Jaohmb3sg4OmKaMBwuC48sYni5HUw2DvsC8LjGTLK9h+eb1X6RyuOHe4hT0ULCW68iomhjUoKUqlPQ==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.4"
      },
      "funding": {
        "url": "https://github.com/sponsors/ljharb"
      }
    },
    "node_modules/has-tostringtag": {
      "version": "1.0.2",
      "resolved": "https://registry.npmjs.org/has-tostringtag/-/has-tostringtag-1.0.2.tgz",
      "integrity": "sha512-NqADB8VjPFLM2V0VvHUewwwsw0ZWBaIdgo+ieHtK3hasLz4qeCRjYcqfB6AQrBggRKppKF8L52/VqdVsO47Dlw==",
      "license": "MIT",
      "dependencies": {
        "has-symbols": "^1.0.3"
      },
      "engines": {
        "node": ">= 0.4"
      },
      "funding": {
        "url": "https://github.com/sponsors/ljharb"
      }
    },
    "node_modules/hasown": {
      "version": "2.0.4",
      "resolved": "https://registry.npmjs.org/hasown/-/hasown-2.0.4.tgz",
      "integrity": "sha512-T2UbfbBEF32wiepXIsMlTW9+dDYC6wMh/t/vYA4tuOMKqWz/n3vr1NFSxQiyP+zk2mXsoMA/i/7qV6LKut1t1A==",
      "license": "MIT",
      "dependencies": {
        "function-bind": "^1.1.2"
      },
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/homedir-polyfill": {
      "version": "1.0.3",
      "resolved": "https://registry.npmjs.org/homedir-polyfill/-/homedir-polyfill-1.0.3.tgz",
      "integrity": "sha512-eSmmWE5bZTK2Nou4g0AI3zZ9rswp7GRKoKXS1BLUkvPviOqs4YTN1djQIqrXy9k5gEtdLPy86JjRwsNM9tnDcA==",
      "license": "MIT",
      "dependencies": {
        "parse-passwd": "^1.0.0"
      },
      "engines": {
        "node": ">=0.10.0"
      }
    },
    "node_modules/http-proxy-agent": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/http-proxy-agent/-/http-proxy-agent-7.0.2.tgz",
      "integrity": "sha512-T1gkAiYYDWYx3V5Bmyu7HcfcvL7mUrTWiM6yOfa3PIphViJ/gFPbvidQ+veqSOHci/PxBcDabeUNCzpOODJZig==",
      "license": "MIT",
      "dependencies": {
        "agent-base": "^7.1.0",
        "debug": "^4.3.4"
      },
      "engines": {
        "node": ">= 14"
      }
    },
    "node_modules/https-proxy-agent": {
      "version": "7.0.6",
      "resolved": "https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-7.0.6.tgz",
      "integrity": "sha512-vK9P5/iUfdl95AI+JVyUuIcVtd4ofvtrOr3HNtM2yxC9bnMbEdp3x01OhQNnjb8IJYi38VlTE3mBXwcfvywuSw==",
      "license": "MIT",
      "dependencies": {
        "agent-base": "^7.1.2",
        "debug": "4"
      },
      "engines": {
        "node": ">= 14"
      }
    },
    "node_modules/immer": {
      "version": "11.2.9",
      "resolved": "https://registry.npmjs.org/immer/-/immer-11.2.9.tgz",
      "integrity": "sha512-IQ4UEtXjZjyefyWjtLEDXUSrF6T2hwjKPi6BIJl3bY/2XXW24d6cNGdXJSBOA/+KNnuiXkZY6DR0C3efolhitA==",
      "license": "MIT",
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/immer"
      }
    },
    "node_modules/inherits": {
      "version": "2.0.4",
      "resolved": "https://registry.npmjs.org/inherits/-/inherits-2.0.4.tgz",
      "integrity": "sha512-k/vGaX4/Yla3WzyMCvTQOXYeIHvqOKtnqBduzTHpzpQZzAskKMhZ2K+EnBiSM9zGSoIFeMpXKxa4dYeZIQqewQ==",
      "license": "ISC"
    },
    "node_modules/internmap": {
      "version": "2.0.3",
      "resolved": "https://registry.npmjs.org/internmap/-/internmap-2.0.3.tgz",
      "integrity": "sha512-5Hh7Y1wQbvY5ooGgPbDaL5iYLAPzMTUrjMulskHLH6wnv/A+1q5rgEaiuqEjB+oxGXIVZs1FF+R/KPN3ZSQYYg==",
      "license": "ISC",
      "engines": {
        "node": ">=12"
      }
    },
    "node_modules/is-docker": {
      "version": "2.2.1",
      "resolved": "https://registry.npmjs.org/is-docker/-/is-docker-2.2.1.tgz",
      "integrity": "sha512-F+i2BKsFrH66iaUFc0woD8sLy8getkwTwtOBjvs56Cx4CgJDeKQeqfz8wAYiSb8JOprWhHH5p77PbmYCvvUuXQ==",
      "license": "MIT",
      "bin": {
        "is-docker": "cli.js"
      },
      "engines": {
        "node": ">=8"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/is-inside-container": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/is-inside-container/-/is-inside-container-1.0.0.tgz",
      "integrity": "sha512-KIYLCCJghfHZxqjYBE7rEy0OBuTd5xCHS7tHVgvCLkx7StIoaxwNW3hCALgEUjFfeRk+MG/Qxmp/vtETEF3tRA==",
      "license": "MIT",
      "dependencies": {
        "is-docker": "^3.0.0"
      },
      "bin": {
        "is-inside-container": "cli.js"
      },
      "engines": {
        "node": ">=14.16"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/is-inside-container/node_modules/is-docker": {
      "version": "3.0.0",
      "resolved": "https://registry.npmjs.org/is-docker/-/is-docker-3.0.0.tgz",
      "integrity": "sha512-eljcgEDlEns/7AXFosB5K/2nCM4P7FQPkGc/DWLy5rmFEWvZayGrik1d9/QIY5nJ4f9YsVvBkA6kJpHn9rISdQ==",
      "license": "MIT",
      "bin": {
        "is-docker": "cli.js"
      },
      "engines": {
        "node": "^12.20.0 || ^14.13.1 || >=16.0.0"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/is-stream": {
      "version": "2.0.1",
      "resolved": "https://registry.npmjs.org/is-stream/-/is-stream-2.0.1.tgz",
      "integrity": "sha512-hFoiJiTl63nn+kstHGBtewWSKnQLpyb155KHheA1l39uvtO9nWIop1p3udqPcUd/xbF1VLMO4n7OI6p7RbngDg==",
      "license": "MIT",
      "engines": {
        "node": ">=8"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/is-unsafe": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/is-unsafe/-/is-unsafe-1.0.1.tgz",
      "integrity": "sha512-CLK2+VdgERgD96EYm5lUQssZYlRg2tkZnbsxZoacmSiRxiFJ4Nk4SzjCl+Ur+v3kXIY9dTIdb3IH22y1mZ56LA==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT"
    },
    "node_modules/is-wsl": {
      "version": "2.2.0",
      "resolved": "https://registry.npmjs.org/is-wsl/-/is-wsl-2.2.0.tgz",
      "integrity": "sha512-fKzAra0rGJUUBwGBgNkHZuToZcn+TtXHpeCgmkMJMMYx1sQDYaCSyjJBSCa2nH1DGm7s3n1oBnohoVTBaN7Lww==",
      "license": "MIT",
      "dependencies": {
        "is-docker": "^2.0.0"
      },
      "engines": {
        "node": ">=8"
      }
    },
    "node_modules/jiti": {
      "version": "2.7.0",
      "resolved": "https://registry.npmjs.org/jiti/-/jiti-2.7.0.tgz",
      "integrity": "sha512-AC/7JofJvZGrrneWNaEnJeOLUx+JlGt7tNa0wZiRPT4MY1wmfKjt2+6O2p2uz2+skll8OZZmJMNqeke7kKbNgQ==",
      "license": "MIT",
      "bin": {
        "jiti": "lib/jiti-cli.mjs"
      }
    },
    "node_modules/json-bigint": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/json-bigint/-/json-bigint-1.0.0.tgz",
      "integrity": "sha512-SiPv/8VpZuWbvLSMtTDU8hEfrZWg/mH/nV/b4o0CYbSxu1UIQPLdwKOCIyLQX+VIPO5vrLX3i8qtqFyhdPSUSQ==",
      "license": "MIT",
      "dependencies": {
        "bignumber.js": "^9.0.0"
      }
    },
    "node_modules/jsonwebtoken": {
      "version": "9.0.3",
      "resolved": "https://registry.npmjs.org/jsonwebtoken/-/jsonwebtoken-9.0.3.tgz",
      "integrity": "sha512-MT/xP0CrubFRNLNKvxJ2BYfy53Zkm++5bX9dtuPbqAeQpTVe0MQTFhao8+Cp//EmJp244xt6Drw/GVEGCUj40g==",
      "license": "MIT",
      "dependencies": {
        "jws": "^4.0.1",
        "lodash.includes": "^4.3.0",
        "lodash.isboolean": "^3.0.3",
        "lodash.isinteger": "^4.0.4",
        "lodash.isnumber": "^3.0.3",
        "lodash.isplainobject": "^4.0.6",
        "lodash.isstring": "^4.0.1",
        "lodash.once": "^4.0.0",
        "ms": "^2.1.1",
        "semver": "^7.5.4"
      },
      "engines": {
        "node": ">=12",
        "npm": ">=6"
      }
    },
    "node_modules/jwa": {
      "version": "2.0.1",
      "resolved": "https://registry.npmjs.org/jwa/-/jwa-2.0.1.tgz",
      "integrity": "sha512-hRF04fqJIP8Abbkq5NKGN0Bbr3JxlQ+qhZufXVr0DvujKy93ZCbXZMHDL4EOtodSbCWxOqR8MS1tXA5hwqCXDg==",
      "license": "MIT",
      "dependencies": {
        "buffer-equal-constant-time": "^1.0.1",
        "ecdsa-sig-formatter": "1.0.11",
        "safe-buffer": "^5.0.1"
      }
    },
    "node_modules/jws": {
      "version": "4.0.1",
      "resolved": "https://registry.npmjs.org/jws/-/jws-4.0.1.tgz",
      "integrity": "sha512-EKI/M/yqPncGUUh44xz0PxSidXFr/+r0pA70+gIYhjv+et7yxM+s29Y+VGDkovRofQem0fs7Uvf4+YmAdyRduA==",
      "license": "MIT",
      "dependencies": {
        "jwa": "^2.0.1",
        "safe-buffer": "^5.0.1"
      }
    },
    "node_modules/kuler": {
      "version": "2.0.0",
      "resolved": "https://registry.npmjs.org/kuler/-/kuler-2.0.0.tgz",
      "integrity": "sha512-Xq9nH7KlWZmXAtodXDDRE7vs6DU1gTU8zYDHDiWLSip45Egwq3plLHzPn27NgvzL2r1LMPC1vdqh98sQxtqj4A==",
      "license": "MIT"
    },
    "node_modules/lightningcss": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss/-/lightningcss-1.33.0.tgz",
      "integrity": "sha512-WkUDrojuJs0xkgGf2udWxa3yGBRxPtxUkB79i6aCZLRgc7PM8fZe9TosfPDcvEpQZbuFASnHYmRLBLUbmLOIIA==",
      "license": "MPL-2.0",
      "dependencies": {
        "detect-libc": "^2.0.3"
      },
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      },
      "optionalDependencies": {
        "lightningcss-android-arm64": "1.33.0",
        "lightningcss-darwin-arm64": "1.33.0",
        "lightningcss-darwin-x64": "1.33.0",
        "lightningcss-freebsd-x64": "1.33.0",
        "lightningcss-linux-arm-gnueabihf": "1.33.0",
        "lightningcss-linux-arm64-gnu": "1.33.0",
        "lightningcss-linux-arm64-musl": "1.33.0",
        "lightningcss-linux-x64-gnu": "1.33.0",
        "lightningcss-linux-x64-musl": "1.33.0",
        "lightningcss-win32-arm64-msvc": "1.33.0",
        "lightningcss-win32-x64-msvc": "1.33.0"
      }
    },
    "node_modules/lightningcss-android-arm64": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-android-arm64/-/lightningcss-android-arm64-1.33.0.tgz",
      "integrity": "sha512-gEpRTalKdosp4Bb8qWtc2iOgE5SeIHlpS1up9bFq2wAyYhl1UdTObYiHe98zEM9SQvSoqQZ1IQD0JNpg3Ml5pg==",
      "cpu": [
        "arm64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-darwin-arm64": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-darwin-arm64/-/lightningcss-darwin-arm64-1.33.0.tgz",
      "integrity": "sha512-Sciaz8eenNTKn9b3t7+xr0ipTp9YxKQY4npwQ3mrRuL0BAVHBLyZxofhaKBAVtzmtRZ/zTyo0/to4B1uWG/Djg==",
      "cpu": [
        "arm64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-darwin-x64": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-darwin-x64/-/lightningcss-darwin-x64-1.33.0.tgz",
      "integrity": "sha512-Z5UPAxzrjlWNNyGy6i65cJzzvgJ5D3T6wMvs+gWpY9d7qRhANrxqAp6LhxIgZhWEw18RfJTGcRxjuLIBr+m8XQ==",
      "cpu": [
        "x64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-freebsd-x64": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-freebsd-x64/-/lightningcss-freebsd-x64-1.33.0.tgz",
      "integrity": "sha512-QQM/Ti/hQajJwCY+RiWuCZ9sdtI/XQk7nDK5vC8kkdwixezOlDgvDx7+RT+QjK6FcFT4MpsuoBnHIo/O3StRRg==",
      "cpu": [
        "x64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-linux-arm-gnueabihf": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-linux-arm-gnueabihf/-/lightningcss-linux-arm-gnueabihf-1.33.0.tgz",
      "integrity": "sha512-N7FVBe6iS24MlM6R/4RBTxGhQheZGs7tiQ9U32UtF75NzP5Q7xWPRqLBCKxlRQRk3rY1jCIPLzx7WzOhuUIRLQ==",
      "cpu": [
        "arm"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-linux-arm64-gnu": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-linux-arm64-gnu/-/lightningcss-linux-arm64-gnu-1.33.0.tgz",
      "integrity": "sha512-j2v/itmy4HlNxlc6voKXYgBqNi0Ng2LShg4z7GufpEgs05P+2suBVyi9I6YHq5uoVFx9ETin3eCEhLVyXGQnKg==",
      "cpu": [
        "arm64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-linux-arm64-musl": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-linux-arm64-musl/-/lightningcss-linux-arm64-musl-1.33.0.tgz",
      "integrity": "sha512-yiO5ROMuYQgXbC60yjZU5CYSFZGKXL0HFATXt9mHJn1+zW55oCtMI9NfcVhYLMFDL7gV7oBPon/EmMMGg2OvtQ==",
      "cpu": [
        "arm64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-linux-x64-gnu": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-linux-x64-gnu/-/lightningcss-linux-x64-gnu-1.33.0.tgz",
      "integrity": "sha512-ar+Ju7LmcN0Jo4FpL4hpFybwNG9/3A/Br5KW2n2jyODg3MEZXaDYADdemoNS+BDNfMgKvylJLj4S5tyRActuAg==",
      "cpu": [
        "x64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-linux-x64-musl": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-linux-x64-musl/-/lightningcss-linux-x64-musl-1.33.0.tgz",
      "integrity": "sha512-RYiYbkokw0trfKqqzfF55lginwEPrD3OJDfTuJzFs1MK6iFnDenaz1fqLLtX4ITG3OktJQXOeTaw1awrBAlZPw==",
      "cpu": [
        "x64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-win32-arm64-msvc": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-win32-arm64-msvc/-/lightningcss-win32-arm64-msvc-1.33.0.tgz",
      "integrity": "sha512-1K+MPfLSFVpphzpdbfkhlWk6wBrTObBzS2T6db10PNOZgR9GoVsAWzwNyuhUYYbTp23j+4RrncfujZ4uAzXvwA==",
      "cpu": [
        "arm64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lightningcss-win32-x64-msvc": {
      "version": "1.33.0",
      "resolved": "https://registry.npmjs.org/lightningcss-win32-x64-msvc/-/lightningcss-win32-x64-msvc-1.33.0.tgz",
      "integrity": "sha512-OlEICDx/Xl0FqSp4bry8zFnCvGpig3Gl4gCquvYwHuqJKEC1+n9NgDniFvqHGmMv1ZkqDJrDqKKSykTDX+ehuA==",
      "cpu": [
        "x64"
      ],
      "license": "MPL-2.0",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">= 12.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/parcel"
      }
    },
    "node_modules/lodash.includes": {
      "version": "4.3.0",
      "resolved": "https://registry.npmjs.org/lodash.includes/-/lodash.includes-4.3.0.tgz",
      "integrity": "sha512-W3Bx6mdkRTGtlJISOvVD/lbqjTlPPUDTMnlXZFnVwi9NKJ6tiAk6LVdlhZMm17VZisqhKcgzpO5Wz91PCt5b0w==",
      "license": "MIT"
    },
    "node_modules/lodash.isboolean": {
      "version": "3.0.3",
      "resolved": "https://registry.npmjs.org/lodash.isboolean/-/lodash.isboolean-3.0.3.tgz",
      "integrity": "sha512-Bz5mupy2SVbPHURB98VAcw+aHh4vRV5IPNhILUCsOzRmsTmSQ17jIuqopAentWoehktxGd9e/hbIXq980/1QJg==",
      "license": "MIT"
    },
    "node_modules/lodash.isinteger": {
      "version": "4.0.4",
      "resolved": "https://registry.npmjs.org/lodash.isinteger/-/lodash.isinteger-4.0.4.tgz",
      "integrity": "sha512-DBwtEWN2caHQ9/imiNeEA5ys1JoRtRfY3d7V9wkqtbycnAmTvRRmbHKDV4a0EYc678/dia0jrte4tjYwVBaZUA==",
      "license": "MIT"
    },
    "node_modules/lodash.isnumber": {
      "version": "3.0.3",
      "resolved": "https://registry.npmjs.org/lodash.isnumber/-/lodash.isnumber-3.0.3.tgz",
      "integrity": "sha512-QYqzpfwO3/CWf3XP+Z+tkQsfaLL/EnUlXWVkIk5FUPc4sBdTehEqZONuyRt2P67PXAk+NXmTBcc97zw9t1FQrw==",
      "license": "MIT"
    },
    "node_modules/lodash.isplainobject": {
      "version": "4.0.6",
      "resolved": "https://registry.npmjs.org/lodash.isplainobject/-/lodash.isplainobject-4.0.6.tgz",
      "integrity": "sha512-oSXzaWypCMHkPC3NvBEaPHf0KsA5mvPrOPgQWDsbg8n7orZ290M0BmC/jgRZ4vcJ6DTAhjrsSYgdsW/F+MFOBA==",
      "license": "MIT"
    },
    "node_modules/lodash.isstring": {
      "version": "4.0.1",
      "resolved": "https://registry.npmjs.org/lodash.isstring/-/lodash.isstring-4.0.1.tgz",
      "integrity": "sha512-0wJxfxH1wgO3GrbuP+dTTk7op+6L41QCXbGINEmD+ny/G/eCqGzxyCsh7159S+mgDDcoarnBw6PC1PS5+wUGgw==",
      "license": "MIT"
    },
    "node_modules/lodash.once": {
      "version": "4.1.1",
      "resolved": "https://registry.npmjs.org/lodash.once/-/lodash.once-4.1.1.tgz",
      "integrity": "sha512-Sb487aTOCr9drQVL8pIxOzVhafOjZN9UU54hiN8PU3uAiSV7lx1yYNpbNmex2PK6dSJoNTSJUUswT651yww3Mg==",
      "license": "MIT"
    },
    "node_modules/logform": {
      "version": "2.7.0",
      "resolved": "https://registry.npmjs.org/logform/-/logform-2.7.0.tgz",
      "integrity": "sha512-TFYA4jnP7PVbmlBIfhlSe+WKxs9dklXMTEGcBCIvLhE/Tn3H6Gk1norupVW7m5Cnd4bLcr08AytbyV/xj7f/kQ==",
      "license": "MIT",
      "dependencies": {
        "@colors/colors": "1.6.0",
        "@types/triple-beam": "^1.3.2",
        "fecha": "^4.2.0",
        "ms": "^2.1.1",
        "safe-stable-stringify": "^2.3.1",
        "triple-beam": "^1.3.0"
      },
      "engines": {
        "node": ">= 12.0.0"
      }
    },
    "node_modules/lucide-react": {
      "version": "1.85.0",
      "resolved": "https://registry.npmjs.org/lucide-react/-/lucide-react-1.85.0.tgz",
      "integrity": "sha512-LKMsNNmDCJnnx/sPm5A4HrOXN/x/+nxfxwaud7s2Z7RX7mukpJyyySCH10bO0PIDQvQofMOIoBzd6q7CxMxGiQ==",
      "license": "ISC",
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.5.1 || ^17.0.0 || ^18.0.0 || ^19.0.0"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/magic-string": {
      "version": "0.30.21",
      "resolved": "https://registry.npmjs.org/magic-string/-/magic-string-0.30.21.tgz",
      "integrity": "sha512-vd2F4YUyEXKGcLHoq+TEyCjxueSeHnFxyyjNp80yg0XV4vUhnDer/lvvlqM/arB5bXQN5K2/3oinyCRyx8T2CQ==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@jridgewell/sourcemap-codec": "^1.5.5"
      }
    },
    "node_modules/math-intrinsics": {
      "version": "1.1.0",
      "resolved": "https://registry.npmjs.org/math-intrinsics/-/math-intrinsics-1.1.0.tgz",
      "integrity": "sha512-/IXtbwEk5HTPyEwyKX6hGkYXxM9nbj64B+ilVJnC/R6B0pH5G4V3b0pVbL7DBj4tkhBAppbQUlf6F6Xl9LHu1g==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.4"
      }
    },
    "node_modules/mime-db": {
      "version": "1.52.0",
      "resolved": "https://registry.npmjs.org/mime-db/-/mime-db-1.52.0.tgz",
      "integrity": "sha512-sPU4uV7dYlvtWJxwwxHD0PuihVNiE7TyAbQ5SWxDCB9mUYvOgroQOwYQQOKPJ8CIbE+1ETVlOoK1UC2nU3gYvg==",
      "license": "MIT",
      "engines": {
        "node": ">= 0.6"
      }
    },
    "node_modules/mime-types": {
      "version": "2.1.35",
      "resolved": "https://registry.npmjs.org/mime-types/-/mime-types-2.1.35.tgz",
      "integrity": "sha512-ZDY+bPm5zTTF+YpCrAU9nK0UgICYPT0QtT1NZWFv4s++TNkcgVaT0g6+4R2uI4MjQjzysHB1zxuWL50hzaeXiw==",
      "license": "MIT",
      "dependencies": {
        "mime-db": "1.52.0"
      },
      "engines": {
        "node": ">= 0.6"
      }
    },
    "node_modules/minimalistic-assert": {
      "version": "1.0.1",
      "resolved": "https://registry.npmjs.org/minimalistic-assert/-/minimalistic-assert-1.0.1.tgz",
      "integrity": "sha512-UtJcAD4yEaGtjPezWuO9wC4nwUnVH/8/Im3yEHQP4b67cXlD/Qr9hdITCU1xDbSEXg2XKNaP8jsReV7vQd00/A==",
      "license": "ISC"
    },
    "node_modules/moment": {
      "version": "2.30.1",
      "resolved": "https://registry.npmjs.org/moment/-/moment-2.30.1.tgz",
      "integrity": "sha512-uEmtNhbDOrWPFS+hdjFCBfy9f2YoyzRpwcl+DqpC6taX21FzsTLQVbMV/W7PzNSX6x/bhC1zA3c2UQ5NzH6how==",
      "license": "MIT",
      "engines": {
        "node": "*"
      }
    },
    "node_modules/moment-timezone": {
      "version": "0.5.48",
      "resolved": "https://registry.npmjs.org/moment-timezone/-/moment-timezone-0.5.48.tgz",
      "integrity": "sha512-f22b8LV1gbTO2ms2j2z13MuPogNoh5UzxL3nzNAYKGraILnbGc9NEE6dyiiiLv46DGRb8A4kg8UKWLjPthxBHw==",
      "license": "MIT",
      "dependencies": {
        "moment": "^2.29.4"
      },
      "engines": {
        "node": "*"
      }
    },
    "node_modules/ms": {
      "version": "2.1.3",
      "resolved": "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz",
      "integrity": "sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==",
      "license": "MIT"
    },
    "node_modules/nanoid": {
      "version": "3.3.20",
      "resolved": "https://registry.npmjs.org/nanoid/-/nanoid-3.3.20.tgz",
      "integrity": "sha512-uKdg2G3GNCKQn9byYOpxbGqrT2fGO5KRt5J/8b3pok8rT6qxGWF6hxMyJiEYtAf+FVyYuD9hRaDqX5uPFYJ4ZQ==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/ai"
        }
      ],
      "license": "MIT",
      "bin": {
        "nanoid": "bin/nanoid.cjs"
      },
      "engines": {
        "node": "^10 || ^12 || ^13.7 || ^14 || >=15.0.1"
      }
    },
    "node_modules/next": {
      "version": "16.4.6",
      "resolved": "https://registry.npmjs.org/next/-/next-16.4.6.tgz",
      "integrity": "sha512-QZJiYhaZLJMo2KpkQGQIwvmd79WVsAWeYIU554a8d7zArS3si/IRy3lBNV/rtYhE70oLwdLYhPAXLPx8HwcwtA==",
      "license": "MIT",
      "dependencies": {
        "@next/env": "16.4.6",
        "@swc/helpers": "0.5.23",
        "baseline-browser-mapping": "^2.9.19",
        "caniuse-lite": "^1.0.30001579",
        "postcss": "8.5.23",
        "styled-jsx": "5.1.6"
      },
      "bin": {
        "next": "dist/bin/next"
      },
      "engines": {
        "node": ">=20.9.0"
      },
      "optionalDependencies": {
        "@next/swc-darwin-arm64": "16.4.6",
        "@next/swc-darwin-x64": "16.4.6",
        "@next/swc-linux-arm64-gnu": "16.4.6",
        "@next/swc-linux-arm64-musl": "16.4.6",
        "@next/swc-linux-x64-gnu": "16.4.6",
        "@next/swc-linux-x64-musl": "16.4.6",
        "@next/swc-win32-arm64-msvc": "16.4.6",
        "@next/swc-win32-x64-msvc": "16.4.6",
        "sharp": "^0.35.5"
      },
      "peerDependencies": {
        "@opentelemetry/api": "^1.1.0",
        "@playwright/test": "^1.51.1",
        "babel-plugin-react-compiler": "*",
        "react": "^18.2.0 || 19.0.0-rc-de68d2f4-20241204 || ^19.0.0",
        "react-dom": "^18.2.0 || 19.0.0-rc-de68d2f4-20241204 || ^19.0.0",
        "sass": "^1.3.0"
      },
      "peerDependenciesMeta": {
        "@opentelemetry/api": {
          "optional": true
        },
        "@playwright/test": {
          "optional": true
        },
        "babel-plugin-react-compiler": {
          "optional": true
        },
        "sass": {
          "optional": true
        }
      }
    },
    "node_modules/node-domexception": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/node-domexception/-/node-domexception-1.0.0.tgz",
      "integrity": "sha512-/jKZoMpw0F8GRwl4/eLROPA3cfcXtLApP0QzLmUT/HuPCZWyB7IY9ZrMeKw2O/nFIqPQB3PVM9aYm0F312AXDQ==",
      "deprecated": "Use your platform's native DOMException instead",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/jimmywarting"
        },
        {
          "type": "github",
          "url": "https://paypal.me/jimmywarting"
        }
      ],
      "license": "MIT",
      "engines": {
        "node": ">=10.5.0"
      }
    },
    "node_modules/node-fetch": {
      "version": "3.3.2",
      "resolved": "https://registry.npmjs.org/node-fetch/-/node-fetch-3.3.2.tgz",
      "integrity": "sha512-dRB78srN/l6gqWulah9SrxeYnxeddIG30+GOqK/9OlLVyLg3HPnr6SqOWTWOXKRwC2eGYCkZ59NNuSgvSrpgOA==",
      "license": "MIT",
      "dependencies": {
        "data-uri-to-buffer": "^4.0.0",
        "fetch-blob": "^3.1.4",
        "formdata-polyfill": "^4.0.10"
      },
      "engines": {
        "node": "^12.20.0 || ^14.13.1 || >=16.0.0"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/node-fetch"
      }
    },
    "node_modules/oauth4webapi": {
      "version": "3.8.6",
      "resolved": "https://registry.npmjs.org/oauth4webapi/-/oauth4webapi-3.8.6.tgz",
      "integrity": "sha512-iwemM91xz8nryHti2yTmg5fhyEMVOkOXwHNqbvcATjyajb5oQxCQzrNOA6uElRHuMhQQTKUyFKV9y/CNyg25BQ==",
      "license": "MIT",
      "funding": {
        "url": "https://github.com/sponsors/panva"
      }
    },
    "node_modules/obug": {
      "version": "2.1.3",
      "resolved": "https://registry.npmjs.org/obug/-/obug-2.1.3.tgz",
      "integrity": "sha512-9miFgM2OFba7hB+pRgvtV84pYTBaoTHohvmIgiRt6dRIzbwEOIaNaP+dIlGs2fNFoB0SeISs0Jz5WFVRid6Xyg==",
      "dev": true,
      "funding": [
        "https://github.com/sponsors/sxzz",
        "https://opencollective.com/debug"
      ],
      "license": "MIT",
      "engines": {
        "node": ">=12.20.0"
      }
    },
    "node_modules/one-time": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/one-time/-/one-time-1.0.0.tgz",
      "integrity": "sha512-5DXOiRKwuSEcQ/l0kGCF6Q3jcADFv5tSmRaJck/OqkVFcOzutB134KRSfF0xDrL39MNnqxbHBbUUcjZIhTgb2g==",
      "license": "MIT",
      "dependencies": {
        "fn.name": "1.x.x"
      }
    },
    "node_modules/open": {
      "version": "7.4.2",
      "resolved": "https://registry.npmjs.org/open/-/open-7.4.2.tgz",
      "integrity": "sha512-MVHddDVweXZF3awtlAS+6pgKLlm/JgxZ90+/NBurBoQctVOOB/zDdVjcyPzQ+0laDGbsWgrRkflI65sQeOgT9Q==",
      "license": "MIT",
      "dependencies": {
        "is-docker": "^2.0.0",
        "is-wsl": "^2.1.1"
      },
      "engines": {
        "node": ">=8"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/parse-passwd": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/parse-passwd/-/parse-passwd-1.0.0.tgz",
      "integrity": "sha512-1Y1A//QUXEZK7YKz+rD9WydcE1+EuPr6ZBgKecAB8tmoW6UFv0NREVJe1p+jRxtThkcbbKkfwIbWJe/IeE6m2Q==",
      "license": "MIT",
      "engines": {
        "node": ">=0.10.0"
      }
    },
    "node_modules/path-expression-matcher": {
      "version": "1.5.0",
      "resolved": "https://registry.npmjs.org/path-expression-matcher/-/path-expression-matcher-1.5.0.tgz",
      "integrity": "sha512-cbrerZV+6rvdQrrD+iGMcZFEiiSrbv9Tfdkvnusy6y0x0GKBXREFg/Y65GhIfm0tnLntThhzCnfKwp1WRjeCyQ==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "engines": {
        "node": ">=14.0.0"
      }
    },
    "node_modules/pathe": {
      "version": "2.0.3",
      "resolved": "https://registry.npmjs.org/pathe/-/pathe-2.0.3.tgz",
      "integrity": "sha512-WUjGcAqP1gQacoQe+OBJsFA7Ld4DyXuUIjZ5cc75cLHvJ7dtNsTugphxIADwspS+AraAUePCKrSVtPLFj/F88w==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/picocolors": {
      "version": "1.1.1",
      "resolved": "https://registry.npmjs.org/picocolors/-/picocolors-1.1.1.tgz",
      "integrity": "sha512-xceH2snhtb5M9liqDsmEw56le376mTZkEX/jEb/RxNFyegNul7eNslCXP9FDj/Lcu0X8KEyMceP2ntpaHrDEVA==",
      "license": "ISC"
    },
    "node_modules/picomatch": {
      "version": "4.0.7",
      "resolved": "https://registry.npmjs.org/picomatch/-/picomatch-4.0.7.tgz",
      "integrity": "sha512-qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=12"
      },
      "funding": {
        "url": "https://github.com/sponsors/jonschlinkert"
      }
    },
    "node_modules/postcss": {
      "version": "8.5.33",
      "resolved": "https://registry.npmjs.org/postcss/-/postcss-8.5.33.tgz",
      "integrity": "sha512-RVHEU9/Pp1Fnjr/MpAJsZoADukCKhfIi15OunEYiGktIkYLkPVvC1sioWolGDS7XByMTx9m/IGbro0Js13zhnQ==",
      "funding": [
        {
          "type": "opencollective",
          "url": "https://opencollective.com/postcss/"
        },
        {
          "type": "tidelift",
          "url": "https://tidelift.com/funding/github/npm/postcss"
        },
        {
          "type": "github",
          "url": "https://github.com/sponsors/ai"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "nanoid": "^3.3.20",
        "picocolors": "^1.1.1",
        "source-map-js": "^1.2.2"
      },
      "engines": {
        "node": "^10 || ^12 || >=14"
      }
    },
    "node_modules/proxy-from-env": {
      "version": "2.1.0",
      "resolved": "https://registry.npmjs.org/proxy-from-env/-/proxy-from-env-2.1.0.tgz",
      "integrity": "sha512-cJ+oHTW1VAEa8cJslgmUZrc+sjRKgAKl3Zyse6+PV38hZe/V6Z14TbCuXcan9F9ghlz4QrFr2c92TNF82UkYHA==",
      "license": "MIT",
      "engines": {
        "node": ">=10"
      }
    },
    "node_modules/react": {
      "version": "19.3.1",
      "resolved": "https://registry.npmjs.org/react/-/react-19.3.1.tgz",
      "integrity": "sha512-QNhWdt7nrgVWWQG58QuGsAR3jv3Hbe4mb4vz7w2csnHavciZJgda1CPNaldF6eVxv90ud3jUXpKlHL69gO38yw==",
      "license": "MIT",
      "engines": {
        "node": ">=0.10.0"
      }
    },
    "node_modules/react-dom": {
      "version": "19.3.1",
      "resolved": "https://registry.npmjs.org/react-dom/-/react-dom-19.3.1.tgz",
      "integrity": "sha512-Y0bARz53lhEC1NMCASs0/j+faB/zqt3R8hpvg1e8+61ZVJ4UL0UdC4cBbXfZMcIuhrfgeILTLe+ZeBCavQPtKQ==",
      "license": "MIT",
      "dependencies": {
        "scheduler": "^0.28.0"
      },
      "peerDependencies": {
        "react": "^19.3.1"
      }
    },
    "node_modules/react-is": {
      "version": "19.3.1",
      "resolved": "https://registry.npmjs.org/react-is/-/react-is-19.3.1.tgz",
      "integrity": "sha512-RRieF6IyxQBkcK6pP8xOHprLTPW6QjRkbGdImtqNme+/hYVwCZkLQLdlZGOhUqXwkS9IEynaGvPJtv6XB/cz0Q==",
      "license": "MIT",
      "peer": true
    },
    "node_modules/react-redux": {
      "version": "9.3.0",
      "resolved": "https://registry.npmjs.org/react-redux/-/react-redux-9.3.0.tgz",
      "integrity": "sha512-KQopgqFo/p/fgmAs5qz6p5RWaNAzq40WAu7fJIXnQpYxFPbJYtsJPWvGeF2rOBaY/kEuV77AVsX8TsQzKm+A/g==",
      "license": "MIT",
      "dependencies": {
        "@types/use-sync-external-store": "^0.0.6",
        "use-sync-external-store": "^1.4.0"
      },
      "peerDependencies": {
        "@types/react": "^18.2.25 || ^19",
        "react": "^18.0 || ^19",
        "redux": "^5.0.0"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        },
        "redux": {
          "optional": true
        }
      }
    },
    "node_modules/react-remove-scroll": {
      "version": "2.7.2",
      "resolved": "https://registry.npmjs.org/react-remove-scroll/-/react-remove-scroll-2.7.2.tgz",
      "integrity": "sha512-Iqb9NjCCTt6Hf+vOdNIZGdTiH1QSqr27H/Ek9sv/a97gfueI/5h1s3yRi1nngzMUaOOToin5dI1dXKdXiF+u0Q==",
      "license": "MIT",
      "dependencies": {
        "react-remove-scroll-bar": "^2.3.7",
        "react-style-singleton": "^2.2.3",
        "tslib": "^2.1.0",
        "use-callback-ref": "^1.3.3",
        "use-sidecar": "^1.1.3"
      },
      "engines": {
        "node": ">=10"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/react-remove-scroll-bar": {
      "version": "2.3.8",
      "resolved": "https://registry.npmjs.org/react-remove-scroll-bar/-/react-remove-scroll-bar-2.3.8.tgz",
      "integrity": "sha512-9r+yi9+mgU33AKcj6IbT9oRCO78WriSj6t/cF8DWBZJ9aOGPOTEDvdUDz1FwKim7QXWwmHqtdHnRJfhAxEG46Q==",
      "license": "MIT",
      "dependencies": {
        "react-style-singleton": "^2.2.2",
        "tslib": "^2.0.0"
      },
      "engines": {
        "node": ">=10"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/react-style-singleton": {
      "version": "2.2.3",
      "resolved": "https://registry.npmjs.org/react-style-singleton/-/react-style-singleton-2.2.3.tgz",
      "integrity": "sha512-b6jSvxvVnyptAiLjbkWLE/lOnR4lfTtDAl+eUC7RZy+QQWc6wRzIV2CE6xBuMmDxc2qIihtDCZD5NPOFl7fRBQ==",
      "license": "MIT",
      "dependencies": {
        "get-nonce": "^1.0.0",
        "tslib": "^2.0.0"
      },
      "engines": {
        "node": ">=10"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/readable-stream": {
      "version": "3.6.2",
      "resolved": "https://registry.npmjs.org/readable-stream/-/readable-stream-3.6.2.tgz",
      "integrity": "sha512-9u/sniCrY3D5WdsERHzHE4G2YCXqoG5FTHUiCC4SIbr6XcLZBY05ya9EKjYek9O5xOAwjGq+1JdGBAS7Q9ScoA==",
      "license": "MIT",
      "dependencies": {
        "inherits": "^2.0.3",
        "string_decoder": "^1.1.1",
        "util-deprecate": "^1.0.1"
      },
      "engines": {
        "node": ">= 6"
      }
    },
    "node_modules/recharts": {
      "version": "3.11.3",
      "resolved": "https://registry.npmjs.org/recharts/-/recharts-3.11.3.tgz",
      "integrity": "sha512-W/ofl60Bw7Catpq1RkAHqHTbYCddYj4zDno/ay4HOy4vYd3rvD+RmwFifNbs3XaU5s8Exbv2w5iLERBeCCrLeQ==",
      "license": "MIT",
      "workspaces": [
        "www"
      ],
      "dependencies": {
        "@reduxjs/toolkit": "^1.9.0 || 2.x.x",
        "decimal.js-light": "^2.5.1",
        "es-toolkit": "^1.39.3",
        "eventemitter3": "^5.0.1",
        "immer": "^11.1.8",
        "react-redux": "8.x.x || 9.x.x",
        "reselect": "5.2.0",
        "tiny-invariant": "^1.3.3",
        "use-sync-external-store": "^1.2.2",
        "victory-vendor": "^38.1.1"
      },
      "engines": {
        "node": ">=18"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0",
        "react-dom": "^16.0.0 || ^17.0.0 || ^18.0.0 || ^19.0.0",
        "react-is": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/redux": {
      "version": "5.0.1",
      "resolved": "https://registry.npmjs.org/redux/-/redux-5.0.1.tgz",
      "integrity": "sha512-M9/ELqF6fy8FwmkpnF0S3YKOqMyoWJ4+CS5Efg2ct3oY9daQvd/Pc71FpGZsVsbl3Cpb+IIcjBDUnnyBdQbq4w==",
      "license": "MIT"
    },
    "node_modules/redux-thunk": {
      "version": "3.1.0",
      "resolved": "https://registry.npmjs.org/redux-thunk/-/redux-thunk-3.1.0.tgz",
      "integrity": "sha512-NW2r5T6ksUKXCabzhL9z+h206HQw/NJkcLm1GPImRQ8IzfXwRGqjVhKJGauHirT0DAuyy6hjdnMZaRoAcy0Klw==",
      "license": "MIT",
      "peerDependencies": {
        "redux": "^5.0.0"
      }
    },
    "node_modules/reselect": {
      "version": "5.2.0",
      "resolved": "https://registry.npmjs.org/reselect/-/reselect-5.2.0.tgz",
      "integrity": "sha512-AgZ3UOZm3YndfrJ4OYjgrT7bmCm/1iqkjvEfH/oYjzh6PD2qw4QuT3jjnXIrpdt4MTpMXclMT3lXbmRY+XRakw==",
      "license": "MIT"
    },
    "node_modules/rolldown": {
      "version": "1.2.5",
      "resolved": "https://registry.npmjs.org/rolldown/-/rolldown-1.2.5.tgz",
      "integrity": "sha512-VD2IE5PUG4Oj8zz2VGykiYd5wbnjdIiSsNQb8Qu5B+noEp+A78mu2iVvpp27g8es14Tk9rofNs5Tku9iQCS4fA==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@oxc-project/types": "=0.146.0",
        "@rolldown/pluginutils": "^1.0.0"
      },
      "bin": {
        "rolldown": "bin/cli.mjs"
      },
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      },
      "optionalDependencies": {
        "@rolldown/binding-android-arm-eabi": "1.2.5",
        "@rolldown/binding-android-arm64": "1.2.5",
        "@rolldown/binding-darwin-arm64": "1.2.5",
        "@rolldown/binding-darwin-x64": "1.2.5",
        "@rolldown/binding-freebsd-x64": "1.2.5",
        "@rolldown/binding-linux-arm-gnueabihf": "1.2.5",
        "@rolldown/binding-linux-arm64-gnu": "1.2.5",
        "@rolldown/binding-linux-arm64-musl": "1.2.5",
        "@rolldown/binding-linux-ppc64-gnu": "1.2.5",
        "@rolldown/binding-linux-s390x-gnu": "1.2.5",
        "@rolldown/binding-linux-x64-gnu": "1.2.5",
        "@rolldown/binding-linux-x64-musl": "1.2.5",
        "@rolldown/binding-openharmony-arm64": "1.2.5",
        "@rolldown/binding-win32-arm64-msvc": "1.2.5",
        "@rolldown/binding-win32-x64-msvc": "1.2.5"
      }
    },
    "node_modules/run-applescript": {
      "version": "7.1.0",
      "resolved": "https://registry.npmjs.org/run-applescript/-/run-applescript-7.1.0.tgz",
      "integrity": "sha512-DPe5pVFaAsinSaV6QjQ6gdiedWDcRCbUuiQfQa2wmWV7+xC9bGulGI8+TdRmoFkAPaBXk8CrAbnlY2ISniJ47Q==",
      "license": "MIT",
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/safe-buffer": {
      "version": "5.2.1",
      "resolved": "https://registry.npmjs.org/safe-buffer/-/safe-buffer-5.2.1.tgz",
      "integrity": "sha512-rp3So07KcdmmKbGvgaNxQSJr7bGVSVk5S9Eq1F+ppbRo70+YeaDxkw5Dd8NPN+GD6bjnYm2VuPuCXmpuYvmCXQ==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/feross"
        },
        {
          "type": "patreon",
          "url": "https://www.patreon.com/feross"
        },
        {
          "type": "consulting",
          "url": "https://feross.org/support"
        }
      ],
      "license": "MIT"
    },
    "node_modules/safe-stable-stringify": {
      "version": "2.5.0",
      "resolved": "https://registry.npmjs.org/safe-stable-stringify/-/safe-stable-stringify-2.5.0.tgz",
      "integrity": "sha512-b3rppTKm9T+PsVCBEOUR46GWI7fdOs00VKZ1+9c1EWDaDMvjQc6tUwuFyIprgGgTcWoVHSKrU8H31ZHA2e0RHA==",
      "license": "MIT",
      "engines": {
        "node": ">=10"
      }
    },
    "node_modules/safer-buffer": {
      "version": "2.1.2",
      "resolved": "https://registry.npmjs.org/safer-buffer/-/safer-buffer-2.1.2.tgz",
      "integrity": "sha512-YZo3K82SD7Riyi0E1EQPojLz7kpepnSQI9IyPbHHg1XXXevb5dJI7tpyN2ADxGcQbHG7vcyRHk0cbwqcQriUtg==",
      "license": "MIT"
    },
    "node_modules/scheduler": {
      "version": "0.28.0",
      "resolved": "https://registry.npmjs.org/scheduler/-/scheduler-0.28.0.tgz",
      "integrity": "sha512-juorfCmIkIw8tT+p5BXSm6PJjQF/ycEYmKyzURCIt/RaZIhL+PulbQ9Yu2z1HdOJDdqDTlxA1+xKBmHXJsczAw==",
      "license": "MIT"
    },
    "node_modules/semver": {
      "version": "7.8.5",
      "resolved": "https://registry.npmjs.org/semver/-/semver-7.8.5.tgz",
      "integrity": "sha512-Y7/KDsb8LjooZpwaqGyulO6DQlksgCncchHGk+sZIY4SBvUocMBEFH5Ur1fI4dV+Jvl0w6cjvucaIi40puRioA==",
      "license": "ISC",
      "bin": {
        "semver": "bin/semver.js"
      },
      "engines": {
        "node": ">=10"
      }
    },
    "node_modules/sharp": {
      "version": "0.35.5",
      "resolved": "https://registry.npmjs.org/sharp/-/sharp-0.35.5.tgz",
      "integrity": "sha512-Ywn4OnzGukp7CDMrp08RQ50YKmuwG47brZgIVPTvBaaAfQlRlygrRqSrxdCiL9M+LlzLBiJ68IR1QqvzHyjC7g==",
      "license": "Apache-2.0",
      "optional": true,
      "dependencies": {
        "@img/colour": "^1.1.0",
        "detect-libc": "^2.1.2",
        "semver": "^7.8.5"
      },
      "engines": {
        "node": ">=20.9.0"
      },
      "funding": {
        "url": "https://opencollective.com/libvips"
      },
      "optionalDependencies": {
        "@img/sharp-darwin-arm64": "0.35.5",
        "@img/sharp-darwin-x64": "0.35.5",
        "@img/sharp-freebsd-wasm32": "0.35.5",
        "@img/sharp-libvips-darwin-arm64": "1.3.4",
        "@img/sharp-libvips-darwin-x64": "1.3.4",
        "@img/sharp-libvips-linux-arm": "1.3.4",
        "@img/sharp-libvips-linux-arm64": "1.3.4",
        "@img/sharp-libvips-linux-ppc64": "1.3.4",
        "@img/sharp-libvips-linux-riscv64": "1.3.4",
        "@img/sharp-libvips-linux-s390x": "1.3.4",
        "@img/sharp-libvips-linux-x64": "1.3.4",
        "@img/sharp-libvips-linuxmusl-arm64": "1.3.4",
        "@img/sharp-libvips-linuxmusl-x64": "1.3.4",
        "@img/sharp-linux-arm": "0.35.5",
        "@img/sharp-linux-arm64": "0.35.5",
        "@img/sharp-linux-ppc64": "0.35.5",
        "@img/sharp-linux-riscv64": "0.35.5",
        "@img/sharp-linux-s390x": "0.35.5",
        "@img/sharp-linux-x64": "0.35.5",
        "@img/sharp-linuxmusl-arm64": "0.35.5",
        "@img/sharp-linuxmusl-x64": "0.35.5",
        "@img/sharp-webcontainers-wasm32": "0.35.5",
        "@img/sharp-win32-arm64": "0.35.5",
        "@img/sharp-win32-ia32": "0.35.5",
        "@img/sharp-win32-x64": "0.35.5"
      },
      "peerDependenciesMeta": {
        "@types/node": {
          "optional": true
        }
      }
    },
    "node_modules/siginfo": {
      "version": "2.0.0",
      "resolved": "https://registry.npmjs.org/siginfo/-/siginfo-2.0.0.tgz",
      "integrity": "sha512-ybx0WO1/8bSBLEWXZvEd7gMW3Sn3JFlW3TvX1nREbDLRNQNaeNN8WK0meBwPdAaOI7TtRRRJn/Es1zhrrCHu7g==",
      "dev": true,
      "license": "ISC"
    },
    "node_modules/simple-lru-cache": {
      "version": "0.0.2",
      "resolved": "https://registry.npmjs.org/simple-lru-cache/-/simple-lru-cache-0.0.2.tgz",
      "integrity": "sha512-uEv/AFO0ADI7d99OHDmh1QfYzQk/izT1vCmu/riQfh7qjBVUUgRT87E5s5h7CxWCA/+YoZerykpEthzVrW3LIw=="
    },
    "node_modules/smol-toml": {
      "version": "1.9.1",
      "resolved": "https://registry.npmjs.org/smol-toml/-/smol-toml-1.9.1.tgz",
      "integrity": "sha512-j7WyPdf0CJoutMzMoPLF/bVXHtKZIT9Rb4eGeEbWw8X2t5oirjPgpL+OpaENZrILYaXqYwnVH+qgUwVbl+pUJQ==",
      "license": "BSD-3-Clause",
      "engines": {
        "node": ">= 18"
      },
      "funding": {
        "url": "https://github.com/sponsors/cyyynthia"
      }
    },
    "node_modules/snowflake-sdk": {
      "version": "3.4.1",
      "resolved": "https://registry.npmjs.org/snowflake-sdk/-/snowflake-sdk-3.4.1.tgz",
      "integrity": "sha512-L4fvZJQdLO7Et7ul1fncfSQRrfs/32pl+sJiintBhk8xYiBpyUfgklAsKi9KCF8eUW3aItcyn1YP9dx8cMyJ9w==",
      "license": "Apache-2.0",
      "dependencies": {
        "@aws-crypto/sha256-js": "^5.2.0",
        "@aws-sdk/client-s3": "^3.1051.0",
        "@aws-sdk/client-sts": "^3.1051.0",
        "@aws-sdk/credential-provider-node": "^3.972.43",
        "@aws-sdk/ec2-metadata-service": "^3.1051.0",
        "@azure/identity": "^4.13.0",
        "@azure/storage-blob": "12.26.x",
        "@smithy/node-http-handler": "^4.4.9",
        "@smithy/protocol-http": "^5.3.8",
        "@smithy/signature-v4": "^5.3.8",
        "@techteamer/ocsp": "1.0.1",
        "asn1.js": "^5.4.1",
        "asn1.js-rfc2560": "^5.0.0",
        "asn1.js-rfc5280": "^3.0.0",
        "axios": "^1.15.1",
        "big-integer": "^1.6.43",
        "bignumber.js": "^9.1.2",
        "expand-tilde": "^2.0.2",
        "fast-xml-parser": "^5.4.1",
        "fastest-levenshtein": "^1.0.16",
        "generic-pool": "^3.8.2",
        "google-auth-library": "^10.1.0",
        "https-proxy-agent": "^7.0.2",
        "jsonwebtoken": "^9.0.3",
        "mime-types": "^2.1.29",
        "moment": "^2.29.4",
        "moment-timezone": "^0.5.15",
        "oauth4webapi": "^3.0.1",
        "open": "^7.3.1",
        "simple-lru-cache": "^0.0.2",
        "toml": "^5.0.0",
        "winston": "^3.1.0"
      },
      "engines": {
        "node": ">=20"
      },
      "peerDependencies": {
        "asn1.js": "^5.4.1"
      }
    },
    "node_modules/source-map-js": {
      "version": "1.2.4",
      "resolved": "https://registry.npmjs.org/source-map-js/-/source-map-js-1.2.4.tgz",
      "integrity": "sha512-J7ZjMvHd9O1fcT/5V09QWaaSl2BbWx3F6O08spde82Namf9UB0GxRVIPiNbVsdKkoizHiSpTodo3vp2bAy91MA==",
      "license": "BSD-3-Clause",
      "engines": {
        "node": ">=6.0.0"
      }
    },
    "node_modules/stack-trace": {
      "version": "0.0.10",
      "resolved": "https://registry.npmjs.org/stack-trace/-/stack-trace-0.0.10.tgz",
      "integrity": "sha512-KGzahc7puUKkzyMt+IqAep+TVNbKP+k2Lmwhub39m1AsTSkaDutx56aDCo+HLDzf/D26BIHTJWNiTG1KAJiQCg==",
      "license": "MIT",
      "engines": {
        "node": "*"
      }
    },
    "node_modules/stackback": {
      "version": "0.0.2",
      "resolved": "https://registry.npmjs.org/stackback/-/stackback-0.0.2.tgz",
      "integrity": "sha512-1XMJE5fQo1jGH6Y/7ebnwPOBEkIEnT4QF32d5R1+VXdXveM0IBMJt8zfaxX1P3QhVwrYe+576+jkANtSS2mBbw==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/std-env": {
      "version": "4.1.0",
      "resolved": "https://registry.npmjs.org/std-env/-/std-env-4.1.0.tgz",
      "integrity": "sha512-Rq7ybcX2RuC55r9oaPVEW7/xu3tj8u4GeBYHBWCychFtzMIr86A7e3PPEBPT37sHStKX3+TiX/Fr/ACmJLVlLQ==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/string_decoder": {
      "version": "1.3.0",
      "resolved": "https://registry.npmjs.org/string_decoder/-/string_decoder-1.3.0.tgz",
      "integrity": "sha512-hkRX8U1WjJFd8LsDJ2yQ/wWWxaopEsABU1XfkM8A+j0+85JAGppt16cr1Whg6KIbb4okU6Mql6BOj+uup/wKeA==",
      "license": "MIT",
      "dependencies": {
        "safe-buffer": "~5.2.0"
      }
    },
    "node_modules/strnum": {
      "version": "2.4.0",
      "resolved": "https://registry.npmjs.org/strnum/-/strnum-2.4.0.tgz",
      "integrity": "sha512-sHrVyWWdq28RbhjuJdZsA1SnGRJV6NiXbk6AXBxDOsgAcA+lmpUZCYjOdLBxkXMwis6RRe7dlZt4VlIWFVzkmg==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "dependencies": {
        "anynum": "^1.0.0"
      }
    },
    "node_modules/styled-jsx": {
      "version": "5.1.6",
      "resolved": "https://registry.npmjs.org/styled-jsx/-/styled-jsx-5.1.6.tgz",
      "integrity": "sha512-qSVyDTeMotdvQYoHWLNGwRFJHC+i+ZvdBRYosOFgC+Wg1vx4frN2/RG/NA7SYqqvKNLf39P2LSRA2pu6n0XYZA==",
      "license": "MIT",
      "dependencies": {
        "client-only": "0.0.1"
      },
      "engines": {
        "node": ">= 12.0.0"
      },
      "peerDependencies": {
        "react": ">= 16.8.0 || 17.x.x || ^18.0.0-0 || ^19.0.0-0"
      },
      "peerDependenciesMeta": {
        "@babel/core": {
          "optional": true
        },
        "babel-plugin-macros": {
          "optional": true
        }
      }
    },
    "node_modules/tailwind-merge": {
      "version": "3.7.2",
      "resolved": "https://registry.npmjs.org/tailwind-merge/-/tailwind-merge-3.7.2.tgz",
      "integrity": "sha512-iChEpEKqfjoBSXyv5GskXgJ6KaXqRyeOTpnP2U+Kjj2JPEAp2w5VKaHtV2VziHdOvFJXnEpV0rTh/uMsZxBAgg==",
      "license": "MIT",
      "funding": {
        "type": "github",
        "url": "https://github.com/sponsors/dcastil"
      }
    },
    "node_modules/tailwindcss": {
      "version": "4.3.5",
      "resolved": "https://registry.npmjs.org/tailwindcss/-/tailwindcss-4.3.5.tgz",
      "integrity": "sha512-FcQk9BuffmEHJP2G0XmB2SplU1aLTI7j07Kunk+U74Ny+XiWOtzXz9aujFZ/avntw1e2cOv/3PkgzflQ7gX2vQ==",
      "license": "MIT"
    },
    "node_modules/tapable": {
      "version": "2.3.3",
      "resolved": "https://registry.npmjs.org/tapable/-/tapable-2.3.3.tgz",
      "integrity": "sha512-uxc/zpqFg6x7C8vOE7lh6Lbda8eEL9zmVm/PLeTPBRhh1xCgdWaQ+J1CUieGpIfm2HdtsUpRv+HshiasBMcc6A==",
      "license": "MIT",
      "engines": {
        "node": ">=6"
      },
      "funding": {
        "type": "opencollective",
        "url": "https://opencollective.com/webpack"
      }
    },
    "node_modules/text-hex": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/text-hex/-/text-hex-1.0.0.tgz",
      "integrity": "sha512-uuVGNWzgJ4yhRaNSiubPY7OjISw4sw4E5Uv0wbjp+OzcbmVU/rsT8ujgcXJhn9ypzsgr5vlzpPqP+MBBKcGvbg==",
      "license": "MIT"
    },
    "node_modules/tiny-invariant": {
      "version": "1.3.3",
      "resolved": "https://registry.npmjs.org/tiny-invariant/-/tiny-invariant-1.3.3.tgz",
      "integrity": "sha512-+FbBPE1o9QAYvviau/qC5SE3caw21q3xkvWKBtja5vgqOWIHHJ3ioaq1VPfn/Szqctz2bU/oYeKd9/z5BL+PVg==",
      "license": "MIT"
    },
    "node_modules/tinybench": {
      "version": "2.9.0",
      "resolved": "https://registry.npmjs.org/tinybench/-/tinybench-2.9.0.tgz",
      "integrity": "sha512-0+DUvqWMValLmha6lr4kD8iAMK1HzV0/aKnCtWb9v9641TnP/MFb7Pc2bxoxQjTXAErryXVgUOfv2YqNllqGeg==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/tinyexec": {
      "version": "1.2.4",
      "resolved": "https://registry.npmjs.org/tinyexec/-/tinyexec-1.2.4.tgz",
      "integrity": "sha512-SHf/r48b7vOrjve9PxJo3MN5v5yuyjHvdUcrQffT3WXMUfnGmHDVbC4k3sHJaJTgZCwpUplIaAo5ANtMyp3YHg==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/tinyglobby": {
      "version": "0.2.17",
      "resolved": "https://registry.npmjs.org/tinyglobby/-/tinyglobby-0.2.17.tgz",
      "integrity": "sha512-wXR/dYpcqKmfWpEdZjiKJOwCNFndD0DMnrW/cYjVGttEkBfVgcLFHoNrlj47mjOVic9yyNu65alsgF4NQyTa2g==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "fdir": "^6.5.0",
        "picomatch": "^4.0.4"
      },
      "engines": {
        "node": ">=12.0.0"
      },
      "funding": {
        "url": "https://github.com/sponsors/SuperchupuDev"
      }
    },
    "node_modules/tinyrainbow": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/tinyrainbow/-/tinyrainbow-3.1.1.tgz",
      "integrity": "sha512-yau8yJdTt989Mm0Bd/236QnzEiPf2xLLTqUZRUJOo/3CB078LSwzei343DgtJVmfJKJE3TMINY1u42SQsP6mXw==",
      "dev": true,
      "license": "MIT",
      "engines": {
        "node": ">=14.0.0"
      }
    },
    "node_modules/toml": {
      "version": "5.0.0",
      "resolved": "https://registry.npmjs.org/toml/-/toml-5.0.0.tgz",
      "integrity": "sha512-bsqEd+g7fzlrw7LEynQ6W6aOK/lTOlepz5x1sJyIV9fTZVJS2Q76nuju6FK+gZhW5bUpvB7mCEqdR0u4WziMFw==",
      "license": "MIT",
      "engines": {
        "node": ">=20"
      }
    },
    "node_modules/triple-beam": {
      "version": "1.4.1",
      "resolved": "https://registry.npmjs.org/triple-beam/-/triple-beam-1.4.1.tgz",
      "integrity": "sha512-aZbgViZrg1QNcG+LULa7nhZpJTZSLm/mXnHXnbAbjmN5aSa0y7V+wvv6+4WaBtpISJzThKy+PIPxc1Nq1EJ9mg==",
      "license": "MIT",
      "engines": {
        "node": ">= 14.0.0"
      }
    },
    "node_modules/tslib": {
      "version": "2.8.1",
      "resolved": "https://registry.npmjs.org/tslib/-/tslib-2.8.1.tgz",
      "integrity": "sha512-oJFu94HQb+KVduSUQL7wnpmqnfmLsOA/nAh6b6EH0wCEoK0/mPeXU6c3wKDV83MkOuHPRHtSXKKU99IBazS/2w==",
      "license": "0BSD"
    },
    "node_modules/tw-animate-css": {
      "version": "1.4.0",
      "resolved": "https://registry.npmjs.org/tw-animate-css/-/tw-animate-css-1.4.0.tgz",
      "integrity": "sha512-7bziOlRqH0hJx80h/3mbicLW7o8qLsH5+RaLR2t+OHM3D0JlWGODQKQ4cxbK7WlvmUxpcj6Kgu6EKqjrGFe3QQ==",
      "license": "MIT",
      "funding": {
        "url": "https://github.com/sponsors/Wombosvideo"
      }
    },
    "node_modules/typescript": {
      "version": "7.0.2",
      "resolved": "https://registry.npmjs.org/typescript/-/typescript-7.0.2.tgz",
      "integrity": "sha512-8FYau96o3NKOhbjKi/qNvG/W5jhzxkbdm5sj9AbZ/5T5sWqn3hJgLfGx27sRKZWTvyzCP8dLRBTf5tBTSRVUNA==",
      "dev": true,
      "license": "Apache-2.0",
      "bin": {
        "tsc": "bin/tsc"
      },
      "engines": {
        "node": ">=16.20.0"
      },
      "optionalDependencies": {
        "@typescript/typescript-aix-ppc64": "7.0.2",
        "@typescript/typescript-darwin-arm64": "7.0.2",
        "@typescript/typescript-darwin-x64": "7.0.2",
        "@typescript/typescript-freebsd-arm64": "7.0.2",
        "@typescript/typescript-freebsd-x64": "7.0.2",
        "@typescript/typescript-linux-arm": "7.0.2",
        "@typescript/typescript-linux-arm64": "7.0.2",
        "@typescript/typescript-linux-loong64": "7.0.2",
        "@typescript/typescript-linux-mips64el": "7.0.2",
        "@typescript/typescript-linux-ppc64": "7.0.2",
        "@typescript/typescript-linux-riscv64": "7.0.2",
        "@typescript/typescript-linux-s390x": "7.0.2",
        "@typescript/typescript-linux-x64": "7.0.2",
        "@typescript/typescript-netbsd-arm64": "7.0.2",
        "@typescript/typescript-netbsd-x64": "7.0.2",
        "@typescript/typescript-openbsd-arm64": "7.0.2",
        "@typescript/typescript-openbsd-x64": "7.0.2",
        "@typescript/typescript-sunos-x64": "7.0.2",
        "@typescript/typescript-win32-arm64": "7.0.2",
        "@typescript/typescript-win32-x64": "7.0.2"
      }
    },
    "node_modules/undici": {
      "version": "6.29.1",
      "resolved": "https://registry.npmjs.org/undici/-/undici-6.29.1.tgz",
      "integrity": "sha512-EvRlUt/QqAEvXdQeRMYUfwOQsfzpDztykrG2owGEE/rBOBoYv9uF39ZzsNDh4lTFHhTr2XOZjKkYgueD12ZmGA==",
      "license": "MIT",
      "engines": {
        "node": ">=18.17"
      }
    },
    "node_modules/undici-types": {
      "version": "8.9.0",
      "resolved": "https://registry.npmjs.org/undici-types/-/undici-types-8.9.0.tgz",
      "integrity": "sha512-KTDyRTYX8sWmKXAikPHHSyc63CRPETMctyjKFupcC6OBLXT3xsN0e9aF7m+mIXutFWpUXuedtowG7iLOzp0kQg==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/use-callback-ref": {
      "version": "1.3.3",
      "resolved": "https://registry.npmjs.org/use-callback-ref/-/use-callback-ref-1.3.3.tgz",
      "integrity": "sha512-jQL3lRnocaFtu3V00JToYz/4QkNWswxijDaCVNZRiRTO3HQDLsdu1ZtmIUvV4yPp+rvWm5j0y0TG/S61cuijTg==",
      "license": "MIT",
      "dependencies": {
        "tslib": "^2.0.0"
      },
      "engines": {
        "node": ">=10"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/use-sidecar": {
      "version": "1.1.3",
      "resolved": "https://registry.npmjs.org/use-sidecar/-/use-sidecar-1.1.3.tgz",
      "integrity": "sha512-Fedw0aZvkhynoPYlA5WXrMCAMm+nSWdZt6lzJQ7Ok8S6Q+VsHmHpRWndVRJ8Be0ZbkfPc5LRYH+5XrzXcEeLRQ==",
      "license": "MIT",
      "dependencies": {
        "detect-node-es": "^1.1.0",
        "tslib": "^2.0.0"
      },
      "engines": {
        "node": ">=10"
      },
      "peerDependencies": {
        "@types/react": "*",
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0 || ^19.0.0-rc"
      },
      "peerDependenciesMeta": {
        "@types/react": {
          "optional": true
        }
      }
    },
    "node_modules/use-sync-external-store": {
      "version": "1.7.0",
      "resolved": "https://registry.npmjs.org/use-sync-external-store/-/use-sync-external-store-1.7.0.tgz",
      "integrity": "sha512-6L+EeigHMQhdaIPNIFUKwfWJSwWFQ8gJbJ2DLOs5sDIegTwR9fRxvnM3uciHKjIZhFz+KAv2emhWMRvDmMcY8A==",
      "license": "MIT",
      "peerDependencies": {
        "react": "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0"
      }
    },
    "node_modules/util-deprecate": {
      "version": "1.0.2",
      "resolved": "https://registry.npmjs.org/util-deprecate/-/util-deprecate-1.0.2.tgz",
      "integrity": "sha512-EPD5q1uXyFxJpCrLnCc1nHnq3gOa6DZBocAIiI2TaSCA7VCJ1UJDMagCzIkXNsUYfD1daK//LTEQ8xiIbrHtcw==",
      "license": "MIT"
    },
    "node_modules/victory-vendor": {
      "version": "38.1.1",
      "resolved": "https://registry.npmjs.org/victory-vendor/-/victory-vendor-38.1.1.tgz",
      "integrity": "sha512-noEFohUwHCd21U8wbPsUqPk1K3w3N1XvdH9UNffEvI3gQdZb6JTKhILbCXLPRorGGubk0C6Da3yXbc2xUEWYgg==",
      "license": "MIT AND ISC AND BSD-3-Clause",
      "dependencies": {
        "@types/d3-array": "^3.0.3",
        "@types/d3-ease": "^3.0.0",
        "@types/d3-interpolate": "^3.0.1",
        "@types/d3-scale": "^4.0.2",
        "@types/d3-shape": "^3.1.0",
        "@types/d3-time": "^3.0.0",
        "@types/d3-timer": "^3.0.0",
        "d3-array": "^3.1.6",
        "d3-ease": "^3.0.1",
        "d3-interpolate": "^3.0.1",
        "d3-scale": "^4.0.2",
        "d3-shape": "^3.1.0",
        "d3-time": "^3.0.0",
        "d3-timer": "^3.0.1"
      }
    },
    "node_modules/vite": {
      "version": "8.2.2",
      "resolved": "https://registry.npmjs.org/vite/-/vite-8.2.2.tgz",
      "integrity": "sha512-cFKLV/PRgAUlIRm5WjMjJ86jrftzpqcgH+Us+DS8mI3CDNiH30Whrz8uHL3+MOLPAgqbMBAqWdAHAphOAM+z/Q==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "lightningcss": "^1.33.0",
        "picomatch": "^4.0.5",
        "postcss": "^8.5.26",
        "rolldown": "~1.2.4",
        "tinyglobby": "^0.2.17"
      },
      "bin": {
        "vite": "bin/vite.js"
      },
      "engines": {
        "node": "^20.19.0 || >=22.12.0"
      },
      "funding": {
        "url": "https://github.com/vitejs/vite?sponsor=1"
      },
      "optionalDependencies": {
        "fsevents": "~2.3.3"
      },
      "peerDependencies": {
        "@types/node": "^20.19.0 || >=22.12.0",
        "@vitejs/devtools": "^0.4.0 || ^0.5.0",
        "esbuild": "^0.27.0 || ^0.28.0",
        "jiti": ">=1.21.0",
        "less": "^4.0.0",
        "sass": "^1.70.0",
        "sass-embedded": "^1.70.0",
        "stylus": ">=0.54.8",
        "sugarss": "^5.0.0",
        "terser": "^5.16.0",
        "tsx": "^4.8.1",
        "yaml": "^2.4.2"
      },
      "peerDependenciesMeta": {
        "@types/node": {
          "optional": true
        },
        "@vitejs/devtools": {
          "optional": true
        },
        "esbuild": {
          "optional": true
        },
        "jiti": {
          "optional": true
        },
        "less": {
          "optional": true
        },
        "sass": {
          "optional": true
        },
        "sass-embedded": {
          "optional": true
        },
        "stylus": {
          "optional": true
        },
        "sugarss": {
          "optional": true
        },
        "terser": {
          "optional": true
        },
        "tsx": {
          "optional": true
        },
        "yaml": {
          "optional": true
        }
      }
    },
    "node_modules/vitest": {
      "version": "4.1.11",
      "resolved": "https://registry.npmjs.org/vitest/-/vitest-4.1.11.tgz",
      "integrity": "sha512-fhACrNXUidIbGSBr5FlbuBkO7VWC1ZyLl0DO4CU2DrQoAPxX84Ysxs+HeGQpii5lZWV1Q4gBZTTu49mF+A6Edw==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "@vitest/expect": "4.1.11",
        "@vitest/mocker": "4.1.11",
        "@vitest/pretty-format": "4.1.11",
        "@vitest/runner": "4.1.11",
        "@vitest/snapshot": "4.1.11",
        "@vitest/spy": "4.1.11",
        "@vitest/utils": "4.1.11",
        "es-module-lexer": "^2.0.0",
        "expect-type": "^1.3.0",
        "magic-string": "^0.30.21",
        "obug": "^2.1.1",
        "pathe": "^2.0.3",
        "picomatch": "^4.0.3",
        "std-env": "^4.0.0-rc.1",
        "tinybench": "^2.9.0",
        "tinyexec": "^1.0.2",
        "tinyglobby": "^0.2.15",
        "tinyrainbow": "^3.1.0",
        "vite": "^6.0.0 || ^7.0.0 || ^8.0.0",
        "why-is-node-running": "^2.3.0"
      },
      "bin": {
        "vitest": "vitest.mjs"
      },
      "engines": {
        "node": "^20.0.0 || ^22.0.0 || >=24.0.0"
      },
      "funding": {
        "url": "https://opencollective.com/vitest"
      },
      "peerDependencies": {
        "@edge-runtime/vm": "*",
        "@opentelemetry/api": "^1.9.0",
        "@types/node": "^20.0.0 || ^22.0.0 || >=24.0.0",
        "@vitest/browser-playwright": "4.1.11",
        "@vitest/browser-preview": "4.1.11",
        "@vitest/browser-webdriverio": "4.1.11",
        "@vitest/coverage-istanbul": "4.1.11",
        "@vitest/coverage-v8": "4.1.11",
        "@vitest/ui": "4.1.11",
        "happy-dom": "*",
        "jsdom": "*",
        "vite": "^6.0.0 || ^7.0.0 || ^8.0.0"
      },
      "peerDependenciesMeta": {
        "@edge-runtime/vm": {
          "optional": true
        },
        "@opentelemetry/api": {
          "optional": true
        },
        "@types/node": {
          "optional": true
        },
        "@vitest/browser-playwright": {
          "optional": true
        },
        "@vitest/browser-preview": {
          "optional": true
        },
        "@vitest/browser-webdriverio": {
          "optional": true
        },
        "@vitest/coverage-istanbul": {
          "optional": true
        },
        "@vitest/coverage-v8": {
          "optional": true
        },
        "@vitest/ui": {
          "optional": true
        },
        "happy-dom": {
          "optional": true
        },
        "jsdom": {
          "optional": true
        },
        "vite": {
          "optional": false
        }
      }
    },
    "node_modules/web-streams-polyfill": {
      "version": "3.3.3",
      "resolved": "https://registry.npmjs.org/web-streams-polyfill/-/web-streams-polyfill-3.3.3.tgz",
      "integrity": "sha512-d2JWLCivmZYTSIoge9MsgFCZrt571BikcWGYkjC1khllbTeDlGqZ2D8vD8E/lJa8WGWbb7Plm8/XJYV7IJHZZw==",
      "license": "MIT",
      "engines": {
        "node": ">= 8"
      }
    },
    "node_modules/why-is-node-running": {
      "version": "2.3.0",
      "resolved": "https://registry.npmjs.org/why-is-node-running/-/why-is-node-running-2.3.0.tgz",
      "integrity": "sha512-hUrmaWBdVDcxvYqnyh09zunKzROWjbZTiNy8dBEjkS7ehEDQibXJ7XvlmtbwuTclUiIyN+CyXQD4Vmko8fNm8w==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "siginfo": "^2.0.0",
        "stackback": "0.0.2"
      },
      "bin": {
        "why-is-node-running": "cli.js"
      },
      "engines": {
        "node": ">=8"
      }
    },
    "node_modules/winston": {
      "version": "3.19.0",
      "resolved": "https://registry.npmjs.org/winston/-/winston-3.19.0.tgz",
      "integrity": "sha512-LZNJgPzfKR+/J3cHkxcpHKpKKvGfDZVPS4hfJCc4cCG0CgYzvlD6yE/S3CIL/Yt91ak327YCpiF/0MyeZHEHKA==",
      "license": "MIT",
      "dependencies": {
        "@colors/colors": "^1.6.0",
        "@dabh/diagnostics": "^2.0.8",
        "async": "^3.2.3",
        "is-stream": "^2.0.0",
        "logform": "^2.7.0",
        "one-time": "^1.0.0",
        "readable-stream": "^3.4.0",
        "safe-stable-stringify": "^2.3.1",
        "stack-trace": "0.0.x",
        "triple-beam": "^1.3.0",
        "winston-transport": "^4.9.0"
      },
      "engines": {
        "node": ">= 12.0.0"
      }
    },
    "node_modules/winston-transport": {
      "version": "4.9.0",
      "resolved": "https://registry.npmjs.org/winston-transport/-/winston-transport-4.9.0.tgz",
      "integrity": "sha512-8drMJ4rkgaPo1Me4zD/3WLfI/zPdA9o2IipKODunnGDcuqbHwjsbB79ylv04LCGGzU0xQ6vTznOMpQGaLhhm6A==",
      "license": "MIT",
      "dependencies": {
        "logform": "^2.7.0",
        "readable-stream": "^3.6.2",
        "triple-beam": "^1.3.0"
      },
      "engines": {
        "node": ">= 12.0.0"
      }
    },
    "node_modules/wsl-utils": {
      "version": "0.1.0",
      "resolved": "https://registry.npmjs.org/wsl-utils/-/wsl-utils-0.1.0.tgz",
      "integrity": "sha512-h3Fbisa2nKGPxCpm89Hk33lBLsnaGBvctQopaBSOW/uIs6FTe1ATyAnKFJrzVs9vpGdsTe73WF3V4lIsk4Gacw==",
      "license": "MIT",
      "dependencies": {
        "is-wsl": "^3.1.0"
      },
      "engines": {
        "node": ">=18"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/wsl-utils/node_modules/is-wsl": {
      "version": "3.1.1",
      "resolved": "https://registry.npmjs.org/is-wsl/-/is-wsl-3.1.1.tgz",
      "integrity": "sha512-e6rvdUCiQCAuumZslxRJWR/Doq4VpPR82kqclvcS0efgt430SlGIk05vdCN58+VrzgtIcfNODjozVielycD4Sw==",
      "license": "MIT",
      "dependencies": {
        "is-inside-container": "^1.0.0"
      },
      "engines": {
        "node": ">=16"
      },
      "funding": {
        "url": "https://github.com/sponsors/sindresorhus"
      }
    },
    "node_modules/xml-naming": {
      "version": "0.1.0",
      "resolved": "https://registry.npmjs.org/xml-naming/-/xml-naming-0.1.0.tgz",
      "integrity": "sha512-k8KO9hrMyNk6tUWqUfkTEZbezRRpONVOzUTnc97VnCvyj6Tf9lyUR9EDAIeiVLv56jsMcoXEwjW8Kv5yPY52lw==",
      "funding": [
        {
          "type": "github",
          "url": "https://github.com/sponsors/NaturalIntelligence"
        }
      ],
      "license": "MIT",
      "engines": {
        "node": ">=16.0.0"
      }
    }
  }
}
*
∫ÇçŸ a6b96d3e879f4b5dd83d6b0915682d2a
Ê
cedars_app/package.jsonû{
  "name": "snowflake-nextjs-app",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "test": "vitest run"
  },
  "dependencies": {
    "@radix-ui/react-dialog": "^1.3.1",
    "@radix-ui/react-separator": "^1.2.0",
    "@radix-ui/react-slot": "^1.2.4",
    "@snowflake/sar-sdk": "0.1.0",
    "@tailwindcss/postcss": "^4.3.5",
    "@tanstack/react-query": "^5.108.4",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "lucide-react": "^1.85.0",
    "next": "^16.4.6",
    "postcss": "^8.5.33",
    "react": "^19.3.1",
    "react-dom": "^19.3.1",
    "recharts": "^3.11.3",
    "snowflake-sdk": "^3.4.1",
    "tailwind-merge": "^3.7.2",
    "tailwindcss": "^4.3.4",
    "tw-animate-css": "^1.4.0"
  },
  "devDependencies": {
    "@types/node": "^26.6.11",
    "@types/react": "^19.3.3",
    "@types/react-dom": "^19.3.0",
    "typescript": "^7.0.2",
    "vitest": "^4.1.11"
  },
  "overrides": {
    "axios": "^1.16.1",
    "postcss": "^8.5.33"
  }
}
*
∫ÇçŸ a840076b6a82077866e203ec5a45a90c
Á
cedars_app/tsconfig.jsonû{
  "compilerOptions": {
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": true,
    "target": "ES6",
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "incremental": true,
    "plugins": [
      {
        "name": "next"
      }
    ],
    "types": ["node"],
    "paths": {
      "@/*": ["./*"]
    }
  },
  "include": [
    "next-env.d.ts",
    "**/*.ts",
    "**/*.tsx",
    ".next/types/**/*.ts",
    ".next/dev/types/**/*.ts"
  ],
  "exclude": ["node_modules"]
}
*
∫ÇçŸ 6df7043bda69ac2184a6e4949359b6f7
‚A
kcedars_app/etl/sources/all_pas_2025_filing_summary_c_n_s_included_cca_rens_included_16oct2026_at_213357.csv∆@Primary Sector,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
<<Portfolio (all Sectors)>>,3617155982,1.60,3.65,2.24,10.72,2.62,0.00,0.00,985709882,3370135592,720103,109882474,10509488862,2005567,185937541
PGE,1445562937,1.83,5.97,2.40,27.15,3.45,0.00,0.00,233019913,1480029886,304537,43945434,1519048883,310724,48662820
SDGE,314818379,1.74,4.01,2.49,13.00,1.85,0.00,0.00,77793188,321589117,64634,5764668,348518267,68886,7195553
SCE,1289166884,1.68,4.03,2.16,8.68,3.28,0.00,0.00,318077273,1472744364,325465,3326740,1587976901,344151,4532456
SCG,534091041,1.85,3.37,2.82,8.99,3.18,0.00,0.00,153968285,9569977,3504,55010231,14558709,4703,95729027
AVA,7991077,0.76,1.82,0.90,2.89,0.40,0.00,0.00,4487683,11688900,1334,39116,12304105,1405,41175
BAY,5692346,0.14,0.16,0.38,0.60,0.17,0.00,0.00,40267811,1882200,495,222543,2308996,844,335229
CCR,2406400,0.29,0.29,1.98,2.03,0.32,0.00,0.00,10921551,-1346036,12,214346,-1326986,15,221691
CPSF,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,501471,0,0,0,0,0,0
IREN,572750,0.04,0.04,0.12,0.24,0.04,0.00,0.00,14085843,950000,71,1425,1000000,75,1500
MCE,23756413,0.84,1.24,1.64,4.58,0.87,0.00,0.00,19193096,29603905,3105,374469,31846472,3420,473803
RRN,763517,0.14,0.14,0.67,0.96,0.16,0.00,0.00,9882900,-362808,42,84086,-215940,68,92675
SDRN,5888617,0.21,0.20,0.60,0.56,0.17,0.00,0.00,32755736,3864663,203,200788,5539085,372,274934
SCR,26735862,0.34,0.53,0.63,1.77,0.43,0.00,0.00,53399639,34540282,15872,557019,48063311,22700,758299
TCR,7992426,0.31,0.47,0.57,1.60,0.37,0.00,0.00,17355492,5381143,828,141611,8585627,1257,148142
<<Residential>>,259654349,0.91,1.04,1.86,2.53,0.79,0.00,0.00,251701087,513868836,168692,29462718,549603175,176444,32993433
PGE,72010449,1.20,1.30,5.82,9.03,0.64,0.00,0.00,51379512,302689270,73724,11022706,308817460,74124,11584374
SDGE,24070682,1.10,1.19,2.30,2.74,0.66,0.00,0.00,19982147,48578871,14330,1608010,49718699,15127,1792993
SCE,121706119,0.99,1.23,1.69,2.54,1.02,0.00,0.00,64611446,154665006,77232,1355687,179817088,82875,1919596
SCG,71114149,1.19,1.31,2.09,2.48,1.29,0.00,0.00,54816023,4241139,2434,14603816,5107468,2759,16522644
BAY,3784213,0.21,0.24,0.34,0.45,0.26,0.00,0.00,18713146,-825300,180,227963,-541004,512,340935
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3745125,0,0,0,0,0,0
MCE,3639008,0.46,0.69,0.70,1.46,0.69,0.00,0.00,5584890,332692,62,173919,314988,87,196806
RRN,194232,0.13,0.15,0.42,0.68,0.16,0.00,0.00,4413661,-244178,12,40340,-196304,23,48995
SDRN,698525,0.16,0.13,0.27,0.20,0.13,0.00,0.00,8280001,-477015,0,75606,-476362,0,76130
SCR,7961470,0.53,0.73,0.84,1.50,0.73,0.00,0.00,11194127,4607681,535,238522,6687416,723,374315
TCR,2758169,0.29,0.31,0.69,0.84,0.30,0.00,0.00,8981010,300668,182,116149,353727,214,136646
<<Public>>,99383358,0.73,1.08,1.30,3.03,0.83,0.00,0.00,92995590,69973618,11556,3626037,100179427,15953,5205852
PGE,20104776,0.85,1.06,1.60,2.60,1.08,0.00,0.00,18910592,6985890,1404,1025480,13905668,2523,1287595
SDGE,17071057,1.13,1.56,1.88,3.43,0.54,0.00,0.00,11194004,13581124,1284,333904,20060908,1970,475003
SCE,34940564,1.20,2.10,1.82,5.26,1.51,0.00,0.00,16888822,27912444,2252,754562,37822598,3863,888061
SCG,13594972,1.33,1.63,2.37,3.56,1.43,0.00,0.00,8871874,755938,255,1121901,1594482,565,2059511
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2015928,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,298125,0,0,0,0,0,0
IREN,572750,0.06,0.07,0.12,0.24,0.07,0.00,0.00,7959152,950000,71,1425,1000000,75,1500
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,344867,0,0,0,0,0,0
SDRN,1814064,0.38,0.38,0.95,0.95,0.36,0.00,0.00,5515290,101716,86,125319,791155,175,199021
SCR,11285175,0.31,0.58,0.52,2.37,0.58,0.00,0.00,20996936,19686507,6205,263447,25004616,6781,295161
<<Portfolio Support>>,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,52843857,0,0,0,0,0,0
PGE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,16028896,0,0,0,0,0,0
SDGE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4886903,0,0,0,0,0,0
SCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,17623278,0,0,0,0,0,0
SCG,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4643527,0,0,0,0,0,0
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1869696,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1092161,0,0,0,0,0,0
IREN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,704775,0,0,0,0,0,0
MCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,445600,0,0,0,0,0,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,661009,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3149590,0,0,0,0,0,0
SCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1189610,0,0,0,0,0,0
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,548812,0,0,0,0,0,0
<<Industrial>>,196858356,1.91,2.30,3.04,4.17,1.51,0.00,0.00,88185042,148920497,16515,10760062,180721379,20525,15767744
PGE,74751303,2.54,3.30,4.92,8.98,1.51,0.00,0.00,22980472,61053111,6234,5579573,65808460,6874,6790874
SDGE,11460465,1.90,2.49,4.82,12.08,0.75,0.00,0.00,4639592,9185055,973,347832,11409825,1243,567870
SCE,62529787,1.28,1.44,1.65,1.93,1.25,0.00,0.00,45116987,77742851,9282,91847,102334120,12364,183694
SCG,46795750,2.58,3.25,5.19,8.93,3.13,0.00,0.00,14668951,0,0,4660633,0,0,8108681
MCE,1321051,1.54,1.73,4.08,5.74,1.57,0.00,0.00,779041,939479,27,80176,1168974,44,116625
<<Cross-Cutting>>,2625876058,2.01,12.62,2.38,345.54,10.35,0.00,0.00,225169182,2320045642,467910,50565058,9252957921,1715154,108528731
PGE,1175503248,2.06,21.92,2.27,0.00,13.37,0.00,0.00,60333357,1059504705,213922,21300983,1060396350,214125,21306428
SDGE,214007300,2.09,14.77,2.44,0.00,13.20,0.00,0.00,13670614,213901464,43113,2142712,213901464,43113,2142712
SCE,932331923,2.13,16.82,2.44,0.00,14.82,0.00,0.00,72567028,1045535605,210735,0,1045535605,210735,0
SCG,304033587,2.00,7.14,2.59,40.01,6.81,0.00,0.00,35900774,1103869,139,27121363,1843071,231,57609352
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,8325928,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3481837,0,0,0,0,0,0
IREN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,5421917,0,0,0,0,0,0
MCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2726669,0,0,0,0,0,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2797196,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,7558036,0,0,0,0,0,0
SCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,7027887,0,0,0,0,0,0
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,5357939,0,0,0,0,0,0
<<Commercial>>,397307848,1.26,1.61,1.99,3.05,1.00,0.00,0.00,247660115,291085150,43711,13622533,383261138,57963,20445855
PGE,87876810,1.41,1.68,2.61,3.69,0.88,0.00,0.00,51827122,42226432,8013,3871827,56117356,10717,5830188
SDGE,47071039,1.62,2.15,2.90,5.17,0.74,0.00,0.00,22371502,35527138,4787,1262162,52256446,7183,2126872
SCE,131478137,1.16,1.39,1.51,1.91,1.08,0.00,0.00,96665732,159204177,24720,1107969,211165187,32546,1507753
SCG,90291948,2.28,2.93,4.26,7.27,2.57,0.00,0.00,31246560,3042437,624,6978429,5148522,1044,10547421
AVA,7991077,0.76,1.82,0.90,2.89,0.40,0.00,0.00,4487683,11688900,1334,39116,12304105,1405,41175
BAY,1908133,0.16,0.21,0.55,2.89,0.21,0.00,0.00,9343113,2707500,315,-5421,2850000,332,-5706
CCR,2406400,1.03,1.04,1.98,2.03,1.78,0.00,0.00,2304303,-1346036,12,214346,-1326986,15,221691
CPSF,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,501471,0,0,0,0,0,0
MCE,18232300,1.17,1.99,2.13,8.31,1.09,0.00,0.00,9216182,27638991,3005,87155,29574606,3271,125008
RRN,569285,0.43,0.43,1.45,1.47,0.50,0.00,0.00,1666168,-118631,30,43746,-19636,45,43680
SDRN,3376028,0.38,0.42,0.72,0.86,0.24,0.00,0.00,8252819,4239962,117,-137,5224292,197,-217
SCR,872433,0.10,0.11,0.26,0.38,0.11,0.00,0.00,7733933,1193806,107,-2119,1735346,168,-3506
TCR,5234257,0.51,2.30,0.53,2.93,0.77,0.00,0.00,2043527,5080475,646,25462,8231900,1043,11496
<<Agricultural>>,38076013,0.94,1.42,1.59,3.66,0.63,0.00,0.00,27155010,26241849,11718,1846066,42765823,19528,2995926
PGE,15316352,0.87,1.34,1.55,4.14,0.65,0.00,0.00,11559962,7570478,1240,1144865,14003590,2361,1863361
SDGE,1137836,0.92,1.10,2.68,5.20,0.62,0.00,0.00,1048426,815465,147,70048,1170925,250,90103
SCE,6180354,0.96,1.36,1.65,3.26,0.48,0.00,0.00,4603981,7684281,1243,16675,11302304,1768,33351
SCG,8260635,1.81,2.21,3.52,5.46,2.12,0.00,0.00,3820575,426594,52,524088,865166,104,881418
MCE,564053,1.29,1.29,7.63,7.76,0.53,0.00,0.00,440714,692742,11,33219,787904,18,35364
SCR,6616783,0.69,1.27,0.89,2.20,0.39,0.00,0.00,5257146,9052289,9025,57170,14635933,15028,92330
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,424205,0,0,0,0,0,0
*
∫ÇçŸ 9f83fca1bf874f04ee9b1324b4e2cbee
◊5
SReferences/Budget filings/programs_in_2024_statewide_filing_17dec2026_at_000616.csv”4Program ID,Program Name,Lead PA,Primary Sector,Parent Program,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
SW_CSA_Appl,Codes and Standards Appliance Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,637363146,6.19,150.02,6.45,0.00,109.13,0.00,0.00,4248447,686210438.57,94707.17,15688791.00,4016710797.33,376865.51,29013829.22
SW_CSA_Bldg,Codes and Standards Building Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,1599797760,2.08,196.30,2.10,0.00,249.18,0.00,0.00,8149584,1218777366.83,249658.11,29383602.68,2513781154.48,555588.55,52395127.81
SW_CSA_Natl,Codes and Standards National Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,410383876,1.78,80.64,1.82,0.00,15.50,0.00,0.00,5088827,555560695.94,142125.04,3026059.69,3160349829.17,811603.78,21142210.35
SW_ETP_Elec,Emerging Technology Programs - Electric,Southern California Edison (SCE),Cross-Cutting,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,17819947,0.00,0.00,0.00,0.00,0.00,0.00
SW_ETP_Gas,Emerging Technology Programs - Gas,Southern California Gas (SCG),Cross-Cutting,Statewide Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3000000,0.00,0.00,0.00,0.00,0.00,0.00
SW_FS,Food Service,Southern California Gas (SCG),Commercial,Statewide Programs,28878875,1.09,1.65,1.71,3.69,1.27,0.00,0.00,18000000,7817969.79,1623.51,1595487.54,12936750.74,2695.85,2639482.23
SW_HVAC_QIQM,SW HVAC QI/QM Program,San Diego Gas & Electric (SDGE),Residential,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,8147873,0.00,0.00,0.00,0.00,0.00,0.00
SW_HVAC_Up_Com,SW HVAC Upstream Commercial,San Diego Gas & Electric (SDGE),Commercial,,14618639,1.25,1.51,1.84,2.48,0.58,0.00,0.00,9974970,10576018.37,5479.40,119669.36,18907470.36,9533.92,413596.22
SW_HVAC_Up_Res,SW HVAC Upstream Residential,San Diego Gas & Electric (SDGE),Residential,,4870148,1.02,1.21,1.80,2.50,3.00,0.00,0.00,3693460,-2292844.98,11.40,367861.14,-2278029.39,20.72,368984.63
SW_IP_Colleges,Institutional Partnerships - Colleges,Southern California Edison (SCE),Public,,3610805,1.03,1.58,2.26,9.57,0.84,0.00,0.00,2301563,5365741.60,210.06,69783.37,6004147.11,346.32,139043.39
SW_IP_Gov,Institutional Partnerships - Government,Pacific Gas & Electric (PGE),Public,Institutional Partnerships,8297614,1.69,2.19,2.89,4.77,0.72,0.00,0.00,3867166,6757632.32,2026.91,298179.50,11559580.78,3595.25,599937.87
SW_MCWH,Midstream Commercial Water Heating,Southern California Gas (SCG),Commercial,Statewide Programs,93488485,4.77,6.13,6.83,10.02,6.13,0.00,0.00,15000000,-822144.91,-16.31,4088618.97,-900416.37,-26.97,6768093.52
SW_NC_NonRes_Ag_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,379331,0.64,0.85,1.44,3.27,0.68,0.00,0.00,447538,115056.19,12.22,14091.84,230112.38,24.44,28183.68
SW_NC_NonRes_Ag_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,1431847,0.53,0.79,1.26,5.20,0.50,0.00,0.00,1826422,980523.93,312.36,20079.34,1961047.86,624.72,40158.68
SW_NC_NonRes_Com_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,4025484,0.82,1.55,1.20,3.89,1.45,0.00,0.00,2622191,118852.42,22.84,209079.17,224447.91,41.11,416571.97
SW_NC_NonRes_Com_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,2819925,0.89,1.27,1.71,4.07,0.72,0.00,0.00,2216297,1090908.81,397.06,104526.88,2173772.84,733.96,164993.29
SW_NC_NonRes_Ind_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,1578684,1.84,2.72,2.38,4.07,2.72,0.00,0.00,591422,198.63,0.39,83738.37,397.27,0.77,167476.74
SW_NC_NonRes_Ind_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,16073648,1.66,5.59,1.87,8.97,2.44,0.00,0.00,2923385,3462237.80,538.68,653128.19,6924475.60,1077.35,1306256.39
SW_NC_NonRes_Pub_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,12779431,1.11,2.61,1.31,4.09,2.59,0.00,0.00,4981299,69351.79,-49.58,673131.67,81590.34,-58.33,791919.62
SW_NC_NonRes_Pub_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,1513978,0.97,1.72,1.60,5.78,0.88,0.00,0.00,886602,736144.09,377.80,38102.27,866051.87,444.47,44826.21
SW_NC_NonRes_Res_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,6608647,0.98,1.72,1.38,3.58,1.72,0.00,0.00,3887557,548.84,3.02,350540.02,1097.67,6.04,701080.04
SW_NC_NonRes_Res_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,7703067,1.09,2.06,1.73,6.86,1.14,0.00,0.00,3777301,2344370.11,602.56,273347.49,4688740.22,1205.11,546694.98
SW_NC_Res_electric,New Construction - Residential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,21913996,1.63,1.59,2.42,2.34,1.78,0.00,0.00,12846232,-786200.32,0.00,421257.21,-768069.57,0.00,433032.00
SW_NC_Res_mixed,New Construction - Residential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_PLA,SW Plug Load and Appliances,San Diego Gas & Electric (SDGE),Residential,,6722409,0.63,0.72,1.12,1.47,0.65,0.00,0.00,10500000,66286.19,243.11,469792.54,2712763.14,484.15,582463.53
SW_UL,Upstream Lighting,Southern California Edison (SCE),Commercial,Commercial Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_CC,Workforce Education and Training - Career Connections,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1100000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_Work,Workforce Education and Training Career & Workforce Readiness,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2200000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WP,Water and Wastewater Pumping,Southern California Edison (SCE),Public,,4689676,1.07,1.51,1.86,3.72,1.36,0.00,0.00,3179846,5465583.26,618.17,98375.53,10141294.97,1534.51,204662.94
*
≠”åŸ 17df3ae4f2eb25c3e47103f82ddce7db
◊5
SReferences/Budget filings/programs_in_2024_statewide_filing_17dec2026_at_000655.csv”4Program ID,Program Name,Lead PA,Primary Sector,Parent Program,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
SW_CSA_Appl,Codes and Standards Appliance Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,637363146,6.19,150.02,6.45,0.00,109.13,0.00,0.00,4248447,686210438.57,94707.17,15688791.00,4016710797.33,376865.51,29013829.22
SW_CSA_Bldg,Codes and Standards Building Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,1599797760,2.08,196.30,2.10,0.00,249.18,0.00,0.00,8149584,1218777366.83,249658.11,29383602.68,2513781154.48,555588.55,52395127.81
SW_CSA_Natl,Codes and Standards National Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,410383876,1.78,80.64,1.82,0.00,15.50,0.00,0.00,5088827,555560695.94,142125.04,3026059.69,3160349829.17,811603.78,21142210.35
SW_ETP_Elec,Emerging Technology Programs - Electric,Southern California Edison (SCE),Cross-Cutting,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,17819947,0.00,0.00,0.00,0.00,0.00,0.00
SW_ETP_Gas,Emerging Technology Programs - Gas,Southern California Gas (SCG),Cross-Cutting,Statewide Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3000000,0.00,0.00,0.00,0.00,0.00,0.00
SW_FS,Food Service,Southern California Gas (SCG),Commercial,Statewide Programs,28878875,1.09,1.65,1.71,3.69,1.27,0.00,0.00,18000000,7817969.79,1623.51,1595487.54,12936750.74,2695.85,2639482.23
SW_HVAC_QIQM,SW HVAC QI/QM Program,San Diego Gas & Electric (SDGE),Residential,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,8147873,0.00,0.00,0.00,0.00,0.00,0.00
SW_HVAC_Up_Com,SW HVAC Upstream Commercial,San Diego Gas & Electric (SDGE),Commercial,,14618639,1.25,1.51,1.84,2.48,0.58,0.00,0.00,9974970,10576018.37,5479.40,119669.36,18907470.36,9533.92,413596.22
SW_HVAC_Up_Res,SW HVAC Upstream Residential,San Diego Gas & Electric (SDGE),Residential,,4870148,1.02,1.21,1.80,2.50,3.00,0.00,0.00,3693460,-2292844.98,11.40,367861.14,-2278029.39,20.72,368984.63
SW_IP_Colleges,Institutional Partnerships - Colleges,Southern California Edison (SCE),Public,,3610805,1.03,1.58,2.26,9.57,0.84,0.00,0.00,2301563,5365741.60,210.06,69783.37,6004147.11,346.32,139043.39
SW_IP_Gov,Institutional Partnerships - Government,Pacific Gas & Electric (PGE),Public,Institutional Partnerships,8297614,1.69,2.19,2.89,4.77,0.72,0.00,0.00,3867166,6757632.32,2026.91,298179.50,11559580.78,3595.25,599937.87
SW_MCWH,Midstream Commercial Water Heating,Southern California Gas (SCG),Commercial,Statewide Programs,93488485,4.77,6.13,6.83,10.02,6.13,0.00,0.00,15000000,-822144.91,-16.31,4088618.97,-900416.37,-26.97,6768093.52
SW_NC_NonRes_Ag_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,379331,0.64,0.85,1.44,3.27,0.68,0.00,0.00,447538,115056.19,12.22,14091.84,230112.38,24.44,28183.68
SW_NC_NonRes_Ag_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,1431847,0.53,0.79,1.26,5.20,0.50,0.00,0.00,1826422,980523.93,312.36,20079.34,1961047.86,624.72,40158.68
SW_NC_NonRes_Com_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,4025484,0.82,1.55,1.20,3.89,1.45,0.00,0.00,2622191,118852.42,22.84,209079.17,224447.91,41.11,416571.97
SW_NC_NonRes_Com_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,2819925,0.89,1.27,1.71,4.07,0.72,0.00,0.00,2216297,1090908.81,397.06,104526.88,2173772.84,733.96,164993.29
SW_NC_NonRes_Ind_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,1578684,1.84,2.72,2.38,4.07,2.72,0.00,0.00,591422,198.63,0.39,83738.37,397.27,0.77,167476.74
SW_NC_NonRes_Ind_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,16073648,1.66,5.59,1.87,8.97,2.44,0.00,0.00,2923385,3462237.80,538.68,653128.19,6924475.60,1077.35,1306256.39
SW_NC_NonRes_Pub_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,12779431,1.11,2.61,1.31,4.09,2.59,0.00,0.00,4981299,69351.79,-49.58,673131.67,81590.34,-58.33,791919.62
SW_NC_NonRes_Pub_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,1513978,0.97,1.72,1.60,5.78,0.88,0.00,0.00,886602,736144.09,377.80,38102.27,866051.87,444.47,44826.21
SW_NC_NonRes_Res_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,6608647,0.98,1.72,1.38,3.58,1.72,0.00,0.00,3887557,548.84,3.02,350540.02,1097.67,6.04,701080.04
SW_NC_NonRes_Res_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,7703067,1.09,2.06,1.73,6.86,1.14,0.00,0.00,3777301,2344370.11,602.56,273347.49,4688740.22,1205.11,546694.98
SW_NC_Res_electric,New Construction - Residential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,21913996,1.63,1.59,2.42,2.34,1.78,0.00,0.00,12846232,-786200.32,0.00,421257.21,-768069.57,0.00,433032.00
SW_NC_Res_mixed,New Construction - Residential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_PLA,SW Plug Load and Appliances,San Diego Gas & Electric (SDGE),Residential,,6722409,0.63,0.72,1.12,1.47,0.65,0.00,0.00,10500000,66286.19,243.11,469792.54,2712763.14,484.15,582463.53
SW_UL,Upstream Lighting,Southern California Edison (SCE),Commercial,Commercial Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_CC,Workforce Education and Training - Career Connections,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1100000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_Work,Workforce Education and Training Career & Workforce Readiness,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2200000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WP,Water and Wastewater Pumping,Southern California Edison (SCE),Public,,4689676,1.07,1.51,1.86,3.72,1.36,0.00,0.00,3179846,5465583.26,618.17,98375.53,10141294.97,1534.51,204662.94
*
≠”åŸ 3f6af8ea0d76cb905b0c5ee92ea81e10
‚5
SReferences/Budget filings/programs_in_2025_statewide_filing_17dec2026_at_000647.csvﬁ4Program ID,Program Name,Lead PA,Primary Sector,Parent Program,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
SW_CSA_Appl,Codes and Standards Appliance Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,591980742,6.02,211.54,6.20,0.00,135.29,0.00,0.00,2798447,597158671.40,86085.33,15360972.74,3557227748.57,350450.70,29072130.96
SW_CSA_Bldg,Codes and Standards Building Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,1574594613,2.10,164.03,2.12,0.00,198.86,0.00,0.00,9599584,1165426653.72,240382.52,28682826.68,2513781764.49,555650.01,52085732.36
SW_CSA_Natl,Codes and Standards National Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,402539892,1.83,79.10,1.87,0.00,15.59,0.00,0.00,5088827,542387347.96,138116.23,2945503.93,3165244591.92,805432.33,21092431.87
SW_ETP_Elec,Emerging Technology Programs - Electric,Southern California Edison (SCE),Cross-Cutting,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,17896999,0.00,0.00,0.00,0.00,0.00,0.00
SW_ETP_Gas,Emerging Technology Programs - Gas,Southern California Gas (SCG),Cross-Cutting,Statewide Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3000000,0.00,0.00,0.00,0.00,0.00,0.00
SW_FS,Food Service,Southern California Gas (SCG),Commercial,Statewide Programs,30151468,1.13,1.72,1.77,3.84,1.32,0.00,0.00,18000000,8116345.03,1678.40,1573739.97,13425579.14,2786.73,2605484.02
SW_HVAC_QIQM,SW HVAC QI/QM Program,San Diego Gas & Electric (SDGE),Residential,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,8290061,0.00,0.00,0.00,0.00,0.00,0.00
SW_HVAC_Up_Com,SW HVAC Upstream Commercial,San Diego Gas & Electric (SDGE),Commercial,,17603085,1.27,1.55,1.88,2.54,0.41,0.00,0.00,11798425,13673735.01,6766.02,127257.23,22789558.35,11276.70,212095.38
SW_HVAC_Up_Res,SW HVAC Upstream Residential,San Diego Gas & Electric (SDGE),Residential,,3038075,1.00,1.27,2.93,7.60,1.27,0.00,0.00,2416815,690.18,0.95,121123.75,1254.87,1.73,220225.01
SW_IP_Colleges,Institutional Partnerships - Colleges,Southern California Edison (SCE),Public,,6270442,1.04,1.60,2.32,10.57,0.79,0.00,0.00,3965739,9450269.16,261.60,105258.74,10204897.39,419.36,220487.02
SW_IP_Gov,Institutional Partnerships - Government,Pacific Gas & Electric (PGE),Public,Institutional Partnerships,7513138,1.76,2.08,3.41,4.82,0.69,0.00,0.00,3646994,6196463.02,1767.29,225802.65,10341910.15,3148.18,454867.70
SW_MCWH,Midstream Commercial Water Heating,Southern California Gas (SCG),Commercial,Statewide Programs,99105146,5.05,6.49,7.24,10.62,6.49,0.00,0.00,15000000,-821897.52,-16.28,4088808.09,-899966.57,-26.92,6768437.37
SW_NC_NonRes_Ag_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,734241,0.88,1.33,1.53,3.72,0.99,0.00,0.00,556415,199041.23,21.14,26813.59,398082.46,42.28,53627.17
SW_NC_NonRes_Ag_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,2384314,0.80,1.51,1.30,5.59,0.72,0.00,0.00,1588161,1647724.74,524.90,29761.85,3295449.49,1049.81,59523.69
SW_NC_NonRes_Com_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,7784336,1.01,2.30,1.28,4.41,2.12,0.00,0.00,3423337,201593.64,38.66,382857.13,380048.95,69.63,763161.59
SW_NC_NonRes_Com_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,4448451,1.24,2.06,1.81,4.27,1.00,0.00,0.00,2043433,1478542.39,587.64,169623.37,3081143.12,1086.24,258649.39
SW_NC_NonRes_Ind_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,2947961,2.20,3.55,2.57,4.62,3.55,0.00,0.00,848371,318.64,0.62,147688.13,637.27,1.24,295376.26
SW_NC_NonRes_Ind_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,26099690,1.86,7.49,1.98,9.79,2.66,0.00,0.00,3557488,5905619.86,918.83,982632.07,11811239.72,1837.66,1965264.14
SW_NC_NonRes_Pub_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,24346058,1.26,3.45,1.39,4.64,3.42,0.00,0.00,7200551,113869.55,-81.40,1212228.82,133964.18,-95.76,1426151.56
SW_NC_NonRes_Pub_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,2282414,1.24,2.88,1.62,6.20,1.09,0.00,0.00,802452,1139393.52,584.76,52017.05,1340462.97,687.95,61196.53
SW_NC_NonRes_Res_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,12880452,1.20,2.45,1.48,4.06,2.46,0.00,0.00,5332380,918.88,5.06,645280.71,1837.76,10.11,1290561.43
SW_NC_NonRes_Res_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,12101998,1.39,3.42,1.79,7.42,1.43,0.00,0.00,3582503,3842029.31,987.49,395124.08,7684058.63,1974.98,790248.16
SW_NC_Res_electric,New Construction - Residential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,29322457,1.83,1.87,2.46,2.52,2.17,0.00,0.00,13949284,-1447587.44,0.00,550861.37,-1464266.55,0.00,569457.43
SW_NC_Res_mixed,New Construction - Residential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_PLA,SW Plug Load and Appliances,San Diego Gas & Electric (SDGE),Residential,,7191934,0.68,0.80,1.06,1.39,0.75,0.00,0.00,10000000,-642300.14,253.46,524010.87,1886907.18,502.96,620842.05
SW_UL,Upstream Lighting,Southern California Edison (SCE),Commercial,Commercial Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_CC,Workforce Education and Training - Career Connections,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1100000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_Work,Workforce Education and Training Career & Workforce Readiness,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2200000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WP,Water and Wastewater Pumping,Southern California Edison (SCE),Public,,4219416,1.13,1.42,2.30,4.02,1.24,0.00,0.00,3026440,4835725.48,409.59,74428.77,8596512.10,945.01,158968.93
*
≠”åŸ 3a603a7fd255b8420f58f2713eb54347
í5
SReferences/Budget filings/programs_in_2026_statewide_filing_17dec2026_at_000701.csvé4Program ID,Program Name,Lead PA,Primary Sector,Parent Program,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
SW_CSA_Appl,Codes and Standards Appliance Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,415101575,9.53,149.68,10.17,0.00,0.42,13.32,13.86,2773345,335687743.68,46442.77,9625467.05,2633405831.98,271010.62,17038265.33
SW_CSA_Bldg,Codes and Standards Building Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,1568255120,1.47,163.37,1.49,0.00,0.51,2.15,2.19,9599583,969555697.73,174438.33,29997212.97,2539041544.20,478158.45,62560735.69
SW_CSA_Natl,Codes and Standards National Codes Advocacy,Pacific Gas & Electric (PGE),Cross-Cutting,Codes and Standards Programs,510483080,1.74,99.82,1.77,0.00,0.39,2.44,2.55,5113930,564852846.87,156961.04,3386781.92,2991141734.28,779286.46,20739508.72
SW_ETP_Elec,Emerging Technology Programs - Electric,Southern California Edison (SCE),Cross-Cutting,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,16647210,0.00,0.00,0.00,0.00,0.00,0.00
SW_ETP_Gas,Emerging Technology Programs - Gas,Southern California Gas (SCG),Cross-Cutting,Statewide Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3000000,0.00,0.00,0.00,0.00,0.00,0.00
SW_FS,Food Service,Southern California Gas (SCG),Commercial,Statewide Programs,37251757,1.47,2.11,2.48,5.14,0.55,2.14,2.17,18000000,10515939.48,1354.78,1561126.68,17577492.47,2257.96,2596730.47
SW_HVAC_AE_NonRes,SW HVAC All Electric Non-Residential,Pacific Gas & Electric (PGE),Commercial,Commercial Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,992685,0.00,0.00,0.00,0.00,0.00,0.00
SW_HVAC_QIQM,SW HVAC QI/QM Program,San Diego Gas & Electric (SDGE),Residential,,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,6928242,0.00,0.00,0.00,0.00,0.00,0.00
SW_HVAC_Up_Com,SW HVAC Upstream Commercial,San Diego Gas & Electric (SDGE),Commercial,,3047502,0.70,0.94,1.10,1.82,0.36,1.05,1.06,3315525,1398683.70,523.59,59282.71,2992276.20,1088.21,227946.97
SW_HVAC_Up_Res,SW HVAC Upstream Residential,San Diego Gas & Electric (SDGE),Residential,,10491738,0.78,0.94,1.34,1.93,0.86,1.14,1.14,11572819,-2338835.12,0.00,454588.82,-4252427.50,0.00,826525.12
SW_IP_Colleges,Institutional Partnerships - Colleges,Southern California Edison (SCE),Public,,8427995,1.56,1.69,9.35,18.20,0.40,2.13,2.26,5000842,8356780.00,1040.11,600853.60,8415100.00,1044.79,619933.60
SW_IP_Gov,Institutional Partnerships - Government,Pacific Gas & Electric (PGE),Public,Institutional Partnerships,3004055,0.48,1.66,0.58,4.46,0.30,0.70,0.76,1755335,5049046.89,321.60,53905.97,6684815.36,532.66,46863.06
SW_MCWH,Midstream Commercial Water Heating,Southern California Gas (SCG),Commercial,Statewide Programs,79051338,3.65,4.37,5.43,7.18,1.12,5.33,5.32,15000000,-4091763.53,-11.17,3062524.74,-4133167.80,-17.48,5018234.81
SW_NC_NonRes_Ag_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,435290,0.00,0.00,0.00,0.00,0.00,0.00
SW_NC_NonRes_Ag_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Agricultural,Agricultural Energy Efficiency Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,377383,0.00,0.00,0.00,0.00,0.00,0.00
SW_NC_NonRes_Com_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,895307,0.38,0.33,1.07,0.74,0.18,0.51,0.53,2785857,1124459.42,149.14,1499.23,1880258.44,251.51,2498.71
SW_NC_NonRes_Com_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Commercial,Commercial Energy Efficiency Programs,503220,0.22,0.21,0.55,0.51,0.13,0.29,0.30,2415250,335549.82,102.48,3565.35,578662.35,175.41,6434.88
SW_NC_NonRes_Ind_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,2320,0.01,0.00,0.02,0.01,0.00,0.01,0.01,435290,0.00,0.00,0.00,0.00,0.00,0.00
SW_NC_NonRes_Ind_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Industrial,Industrial Energy Efficiency Programs,230463,0.74,0.63,2.40,1.49,0.44,1.15,1.16,377383,2728.00,0.56,9649.71,5030.00,1.09,16082.85
SW_NC_NonRes_Pub_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,267851,0.18,0.15,0.55,0.34,0.13,0.20,0.21,1828219,104554.89,15.37,232.27,177031.92,26.54,387.12
SW_NC_NonRes_Pub_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Public,Public Energy Efficiency Programs,92710,0.07,0.06,0.24,0.14,0.06,0.08,0.09,1585008,39007.42,14.09,310.29,77496.20,25.68,517.15
SW_NC_NonRes_Res_electric,New Construction - NonResidential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,2078027,0.41,0.66,0.63,1.48,0.37,0.48,0.49,3221147,626213.61,217.96,2943.98,1152227.54,380.27,9323.42
SW_NC_NonRes_Res_mixed,New Construction - NonResidential - Mixed Fuel,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,346439,0.04,0.13,0.05,0.30,0.09,0.06,0.06,2792633,248660.64,44.38,2344.07,496919.51,86.44,7229.03
SW_NC_Res_electric,New Construction - Residential - All Electric,Pacific Gas & Electric (PGE),Residential,Residential Energy Efficiency Programs,6988663,0.71,0.79,0.97,1.15,0.94,0.83,0.83,9426530,-2188819.74,0.00,240076.10,-2245383.62,0.00,246045.06
SW_PLA,SW Plug Load and Appliances,San Diego Gas & Electric (SDGE),Residential,,9969231,0.92,1.06,1.52,1.92,1.01,1.31,1.31,9255471,-3238831.13,13.16,505628.88,-2958743.33,23.82,535501.49
SW_PLA_AE,SW Plug Load and Appliance All Electric,Southern California Edison (SCE),Residential,Residential Third Party Programs,15678426,0.98,3.30,1.01,3.69,0.29,1.28,1.38,5000000,27000000.00,27000.00,0.00,45000000.00,45000.00,0.00
SW_WET_CC,Workforce Education and Training - Career Connections,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1100000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WET_Work,Workforce Education and Training Career & Workforce Readiness,Pacific Gas & Electric (PGE),Cross-Cutting,Workforce Education & Training Third Party Programs,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2200000,0.00,0.00,0.00,0.00,0.00,0.00
SW_WP,Water and Wastewater Pumping,Southern California Edison (SCE),Public,,6120012,1.01,1.66,1.68,4.69,0.40,1.45,1.51,3772969,5660461.26,997.58,157562.49,11124496.51,2039.94,320967.96
*
≠”åŸ 5a18f9c908e6a58c32cc97fcd1d7b684
⁄D
nReferences/Budget filings/all_pas_2024_filing_summary_c_n_s_included_cca_rens_included_17dec2026_at_000550.csvªCPrimary Sector,Total System Benefit,TRC,PAC,TRC (no admin),PAC (no admin),RIM,SCT Base,SCT High,Budget,Net kWh,Net kW,Net Therm,Gross kWh,Gross kW,Gross Therm
<<Portfolio (all Sectors)>>,3559503008,1.69,4.24,2.34,14.25,3.02,18.08,18.08,828376918,3312144323,693242,112004612,10678321391,1976859,189319696
PGE,1535798214,1.93,6.86,2.47,30.49,3.62,0.00,0.00,214643059,1533058004,297860,48277415,1569528498,303363,55604766
SDGE,302798010,1.68,3.83,2.39,12.18,2.08,0.00,0.00,76511657,319784953,64689,5921199,339400761,67755,7486008
SCE,1190110408,1.77,5.14,2.25,13.83,4.29,0.00,0.00,227648643,1395685477,316133,2604056,1457261170,328229,3317665
SCG,521221514,1.79,3.29,2.71,8.74,3.15,0.00,0.00,153968285,9472312,3493,53950554,14434032,4708,94164742
AVA,221843,0.24,0.24,1.73,1.73,0.14,0.00,0.00,941441,435650,30,145,726084,50,242
BAY,5260926,0.14,0.16,0.37,0.58,0.16,0.00,0.00,38242769,1508686,439,217327,1911695,773,330621
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2930000,0,0,0,0,0,0
CPSF,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,501471,0,0,0,0,0,0
IREN,172737,0.01,0.02,0.12,0.24,0.02,0.00,0.00,11467652,285000,24,475,300000,25,500
MCE,23601101,0.82,1.21,1.63,4.55,0.85,0.00,0.00,19648951,29603905,3105,374469,31846472,3420,473803
PCE,752625,0.31,0.28,1.40,1.04,0.16,0.00,0.00,2696821,1053589,241,0,1170654,268,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1702846,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,15852720,0,0,0,0,0,0
SJCE,2423696,1.27,1.45,2.42,3.19,0.55,0.00,0.00,1701727,2896787,441,61374,5039759,728,101868
SCP,760205,0.73,0.51,1.29,0.73,0.24,0.00,0.00,1490806,1012950,461,0,1066263,485,0
SCR,14306473,0.28,0.37,0.69,1.92,0.33,0.00,0.00,41852609,12075880,5556,487224,16886523,8301,659643
TCR,7073894,0.28,0.44,0.51,1.45,0.34,0.00,0.00,16575462,5271129,769,110374,8456199,1188,111393
<<Residential>>,223853156,0.89,1.00,1.94,2.58,0.77,0.00,0.00,227884713,501406441,154236,28806901,524154308,159701,31985557
PGE,65639588,1.27,1.34,6.64,9.32,0.63,0.00,0.00,44945328,300923871,59597,10893603,306392644,59869,11271716
SDGE,21566627,1.03,1.11,2.19,2.59,0.67,0.00,0.00,18967450,49696190,14461,1645201,50658514,15149,2015902
SCE,98041021,0.91,1.06,1.80,2.50,1.04,0.00,0.00,55867482,141397052,76607,1115905,154531362,80214,1443913
SCG,66919983,1.13,1.24,1.98,2.34,1.23,0.00,0.00,54426054,4246458,2439,14450856,5117769,2768,16277228
BAY,3569145,0.20,0.23,0.33,0.44,0.25,0.00,0.00,18600094,-723814,179,221651,-438305,499,335173
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1141875,0,0,0,0,0,0
MCE,3466332,0.43,0.65,0.67,1.40,0.65,0.00,0.00,5720993,332692,62,173919,314988,87,196806
PCE,752625,0.31,0.28,1.40,1.04,0.16,0.00,0.00,2696821,1053589,241,0,1170654,268,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,565066,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4007700,0,0,0,0,0,0
SJCE,67808,0.26,0.26,1.04,1.04,0.22,0.00,0.00,266141,42765,2,2758,80824,4,5078
SCR,6949447,0.45,0.58,0.86,1.53,0.58,0.00,0.00,12226490,4246983,524,218094,6101560,698,339843
TCR,1879217,0.21,0.23,0.48,0.59,0.22,0.00,0.00,8453218,190654,124,84913,224299,146,99897
<<Public>>,77542434,0.73,1.02,1.42,3.15,0.69,0.00,0.00,77191456,47513176,7387,3485295,73063885,11826,5127949
PGE,19959553,0.80,1.14,1.27,2.42,0.93,0.00,0.00,17278689,10438004,1836,1239070,18690488,3010,1580297
SDGE,20199688,1.20,1.68,2.08,4.11,0.52,0.00,0.00,12209603,16259901,1653,377557,24715323,2612,563667
SCE,19130703,1.06,1.71,1.76,4.67,1.15,0.00,0.00,11353789,15724510,2133,419085,23023622,3894,493276
SCG,13486461,1.27,1.55,2.21,3.19,1.40,0.00,0.00,9253376,841415,295,1207785,1775622,654,2214556
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1660369,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,266960,0,0,0,0,0,0
IREN,172737,0.03,0.03,0.12,0.24,0.03,0.00,0.00,5906179,285000,24,475,300000,25,500
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,25377,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2669400,0,0,0,0,0,0
SCR,4593293,0.22,0.33,0.52,2.31,0.33,0.00,0.00,16567713,3964346,1446,241323,4558831,1631,275653
<<Portfolio Support>>,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,49829944,0,0,0,0,0,0
PGE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,15402521,0,0,0,0,0,0
SDGE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4766624,0,0,0,0,0,0
SCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,16948097,0,0,0,0,0,0
SCG,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4643527,0,0,0,0,0,0
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1929709,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,293000,0,0,0,0,0,0
IREN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,664950,0,0,0,0,0,0
MCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,445600,0,0,0,0,0,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,202542,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1524300,0,0,0,0,0,0
SCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,804268,0,0,0,0,0,0
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,534016,0,0,0,0,0,0
<<Industrial>>,221294688,2.72,3.66,4.50,7.86,1.51,0.00,0.00,61897135,100102319,9784,13930229,113259603,11472,20873730
PGE,154118675,3.87,6.00,6.18,14.29,1.64,0.00,0.00,26197557,58559538,5875,9882535,62531313,6396,13909578
SDGE,8134170,1.59,1.94,4.99,11.68,0.57,0.00,0.00,4225409,9292782,961,204332,10866488,1147,335954
SCE,24774308,1.20,1.43,1.64,2.10,1.01,0.00,0.00,18031028,31311379,2922,52077,38694260,3884,104154
SCG,32991371,2.21,2.66,4.62,7.16,2.59,0.00,0.00,12671020,-859,0,3711108,-1432,0,6407419
MCE,1276164,1.50,1.68,3.94,5.55,1.53,0.00,0.00,772121,939479,27,80176,1168974,44,116625
<<Cross-Cutting>>,2709299166,2.05,14.21,2.38,314.63,11.44,0.00,0.00,206385236,2475528768,489804,52154532,9707391047,1747658,109834842
PGE,1210963711,2.07,23.54,2.27,0.00,14.08,0.00,0.00,58109112,1130073901,223859,21801764,1130965545,224062,21807209
SDGE,220540480,2.10,15.05,2.44,0.00,13.43,0.00,0.00,13815946,228338901,45146,2193289,228338901,45146,2193289
SCE,960794001,2.16,19.06,2.44,0.00,16.53,0.00,0.00,66065596,1116104800,220672,0,1116104800,220672,0
SCG,317000973,2.01,7.23,2.58,36.81,6.90,0.00,0.00,37438816,1011166,127,28159478,1688521,211,58765899
BAY,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,8007644,0,0,0,0,0,0
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1168221,0,0,0,0,0,0
IREN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,4896523,0,0,0,0,0,0
MCE,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2738257,0,0,0,0,0,0
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,685510,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3657120,0,0,0,0,0,0
SCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,6339174,0,0,0,0,0,0
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,5134106,0,0,0,0,0,0
<<Commercial>>,296075582,1.25,1.62,2.09,3.39,1.14,0.01,0.01,181745747,168963522,26211,11946684,230391326,36591,18757803
PGE,72862234,1.39,1.68,2.56,3.77,1.02,0.00,0.00,42713722,26780832,5683,3500911,39345659,8106,5475947
SDGE,31612932,1.21,1.46,2.18,3.13,0.90,0.00,0.00,21557339,15535204,2359,1465561,23903443,3522,2328206
SCE,82126821,1.18,1.50,1.52,2.10,1.18,0.00,0.00,54769236,84043294,12716,1008226,114668252,18097,1258795
SCG,80718122,2.06,2.64,3.97,6.90,2.41,0.00,0.00,31025163,2947539,581,5805712,4988386,972,9467107
AVA,221843,0.24,0.24,1.73,1.73,0.14,0.00,0.00,941441,435650,30,145,726084,50,242
BAY,1691781,0.16,0.21,0.56,2.94,0.21,0.00,0.00,8044952,2232500,260,-4324,2350000,274,-4552
CCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,59944,0,0,0,0,0,0
CPSF,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,501471,0,0,0,0,0,0
MCE,18302433,1.16,1.93,2.14,8.34,1.07,0.00,0.00,9536057,27638991,3005,87155,29574606,3271,125008
RRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,224351,0,0,0,0,0,0
SDRN,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,3994200,0,0,0,0,0,0
SJCE,2355888,1.43,1.67,2.51,3.39,0.57,0.00,0.00,1435587,2854022,440,58615,4958935,724,96790
SCP,760205,0.73,0.51,1.29,0.73,0.24,0.00,0.00,1490806,1012950,461,0,1066263,485,0
SCR,228646,0.06,0.07,0.53,2.98,0.07,0.00,0.00,3418697,402066,31,-778,577798,49,-1236
TCR,5194677,0.50,2.30,0.53,2.92,0.76,0.00,0.00,2032783,5080475,646,25462,8231900,1043,11496
<<Agricultural>>,31437983,0.97,1.36,1.85,4.06,0.67,0.00,0.00,23442687,18630097,5821,1680973,30061221,9611,2739816
PGE,12254452,0.82,1.24,1.49,3.97,0.61,0.00,0.00,9996130,6281858,1011,959532,11602850,1920,1560018
SDGE,744113,0.68,0.77,2.50,4.74,0.47,0.00,0.00,969286,661975,109,35260,918093,179,48989
SCE,5243553,0.87,1.16,1.64,3.03,0.43,0.00,0.00,4613415,7104442,1083,8764,10238873,1468,17527
SCG,10104605,1.92,2.29,3.91,5.87,2.24,0.00,0.00,4510329,426594,52,615615,865166,104,1032534
MCE,556172,1.28,1.29,7.52,7.65,0.53,0.00,0.00,435923,692742,11,33219,787904,18,35364
SCR,2535087,0.61,1.03,0.97,2.64,0.36,0.00,0.00,2496267,3462485,3555,28584,5648335,5922,45382
TCR,0,0.00,0.00,0.00,0.00,0.00,0.00,0.00,421338,0,0,0,0,0,0
*
¨”åŸ d9f1a028415bbf49728f594383c0f93a
±n
#cedars_app/sql/09_data_explorer.sql›m-- ==========================================================================
-- 09 -- CEDARS prototype: Data Explorer reference tables and AI chats
-- ==========================================================================
-- Field dictionary and value lists, profiled from the live tables (too slow
-- to compute on every page view: claims have 1.6M rows and the raw CEDARS
-- shape 367 columns). Rebuilt by CEDARS_PROTO_DX_PROFILE() after a load.
--   CEDARS_PROTO_DX_FIELD   one row per field of each profiled table: type,
--                           description, example, filled and distinct counts,
--                           and whether it has a value list
--   CEDARS_PROTO_DX_VALUE   the values of each coded field, with row counts
--
-- AI chats (the assistant in the top bar and on AI Chats), one owner per chat:
--   CEDARS_PROTO_AI_CHAT     one row per thread
--   CEDARS_PROTO_AI_MESSAGE  questions and answers, with the tools each answer
--                            called
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

-- ---------------------------------------------------------------- field dictionary
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD (
  TABLE_KEY VARCHAR, TABLE_LABEL VARCHAR, SOURCE_OBJECT VARCHAR, FIELD VARCHAR, ORDINAL NUMBER,
  DATA_TYPE VARCHAR, FIELD_TYPE VARCHAR, DESCRIPTION VARCHAR, DESCRIPTION_SOURCE VARCHAR,
  EXAMPLE VARCHAR, N_ROWS NUMBER, N_FILLED NUMBER, N_DISTINCT NUMBER, HAS_VALUE_LIST BOOLEAN,
  PROFILED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: Data Explorer field dictionary, profiled from the live tables by CEDARS_PROTO_DX_PROFILE';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE (
  TABLE_KEY VARCHAR, TABLE_LABEL VARCHAR, FIELD VARCHAR, VALUE VARCHAR, N_ROWS NUMBER, PROFILED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: Data Explorer value lists (coded fields: 2 to 40 values), with row counts';

-- Descriptions for the standardized fields; the raw CEDARS fields take theirs
-- from DATA_CLEAN_CLAIMS_DATA_DICTIONARY, and anything else its own name.
CREATE OR REPLACE TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD_NOTE (FIELD VARCHAR, DESCRIPTION VARCHAR)
  COMMENT = 'CEDARS prototype: descriptions of the standardized Data Explorer fields'
AS SELECT * FROM VALUES
  ('BATCH_ID', 'Claim batch the row was loaded in'),
  ('CLAIM_ID', 'Unique claim identifier'),
  ('PROGRAM_YEAR', 'Program year'),
  ('QUARTER', 'Year and quarter the claim was filed in (e.g. 2026Q1)'),
  ('PA', 'Program administrator code'),
  ('PROGRAM_ID', 'Program identifier'),
  ('PROGRAM_NAME', 'Program name'),
  ('SECTOR', 'Customer sector'),
  ('SEGMENT', 'Portfolio segment: Resource Acquisition, Market Support, Equity, Codes and Standards'),
  ('IS_CS', 'Codes and Standards claim'),
  ('IS_ESA', 'Energy Savings Assistance claim'),
  ('EXCLUDE_FROM_CE', 'Excluded from cost-effectiveness'),
  ('RESOURCE', 'Resource or non-resource program'),
  ('DELIVERY_TYPE', 'Delivery channel (upstream, midstream, downstream, direct install)'),
  ('MEASURE_DESCRIPTION', 'Measure description'),
  ('MEASURE_GROUP', 'Measure type, classified from the measure description'),
  ('SITE_ID', 'Site identifier, for counting sites served'),
  ('NUM_UNITS', 'Quantity installed, in normalized units'),
  ('TSB', 'Total System Benefit'),
  ('EXPENDITURE', 'Total expenditure claimed'),
  ('INCENTIVES', 'Incentives paid'),
  ('ADMIN_COST', 'Administrative cost allocated to the claim'),
  ('CE_BENEFITS', 'Cost-effectiveness benefits (TRC numerator)'),
  ('TRC_COST', 'Total Resource Cost test cost'),
  ('PAC_COST', 'Program Administrator Cost test cost'),
  ('FY_NET_KWH', 'First-year net electric savings, kWh'),
  ('FY_NET_KW', 'First-year net peak demand savings, kW'),
  ('FY_NET_THERM', 'First-year net gas savings, therms'),
  ('LC_NET_KWH', 'Lifecycle net electric savings, kWh'),
  ('LC_NET_THERM', 'Lifecycle net gas savings, therms'),
  ('BILL_SAVINGS', 'Participant bill savings'),
  ('BUILT_AT', 'When the row was built'),
  ('BUDGET', 'Program budget for the year'),
  ('BUDGET_ADMIN', 'Budget: administration'),
  ('BUDGET_MARKETING', 'Budget: marketing and outreach'),
  ('BUDGET_DI', 'Budget: direct implementation'),
  ('BUDGET_INCENTIVE', 'Budget: incentives'),
  ('SOURCE_FILE', 'File the value was read from'),
  ('SHEET', 'Sheet the value was read from'),
  ('SOURCE_ROW', 'Row in the sheet'),
  ('SOURCE_SHA', 'Checksum of the source file'),
  ('PERIOD', 'Filing period'),
  ('VINTAGE', 'Filing vintage (which filing the value came from)'),
  ('LEVEL', 'Level of the value: PA, segment, sector or program'),
  ('PROGRAM_TYPE', 'Program type'),
  ('TARGET_EXEMPT', 'Exempt from savings targets'),
  ('METRIC', 'What the value measures (budget, TSB goal, savings)'),
  ('VALUE', 'The filed value'),
  ('COLUMN_LABEL', 'Column heading in the filing'),
  ('LOADED_AT', 'When the row was loaded'),
  ('MAIN_SECTOR', 'Sector with the most claims in the program'),
  ('CLAIMS', 'Number of claims'),
  ('LAST_QUARTER', 'Latest quarter claimed'),
  ('QUARTERS', 'Quarters claimed'),
  ('ADMIN_COSTS_OVERHEAD_AND_GA', 'Administrative costs: overhead and G&A'),
  ('ADMIN_COSTS_OTHER', 'Administrative costs: other'),
  ('MARKETING_OUTREACH', 'Marketing and outreach costs'),
  ('DI_ACTIVITY', 'Direct implementation: activity'),
  ('DI_INSTALLATION', 'Direct implementation: installation'),
  ('DI_HARDWARE_AND_MATERIALS', 'Direct implementation: hardware and materials'),
  ('DI_REBATE_AND_INSPECTION', 'Direct implementation: rebate and inspection'),
  ('EMV', 'Evaluation, measurement and verification costs'),
  ('USER_INPUT_INCENTIVE', 'User-input incentive'),
  ('COSTS_RECOVERED_FROM_OTHER_SOURCES', 'Costs recovered from other sources'),
  ('FILED_TSB', 'TSB as filed'),
  ('FILED_TRC_COST', 'TRC cost as filed'),
  ('FILED_PAC_COST', 'PAC cost as filed'),
  ('STUDY_ID', 'Evaluation project identifier'),
  ('NAME', 'Project name'),
  ('ADMIN', 'Lead administrator (inferred from PDA postings)'),
  ('STATUS_NOW', 'Status today (inferred from PDA postings when not set in the app)'),
  ('STATUS_INFERRED', 'Status was inferred, not entered'),
  ('DELIVERABLE_ID', 'Deliverable identifier'),
  ('KIND', 'Deliverable kind (workplan, draft report, final report, ...)'),
  ('COMMENT_CLOSE', 'When the public comment window closes (inferred unless entered)'),
  ('IS_OPEN', 'Open for public comment today')
  AS v(FIELD, DESCRIPTION);

-- Profile the tables Data Explorer offers a dictionary for. Keys match the
-- app's catalog (lib/dx-catalog.ts). One scan per table for the counts, one
-- per coded field for the value lists.
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_PROFILE()
RETURNS OBJECT
LANGUAGE SQL
AS
$$
DECLARE
  v_at TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP();
  v_fields NUMBER DEFAULT 0;
  v_values NUMBER DEFAULT 0;
  v_key VARCHAR;
  v_label VARCHAR;
  v_obj VARCHAR;
  v_aggs VARCHAR;
  v_vals VARCHAR;
  c_tables CURSOR FOR SELECT * FROM VALUES
    ('claims', 'Claims', 'CEDARS_PROTO_CLAIM'),
    ('raw_claims', 'Raw claims', 'CEDARS_PROTO_RAW_CLAIM'),
    ('programs', 'Programs', 'CEDARS_PROTO_PROGRAM_PY'),
    ('program_filings', 'Program filings', 'CEDARS_PROTO_BUDGET_FILING'),
    ('program_costs', 'Program costs', 'CEDARS_PROTO_CET_PROGRAM_COST_V'),
    ('eval_projects', 'Evaluation projects', 'CEDARS_PROTO_EVAL_STUDY_V'),
    ('eval_deliverables', 'Deliverables', 'CEDARS_PROTO_EVAL_DELIVERABLE_V')
    AS t(K, L, O);
BEGIN
  CREATE OR REPLACE TEMPORARY TABLE DX_STAT (TABLE_KEY VARCHAR, K VARCHAR, V VARIANT);
  CREATE OR REPLACE TEMPORARY TABLE DX_VAL (TABLE_KEY VARCHAR, FIELD VARCHAR, VALUE VARCHAR, N NUMBER);

  FOR t IN c_tables DO
    v_key := t.K;
    v_label := t.L;
    v_obj := t.O;
    -- COUNT, approximate distinct count and an example per scalar column, in one scan.
    SELECT 'COUNT(*) AS "R:", ' || LISTAGG(
             'COUNT("' || COLUMN_NAME || '") AS "N:' || COLUMN_NAME || '", '
             || 'APPROX_COUNT_DISTINCT("' || COLUMN_NAME || '") AS "D:' || COLUMN_NAME || '", '
             || 'LEFT(TO_VARCHAR(ANY_VALUE("' || COLUMN_NAME || '")), 80) AS "X:' || COLUMN_NAME || '"', ', ')
             WITHIN GROUP (ORDER BY ORDINAL_POSITION)
      INTO :v_aggs
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME = :v_obj
       AND DATA_TYPE NOT IN ('VARIANT', 'OBJECT', 'ARRAY', 'BINARY', 'GEOGRAPHY', 'GEOMETRY', 'VECTOR');
    EXECUTE IMMEDIATE
      'INSERT INTO DX_STAT SELECT ''' || :v_key || ''', f.KEY, f.VALUE FROM (SELECT OBJECT_CONSTRUCT_KEEP_NULL(*) AS O FROM (SELECT '
      || :v_aggs || ' FROM CPUC_ED_DB.ENERGY_EFFICIENCY.' || :v_obj || ')), LATERAL FLATTEN(INPUT => O) f';

    -- Coded fields: text or yes/no, 2 to 40 values, not an identifier or free text.
    SELECT LISTAGG(
             'SELECT ''' || :v_key || ''', ''' || c.COLUMN_NAME || ''', TO_VARCHAR("' || c.COLUMN_NAME || '"), COUNT(*) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.'
             || :v_obj || ' WHERE "' || c.COLUMN_NAME || '" IS NOT NULL GROUP BY 3', ' UNION ALL ')
      INTO :v_vals
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS c
      JOIN DX_STAT s ON s.TABLE_KEY = :v_key AND s.K = 'D:' || c.COLUMN_NAME
     WHERE c.TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND c.TABLE_NAME = :v_obj
       AND c.DATA_TYPE IN ('TEXT', 'BOOLEAN')
       AND s.V::NUMBER BETWEEN 2 AND 40
       AND NOT REGEXP_LIKE(c.COLUMN_NAME, '.*(_ID|ID|_IDS|NAME|DESCRIPTION|TITLE|BODY|SUMMARY|DETAILS|FILE|PATH|LINK|SHA|TEXT|DOTS|_AT)$');
    IF (:v_vals IS NOT NULL) THEN
      EXECUTE IMMEDIATE 'INSERT INTO DX_VAL ' || :v_vals;
    END IF;

    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD WHERE TABLE_KEY = :v_key;
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD
    SELECT :v_key, :v_label, :v_obj, c.COLUMN_NAME, c.ORDINAL_POSITION, c.DATA_TYPE,
           CASE WHEN c.DATA_TYPE IN ('NUMBER', 'FLOAT') THEN 'Number'
                WHEN c.DATA_TYPE LIKE 'TIMESTAMP%' OR c.DATA_TYPE IN ('DATE', 'TIME') THEN 'Date'
                WHEN c.DATA_TYPE = 'BOOLEAN' THEN 'Yes/no'
                WHEN c.DATA_TYPE IN ('VARIANT', 'OBJECT', 'ARRAY') THEN 'Structured'
                ELSE 'Text' END,
           COALESCE(nt.DESCRIPTION, dd."description", INITCAP(REPLACE(c.COLUMN_NAME, '_', ' '))),
           IFF(nt.DESCRIPTION IS NOT NULL, 'CEDARS prototype', IFF(dd."description" IS NOT NULL, 'Claims data dictionary', 'Field name')),
           x.V::VARCHAR, r.V::NUMBER, nn.V::NUMBER, d.V::NUMBER,
           EXISTS (SELECT 1 FROM DX_VAL v WHERE v.TABLE_KEY = :v_key AND v.FIELD = c.COLUMN_NAME),
           :v_at
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS c
      LEFT JOIN DX_STAT r ON r.TABLE_KEY = :v_key AND r.K = 'R:'
      LEFT JOIN DX_STAT nn ON nn.TABLE_KEY = :v_key AND nn.K = 'N:' || c.COLUMN_NAME
      LEFT JOIN DX_STAT d ON d.TABLE_KEY = :v_key AND d.K = 'D:' || c.COLUMN_NAME
      LEFT JOIN DX_STAT x ON x.TABLE_KEY = :v_key AND x.K = 'X:' || c.COLUMN_NAME
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD_NOTE nt ON nt.FIELD = c.COLUMN_NAME
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_CLAIMS_DATA_DICTIONARY dd ON dd."column" = LOWER(c.COLUMN_NAME)
     WHERE c.TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND c.TABLE_NAME = :v_obj;
    v_fields := v_fields + SQLROWCOUNT;

    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE WHERE TABLE_KEY = :v_key;
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE
    SELECT TABLE_KEY, :v_label, FIELD, VALUE, N, :v_at FROM DX_VAL WHERE TABLE_KEY = :v_key;
    v_values := v_values + SQLROWCOUNT;
  END FOR;

  RETURN OBJECT_CONSTRUCT('fields', :v_fields, 'values', :v_values, 'profiled_at', :v_at);
END;
$$;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_PROFILE();

-- ---------------------------------------------------------------- AI chats
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_CHAT (
  CHAT_ID VARCHAR, USER_NAME VARCHAR, TITLE VARCHAR, PAGE VARCHAR,
  CREATED_AT TIMESTAMP_TZ, UPDATED_AT TIMESTAMP_TZ, DELETED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: AI chat threads, one owner each (USER_NAME = CURRENT_USER() of the asker)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE (
  CHAT_ID VARCHAR, SEQ NUMBER, ROLE VARCHAR, BODY VARCHAR, LINK VARIANT, TOOLS VARIANT,
  ANSWERED_BY VARCHAR, MODEL VARCHAR, MS NUMBER, CREATED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: AI chat messages. ROLE user or assistant; TOOLS lists the tools an answer called, with arguments; ANSWERED_BY model or rules';

-- Attachments on a question (name, type, size, stage path, how it was read)
-- and the answer's trace (each step's reasoning note, tool call, result
-- excerpt), for "How I got this" and the PDF export.
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE ADD COLUMN IF NOT EXISTS ATTACHMENTS VARIANT;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE ADD COLUMN IF NOT EXISTS TRACE VARIANT;

-- Files attached in AI chats. Server-side encryption so AI_PARSE_DOCUMENT
-- and AI_COMPLETE can read them.
CREATE STAGE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_FILES
  DIRECTORY = (ENABLE = TRUE) ENCRYPTION = (TYPE = 'SNOWFLAKE_SSE')
  COMMENT = 'CEDARS prototype: files attached to AI chat questions, under <chat or run id>/<file id>/';

-- Messages a user sends while an answer is being worked on. The agent reads
-- new rows for its run between steps and steers by them.
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_STEER (
  RUN_ID VARCHAR, USER_NAME VARCHAR, SEQ NUMBER, BODY VARCHAR, CREATED_AT TIMESTAMP_TZ, READ_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: steering messages sent during an AI answer (RUN_ID from the client), read by the agent between steps';
*
¥ÜêŸ e2e23525102cca3822ec3553a496e815
ÛA
$cedars_app/sql/02_claims_landing.sqlûA-- ==========================================================================
-- 02 -- CEDARS prototype: raw claims landing, held batches, batch log
-- ==========================================================================
-- CEDARS_PROTO_RAW_CLAIM keeps the raw upload's shape exactly (the 365 columns
-- of DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS, as the EE Ops CEDARS ETL reads them)
-- plus BATCH_ID / LOADED_AT. CEDARS_PROTO_HOLD_CLAIM has the same shape and
-- holds batches that have "not arrived yet"; CEDARS_PROTO_LOAD_BATCH (03) moves
-- one into raw and rebuilds, CEDARS_PROTO_ROLLBACK_BATCH moves it back.
--
-- Seed (re-runnable: replaces the seeded batches):
--   2024    all_pas_confirmed_claims_records_2024.zip   loaded
--   2025    all_pas_confirmed_claims_records_2025.zip   loaded
--   2026Q1  all_pas_confirmed_claims_records_2026.zip   loaded  (claim quarter 2026Q1)
--   2026Q2  all_pas_confirmed_claims_records_2026.zip   held    (claim quarter 2026Q2)
-- EE Ops tables are read only.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
  LIKE CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM ADD COLUMN IF NOT EXISTS BATCH_ID VARCHAR;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM ADD COLUMN IF NOT EXISTS LOADED_AT TIMESTAMP_LTZ;
COMMENT ON TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM IS
  'CEDARS prototype: raw claims as uploaded (CEDARS all-PA claims records shape) + BATCH_ID, LOADED_AT';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM
  LIKE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM;
COMMENT ON TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM IS
  'CEDARS prototype: claim batches waiting to be loaded (same shape as CEDARS_PROTO_RAW_CLAIM)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH (
  BATCH_ID        VARCHAR,
  LABEL           VARCHAR,
  SOURCE_FILE     VARCHAR,
  SOURCE_PERIOD   VARCHAR,
  CLAIM_QUARTERS  VARCHAR,
  N_ROWS          NUMBER,
  N_PAS           NUMBER,
  TSB             FLOAT,
  TOTAL_EXPENDITURE FLOAT,
  STATUS          VARCHAR,        -- LOADED | HELD
  SEQ             NUMBER,         -- filing order
  LOADED_AT       TIMESTAMP_LTZ,
  HELD_AT         TIMESTAMP_LTZ,
  UPDATED_AT      TIMESTAMP_LTZ,
  NOTE            VARCHAR
) COMMENT = 'CEDARS prototype: one row per claims batch (filing period), loaded or held';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (
  AT        TIMESTAMP_LTZ,
  BATCH_ID  VARCHAR,
  ACTION    VARCHAR,              -- SEED | LOAD | ROLLBACK | BUILD
  N_ROWS    NUMBER,
  ACTOR     VARCHAR,
  DETAIL    VARIANT
) COMMENT = 'CEDARS prototype: every batch load, rollback and build';

-- ---------------------------------------------------------------- seed
DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE BATCH_ID IN ('2024', '2025', '2026Q1', '2026Q2');
DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID IN ('2024', '2025', '2026Q1', '2026Q2');

INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
SELECT c.*, CASE WHEN c.SOURCE_YEAR = 2026 THEN c.CLAIM_YEAR_QUARTER ELSE TO_VARCHAR(c.SOURCE_YEAR) END, CURRENT_TIMESTAMP()
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS c
 WHERE c.SOURCE_YEAR IN (2024, 2025) OR (c.SOURCE_YEAR = 2026 AND c.CLAIM_YEAR_QUARTER = '2026Q1');

INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM
SELECT c.*, c.CLAIM_YEAR_QUARTER, NULL
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS c
 WHERE c.SOURCE_YEAR = 2026 AND c.CLAIM_YEAR_QUARTER = '2026Q2';

DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH WHERE BATCH_ID IN ('2024', '2025', '2026Q1', '2026Q2');
INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
  (BATCH_ID, LABEL, SOURCE_FILE, SOURCE_PERIOD, CLAIM_QUARTERS, N_ROWS, N_PAS, TSB, TOTAL_EXPENDITURE,
   STATUS, SEQ, LOADED_AT, HELD_AT, UPDATED_AT, NOTE)
SELECT BATCH_ID,
       IFF(LENGTH(BATCH_ID) = 4, 'PY' || BATCH_ID || ' claims (full year)', 'PY' || LEFT(BATCH_ID, 4) || ' ' || RIGHT(BATCH_ID, 2) || ' claims'),
       ANY_VALUE(SOURCE_FILE), ANY_VALUE(SOURCE_PERIOD),
       LISTAGG(DISTINCT CLAIM_YEAR_QUARTER, ',') WITHIN GROUP (ORDER BY CLAIM_YEAR_QUARTER),
       COUNT(*), COUNT(DISTINCT PA),
       SUM(IFF(EXCLUDE_FROM_CE_FLAG = 'True', 0, TOTAL_SYSTEM_BENEFIT)),
       SUM(COALESCE(WEIGHTED_PROGRAM_COST, 0) + COALESCE(END_USER_REBATE, 0) + COALESCE(INCENTIVE_TO_OTHERS, 0)
           + COALESCE(DIRECT_INSTALL_LABOR, 0) + COALESCE(DIRECT_INSTALL_MATERIALS, 0)),
       STATUS, DECODE(BATCH_ID, '2024', 1, '2025', 2, '2026Q1', 3, '2026Q2', 4),
       IFF(STATUS = 'LOADED', CURRENT_TIMESTAMP(), NULL), IFF(STATUS = 'HELD', CURRENT_TIMESTAMP(), NULL),
       CURRENT_TIMESTAMP(),
       IFF(STATUS = 'HELD', 'Real CEDARS rows held back to try loading the next batch', NULL)
  FROM (
    SELECT r.*, 'LOADED' AS STATUS
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM r WHERE r.BATCH_ID IN ('2024', '2025', '2026Q1')
    UNION ALL
    SELECT h.*, 'HELD'
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM h WHERE h.BATCH_ID = '2026Q2'
  )
 GROUP BY BATCH_ID, STATUS;

INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
SELECT CURRENT_TIMESTAMP(), BATCH_ID, 'SEED', N_ROWS, CURRENT_USER(), OBJECT_CONSTRUCT('status', STATUS, 'source_file', SOURCE_FILE)
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH WHERE BATCH_ID IN ('2024', '2025', '2026Q1', '2026Q2');

-- ------------------------------------------------------ historical seed
-- PY2016-PY2023 claims, one loaded batch per year (re-runnable). Budgets are
-- not loaded for these years; the app shows "none loaded". SEQ runs 2016 = -7
-- .. 2023 = 0 so they sort before the 2024-2027 cycle batches.
DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
 WHERE BATCH_ID IN ('2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023');

INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
SELECT c.*, TO_VARCHAR(c.SOURCE_YEAR), CURRENT_TIMESTAMP()
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS c
 WHERE c.SOURCE_YEAR BETWEEN 2016 AND 2023;

DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
 WHERE BATCH_ID IN ('2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023');
INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
  (BATCH_ID, LABEL, SOURCE_FILE, SOURCE_PERIOD, CLAIM_QUARTERS, N_ROWS, N_PAS, TSB, TOTAL_EXPENDITURE,
   STATUS, SEQ, LOADED_AT, HELD_AT, UPDATED_AT, NOTE)
SELECT BATCH_ID, 'PY' || BATCH_ID || ' claims (full year)',
       ANY_VALUE(SOURCE_FILE), ANY_VALUE(SOURCE_PERIOD),
       LISTAGG(DISTINCT CLAIM_YEAR_QUARTER, ',') WITHIN GROUP (ORDER BY CLAIM_YEAR_QUARTER),
       COUNT(*), COUNT(DISTINCT PA),
       SUM(IFF(EXCLUDE_FROM_CE_FLAG = 'True', 0, TOTAL_SYSTEM_BENEFIT)),
       SUM(COALESCE(WEIGHTED_PROGRAM_COST, 0) + COALESCE(END_USER_REBATE, 0) + COALESCE(INCENTIVE_TO_OTHERS, 0)
           + COALESCE(DIRECT_INSTALL_LABOR, 0) + COALESCE(DIRECT_INSTALL_MATERIALS, 0)),
       'LOADED', TO_NUMBER(BATCH_ID) - 2023, CURRENT_TIMESTAMP(), NULL, CURRENT_TIMESTAMP(),
       'Historical claims; budgets none loaded'
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
 WHERE BATCH_ID IN ('2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023')
 GROUP BY BATCH_ID;

INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
SELECT CURRENT_TIMESTAMP(), BATCH_ID, 'SEED', N_ROWS, CURRENT_USER(), OBJECT_CONSTRUCT('status', STATUS, 'source_file', SOURCE_FILE)
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
 WHERE BATCH_ID IN ('2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023');

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD();

SELECT BATCH_ID, STATUS, N_ROWS, N_PAS, CLAIM_QUARTERS, ROUND(TSB / 1e6, 1) AS TSB_M
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH ORDER BY SEQ;
*
◊ÇêŸ 5d7a5e3b2b7ca78a23f10d0a7e2c8f14
ëø
 cedars_app/sql/08_evaluation.sqløæ-- ==========================================================================
-- 08 -- CEDARS prototype: Evaluation
-- ==========================================================================
-- Evaluation studies from the CPUC Public Document Area (PDA), the files they
-- posted, the stakeholder comments on them, and the ex post results that
-- adjust filed claims.
--
-- Raw, as filed (etl/compile_pda.py loads References/PDA_Index.xlsx):
--   CEDARS_PROTO_EVAL_PDA_STUDY    Studies sheet: one row per inferred study
--   CEDARS_PROTO_EVAL_PDA_INDEX    Index sheet: one row per posting or comment
--   CEDARS_PROTO_EVAL_PDA_COMMENT  Comments sheet: full text and responses
--   CEDARS_PROTO_EVAL_PDA_FILE     Files sheet: every file, its path in the zip
--                                  and, when included, its path on the stage
--
-- Files: @CEDARS_PROTO_EVAL_FILES
--   pda/<study>/<PDA id>/<file>   extracted from @PDA_STAGE by
--                                 etl/extract_pda_files.py
--   app/<study>/<deliverable>/<file>  posted in the app
--
-- App tables (seeded from PDA once, then edited in the app; a re-seed keeps
-- every row the app made, SOURCE = 'APP'):
--   CEDARS_PROTO_EVAL_STUDY        one row per study or project
--   CEDARS_PROTO_EVAL_DELIVERABLE  one row per posting or planned deliverable
--   CEDARS_PROTO_EVAL_COMMENT      stakeholder comments, with responses
--   CEDARS_PROTO_EVAL_FILE         files on @CEDARS_PROTO_EVAL_FILES
--   CEDARS_PROTO_EVAL_EVENT        every change made in the app
--
-- Ex post results (none loaded yet; staff upload them in the app):
--   CEDARS_PROTO_EVAL_RESULT_SET   one row per published version (append-only)
--   CEDARS_PROTO_EVAL_RESULT       the factors in each version
--   CEDARS_PROTO_EVAL_RESULT_CURRENT  the factors in the latest version
--
-- Derived values (administrator, status, deliverable kind, comment window)
-- are inferred from PDA titles and dates, not from PDA metadata; the app
-- labels them as inferred.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

-- ---------------------------------------------------------------- files
CREATE STAGE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILES
  ENCRYPTION = (TYPE = 'SNOWFLAKE_SSE') DIRECTORY = (ENABLE = TRUE)
  COMMENT = 'CEDARS prototype: evaluation study files. pda/<study>/<PDA id>/<file> from the PDA download; app/<study>/<deliverable>/<file> posted in the app';

-- ---------------------------------------------------------------- raw PDA index
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_STUDY (
  STUDY_ID VARCHAR, STUDY VARCHAR, N_POSTINGS NUMBER, N_COMMENTS NUMBER,
  FIRST_POSTED DATE, LAST_POSTED DATE, WORK_PRODUCTS VARCHAR, POSTING_PARTIES VARCHAR,
  CONTRACTORS VARCHAR, SECTOR_TAGS VARCHAR, TECHNOLOGY_TAGS VARCHAR, RESEARCH_TYPE VARCHAR,
  CONTRACT VARCHAR, GROUPING_BASIS VARCHAR, FOLDER_IN_ZIP VARCHAR, LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: PDA index, Studies sheet (one row per inferred study), as filed';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_INDEX (
  STUDY_ID VARCHAR, STUDY VARCHAR, WORK_PRODUCT VARCHAR, ROW_TYPE VARCHAR, PDA_ID NUMBER,
  TITLE VARCHAR, POSTING_PARTY VARCHAR, POSTING_DATE DATE, SECTOR_TAGS VARCHAR,
  TECHNOLOGY_TAGS VARCHAR, RESEARCH_TYPE VARCHAR, CONTRACTOR VARCHAR, PORTFOLIO_CYCLE VARCHAR,
  CONTRACT VARCHAR, CALMAC_ID VARCHAR, INFERRED_FIELDS VARCHAR, GROUPING_BASIS VARCHAR,
  FILES_IN_ZIP NUMBER, FILES_UNAVAILABLE VARCHAR, FOLDER_IN_ZIP VARCHAR, PDA_TAGS VARCHAR,
  SUMMARY VARCHAR, PDA_LINK VARCHAR, SOURCE_ROW NUMBER, LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: PDA index, Index sheet (one row per posting or stakeholder comment), as filed';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_COMMENT (
  STUDY_ID VARCHAR, STUDY VARCHAR, PDA_ID NUMBER, POSTING_TITLE VARCHAR, COMMENT_ID NUMBER,
  COMMENT_DATE DATE, COMMENTER VARCHAR, COMMENTER_INFERRED BOOLEAN, SUBJECT VARCHAR,
  COMMENT_TYPE VARCHAR, SECTION VARCHAR, COMMENT_TEXT VARCHAR, ATTACHMENT VARCHAR,
  ATTACHMENT_STATUS VARCHAR, RESPONSE VARCHAR, RESPONSE_BY VARCHAR, RESPONSE_DATE DATE,
  LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: PDA index, Comments sheet (full text of every stakeholder comment and response), as filed';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_FILE (
  STUDY_ID VARCHAR, PDA_ID NUMBER, POSTING VARCHAR, ROLE VARCHAR, COMMENT_ID NUMBER,
  ORIGINAL_FILE_NAME VARCHAR, PATH_IN_ZIP VARCHAR, SIZE_BYTES NUMBER, STATUS VARCHAR,
  ZIP_PART VARCHAR, STAGE_PATH VARCHAR, LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: PDA index, Files sheet (every file, its zip path and its @CEDARS_PROTO_EVAL_FILES path when included)';

-- Inferred by etl/compile_pda.py from the index (not PDA metadata):
-- administrator from the posting party, deliverable kind from the work product,
-- and the comment window from the summary's deadline (else posted + 14 days
-- when the posting is a draft or invites comments).
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_POSTING_RULE (
  PDA_ID NUMBER, STUDY_ID VARCHAR, ADMIN VARCHAR, KIND VARCHAR, IS_DRAFT BOOLEAN,
  COMMENTS_INVITED BOOLEAN, COMMENT_CLOSE DATE, CLOSE_SOURCE VARCHAR, CLOSE_TEXT VARCHAR,
  LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: values inferred per PDA posting (administrator, kind, comment window). Not PDA metadata';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_STUDY_RULE (
  STUDY_ID VARCHAR, ADMIN VARCHAR, ADMINS VARCHAR, PROGRAM_YEARS VARCHAR, DETAILS_PDA_ID NUMBER,
  HAS_FINAL BOOLEAN, LOADED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: values inferred per PDA study (main administrator, program years from titles). Not PDA metadata';

-- ---------------------------------------------------------------- app tables
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY (
  STUDY_ID VARCHAR NOT NULL PRIMARY KEY, NAME VARCHAR, ADMIN VARCHAR, ADMINS ARRAY,
  LEAD VARCHAR, FIRM VARCHAR, CONTRACT VARCHAR, SEGMENTS ARRAY, SECTORS ARRAY,
  TECH_TAGS ARRAY, RESEARCH_TYPES ARRAY, PROGRAM_YEARS ARRAY, MEASURE_IDS ARRAY,
  BUDGET NUMBER(14, 2), START_DATE DATE, END_DATE DATE,
  STATUS VARCHAR,          -- set in the app; NULL = inferred (CEDARS_PROTO_EVAL_STUDY_V)
  DETAILS VARCHAR, PORTFOLIO_CYCLES VARCHAR, CALMAC_IDS VARCHAR, GROUPING_BASIS VARCHAR,
  SOURCE VARCHAR,          -- PDA | APP
  CREATED_AT TIMESTAMP_TZ, CREATED_BY VARCHAR, UPDATED_AT TIMESTAMP_TZ, UPDATED_BY VARCHAR
) COMMENT = 'CEDARS prototype: evaluation studies (PDA S#### seeded, EE-YYYY-NNN made in the app)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE (
  DELIVERABLE_ID VARCHAR NOT NULL PRIMARY KEY, STUDY_ID VARCHAR, PDA_ID NUMBER, KIND VARCHAR,
  TITLE VARCHAR, WORK_PRODUCT VARCHAR,
  STATUS VARCHAR,          -- Pending | Draft | Draft Comment Closed | Final
  POSTED_AT DATE, DRAFT_AT DATE, FINAL_AT DATE, DUE_DATE DATE,
  COMMENT_CLOSE DATE, CLOSE_SOURCE VARCHAR, CLOSE_TEXT VARCHAR,
  POSTING_PARTY VARCHAR, SUMMARY VARCHAR, PDA_LINK VARCHAR, CALMAC_ID VARCHAR,
  SOURCE VARCHAR, CREATED_AT TIMESTAMP_TZ, CREATED_BY VARCHAR, UPDATED_AT TIMESTAMP_TZ, UPDATED_BY VARCHAR
) COMMENT = 'CEDARS prototype: evaluation deliverables (one per PDA posting, or planned / posted in the app)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_COMMENT (
  COMMENT_ID VARCHAR NOT NULL PRIMARY KEY, STUDY_ID VARCHAR, DELIVERABLE_ID VARCHAR,
  PDA_COMMENT_ID NUMBER, AUTHOR VARCHAR, AUTHOR_INFERRED BOOLEAN, ORG VARCHAR, ROLE VARCHAR,
  ON_BEHALF VARCHAR, SECTION VARCHAR, SUBJECT VARCHAR, COMMENT_TYPE VARCHAR, BODY VARCHAR,
  ATTACHMENT_NAME VARCHAR, ATTACHMENT_PATH VARCHAR,
  RESPONSE VARCHAR, RESPONSE_BY VARCHAR, RESPONSE_DATE DATE,
  SUBMITTED_AT TIMESTAMP_TZ, EDITED_AT TIMESTAMP_TZ, DELETED_AT TIMESTAMP_TZ,
  CREATED_BY VARCHAR, SOURCE VARCHAR
) COMMENT = 'CEDARS prototype: stakeholder comments on evaluation deliverables (PDA, and posted in the app). DELETED_AT set = removed';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILE (
  FILE_ID VARCHAR NOT NULL PRIMARY KEY, STUDY_ID VARCHAR, DELIVERABLE_ID VARCHAR, COMMENT_ID VARCHAR,
  ROLE VARCHAR, FILE_NAME VARCHAR, STAGE_PATH VARCHAR, SIZE_BYTES NUMBER,
  AVAILABLE BOOLEAN, NOTE VARCHAR, SOURCE VARCHAR,
  UPLOADED_AT TIMESTAMP_TZ, UPLOADED_BY VARCHAR, REMOVED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: evaluation files; STAGE_PATH is on @CEDARS_PROTO_EVAL_FILES (NULL when PDA could not serve it)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_EVENT (
  EVENT_ID VARCHAR, AT TIMESTAMP_TZ, BY_USER VARCHAR, ENTITY VARCHAR, ENTITY_ID VARCHAR,
  STUDY_ID VARCHAR, ACTION VARCHAR, DETAIL VARIANT
) COMMENT = 'CEDARS prototype: every evaluation change made in the app (studies, deliverables, comments, files, results)';

-- ---------------------------------------------------------------- ex post results
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT_SET (
  SET_ID VARCHAR NOT NULL PRIMARY KEY, SEQ NUMBER, PUBLISHED_AT TIMESTAMP_TZ, PUBLISHED_BY VARCHAR,
  NOTE VARCHAR, SOURCE_FILE VARCHAR, N_ROWS NUMBER, N_NEW NUMBER
) COMMENT = 'CEDARS prototype: published versions of the ex post results (append-only; the highest SEQ is in effect)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT (
  SET_ID VARCHAR, RESULT_ID VARCHAR, STUDY_ID VARCHAR, PROGRAM_YEAR NUMBER,
  PA VARCHAR, SECTOR VARCHAR, MEASURE_ID VARCHAR,   -- 'All' = any
  GRR_KWH FLOAT, GRR_THERM FLOAT, NTG_KWH FLOAT, NTG_THERM FLOAT,
  PUBLISHED DATE, NOTE VARCHAR
) COMMENT = 'CEDARS prototype: ex post factors (gross realization rate, net-to-gross) in each result set. GRR kWh also applies to kW; GRR therms falls back to GRR kWh';

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT_CURRENT
  COMMENT = 'CEDARS prototype: the ex post factors in effect (latest result set)'
AS
SELECT r.* FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT r
 WHERE r.SET_ID = (SELECT SET_ID FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT_SET
                    ORDER BY SEQ DESC LIMIT 1);

-- ---------------------------------------------------------------- views the app reads
-- Deliverable state: Open for comment while the window runs, else the stored status.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE_V
  COMMENT = 'CEDARS prototype: deliverables with their state today (Open for comment / Comments closed / Final / Pending) and counts'
AS
SELECT d.*,
       (d.COMMENT_CLOSE IS NOT NULL AND d.STATUS <> 'Draft Comment Closed'
        AND COALESCE(d.POSTED_AT, d.DRAFT_AT) <= CURRENT_DATE() AND CURRENT_DATE() <= d.COMMENT_CLOSE) AS IS_OPEN,
       CASE WHEN IS_OPEN THEN 'Open for comment'
            WHEN d.STATUS = 'Final' THEN 'Final'
            WHEN d.STATUS IN ('Draft', 'Draft Comment Closed') THEN 'Comments closed'
            ELSE 'Pending' END AS STATE,
       (SELECT COUNT(*) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_COMMENT c
         WHERE c.DELIVERABLE_ID = d.DELIVERABLE_ID AND c.DELETED_AT IS NULL) AS N_COMMENTS,
       (SELECT COUNT(*) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILE f
         WHERE f.DELIVERABLE_ID = d.DELIVERABLE_ID AND f.COMMENT_ID IS NULL AND f.REMOVED_AT IS NULL) AS N_FILES
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE d;

-- Study status: as set in the app, else inferred: Completed once a final report is
-- posted, Active if anything was posted in the last 24 months, Planning if nothing
-- is posted yet, else Inactive.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY_V
  COMMENT = 'CEDARS prototype: studies with status (set or inferred), dates, deliverable states and comment counts'
AS
WITH d AS (
  SELECT STUDY_ID,
         COUNT(*) AS N_DELIVERABLES,
         COUNT_IF(KIND = 'Final report' AND STATUS = 'Final') AS N_FINAL_REPORTS,
         COUNT_IF(IS_OPEN) AS N_OPEN,
         SUM(N_COMMENTS) AS N_COMMENTS,
         MIN(POSTED_AT) AS FIRST_POSTED, MAX(POSTED_AT) AS LAST_POSTED,
         MIN(IFF(IS_OPEN, COMMENT_CLOSE, NULL)) AS NEXT_CLOSE,
         ARRAY_AGG(OBJECT_CONSTRUCT('k', KIND, 's', STATE, 'd', COALESCE(POSTED_AT, DUE_DATE)))
           WITHIN GROUP (ORDER BY COALESCE(POSTED_AT, DUE_DATE, '2999-12-31'), DELIVERABLE_ID) AS DOTS
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE_V GROUP BY STUDY_ID
)
SELECT s.*,
       COALESCE(s.STATUS,
         CASE WHEN COALESCE(d.N_FINAL_REPORTS, 0) > 0 THEN 'Completed'
              WHEN d.LAST_POSTED IS NULL THEN 'Planning'
              WHEN d.LAST_POSTED >= DATEADD(MONTH, -24, CURRENT_DATE()) THEN 'Active'
              ELSE 'Inactive' END) AS STATUS_NOW,
       s.STATUS IS NULL AS STATUS_INFERRED,
       COALESCE(d.N_DELIVERABLES, 0) AS N_DELIVERABLES, COALESCE(d.N_OPEN, 0) AS N_OPEN,
       COALESCE(d.N_COMMENTS, 0) AS N_COMMENTS, d.FIRST_POSTED, d.LAST_POSTED, d.NEXT_CLOSE, d.DOTS
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY s
  LEFT JOIN d ON d.STUDY_ID = s.STUDY_ID;

-- ---------------------------------------------------------------- seed from PDA
-- Adds the PDA studies, postings, comments and files that are not there yet.
-- Rows already present (and anything made in the app) are left as they are, so
-- edits survive. FORCE = TRUE first removes the PDA rows and reloads them.
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_SEED(FORCE BOOLEAN)
RETURNS VARIANT
LANGUAGE SQL
AS
$$
DECLARE
  v_at TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP();
  v_s NUMBER; v_d NUMBER; v_c NUMBER; v_f NUMBER;
BEGIN
  IF (:FORCE) THEN
    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILE WHERE SOURCE = 'PDA';
    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_COMMENT WHERE SOURCE = 'PDA';
    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE WHERE SOURCE = 'PDA';
    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY WHERE SOURCE = 'PDA';
  END IF;

  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY
    (STUDY_ID, NAME, ADMIN, ADMINS, LEAD, FIRM, CONTRACT, SEGMENTS, SECTORS, TECH_TAGS, RESEARCH_TYPES,
     PROGRAM_YEARS, MEASURE_IDS, BUDGET, START_DATE, END_DATE, STATUS, DETAILS, PORTFOLIO_CYCLES,
     CALMAC_IDS, GROUPING_BASIS, SOURCE, CREATED_AT, CREATED_BY, UPDATED_AT, UPDATED_BY)
  WITH p AS (
    SELECT i.STUDY_ID,
           LISTAGG(DISTINCT i.PORTFOLIO_CYCLE, '; ') AS CYCLES,
           LISTAGG(DISTINCT i.CALMAC_ID, '; ') AS CALMAC
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_INDEX i
     WHERE i.ROW_TYPE = 'Posting' GROUP BY i.STUDY_ID
  ), split AS (
    SELECT s.STUDY_ID, k.KEY AS F, ARRAY_AGG(DISTINCT TRIM(t.VALUE::VARCHAR)) AS A
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_STUDY s,
           LATERAL FLATTEN(INPUT => OBJECT_CONSTRUCT('SEC', s.SECTOR_TAGS, 'TEC', s.TECHNOLOGY_TAGS, 'RT', s.RESEARCH_TYPE)) k,
           LATERAL SPLIT_TO_TABLE(k.VALUE::VARCHAR, ';') t
     WHERE TRIM(t.VALUE::VARCHAR) <> ''
     GROUP BY 1, 2
  ), tags AS (
    SELECT STUDY_ID, OBJECT_AGG(F, A) AS T FROM split GROUP BY STUDY_ID
  )
  SELECT s.STUDY_ID, s.STUDY, r.ADMIN, PARSE_JSON(r.ADMINS), NULL, s.CONTRACTORS, s.CONTRACT,
         ARRAY_CONSTRUCT(),
         COALESCE(tg.T:SEC::ARRAY, ARRAY_CONSTRUCT()),
         COALESCE(tg.T:TEC::ARRAY, ARRAY_CONSTRUCT()),
         COALESCE(tg.T:RT::ARRAY, ARRAY_CONSTRUCT()),
         PARSE_JSON(r.PROGRAM_YEARS), ARRAY_CONSTRUCT(), NULL, s.FIRST_POSTED, NULL, NULL,
         dx.SUMMARY, p.CYCLES, p.CALMAC, s.GROUPING_BASIS, 'PDA', :v_at, 'PDA index', :v_at, 'PDA index'
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_STUDY s
    JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_STUDY_RULE r ON r.STUDY_ID = s.STUDY_ID
    LEFT JOIN p ON p.STUDY_ID = s.STUDY_ID
    LEFT JOIN tags tg ON tg.STUDY_ID = s.STUDY_ID
    LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_INDEX dx
      ON dx.ROW_TYPE = 'Posting' AND dx.PDA_ID = r.DETAILS_PDA_ID
   WHERE NOT EXISTS (SELECT 1 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_STUDY e WHERE e.STUDY_ID = s.STUDY_ID);
  v_s := SQLROWCOUNT;

  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE
    (DELIVERABLE_ID, STUDY_ID, PDA_ID, KIND, TITLE, WORK_PRODUCT, STATUS, POSTED_AT, DRAFT_AT, FINAL_AT,
     DUE_DATE, COMMENT_CLOSE, CLOSE_SOURCE, CLOSE_TEXT, POSTING_PARTY, SUMMARY, PDA_LINK, CALMAC_ID,
     SOURCE, CREATED_AT, CREATED_BY, UPDATED_AT, UPDATED_BY)
  SELECT 'P' || i.PDA_ID, i.STUDY_ID, i.PDA_ID, r.KIND, i.TITLE, i.WORK_PRODUCT,
         IFF(r.IS_DRAFT, 'Draft', 'Final'), i.POSTING_DATE,
         IFF(r.IS_DRAFT, i.POSTING_DATE, NULL), IFF(r.IS_DRAFT, NULL, i.POSTING_DATE), NULL,
         r.COMMENT_CLOSE, r.CLOSE_SOURCE, r.CLOSE_TEXT, i.POSTING_PARTY, i.SUMMARY, i.PDA_LINK, i.CALMAC_ID,
         'PDA', :v_at, 'PDA index', :v_at, 'PDA index'
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_INDEX i
    JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_POSTING_RULE r ON r.PDA_ID = i.PDA_ID
   WHERE i.ROW_TYPE = 'Posting'
     AND NOT EXISTS (SELECT 1 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_DELIVERABLE e
                      WHERE e.DELIVERABLE_ID = 'P' || i.PDA_ID);
  v_d := SQLROWCOUNT;

  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_COMMENT
    (COMMENT_ID, STUDY_ID, DELIVERABLE_ID, PDA_COMMENT_ID, AUTHOR, AUTHOR_INFERRED, ORG, ROLE, ON_BEHALF,
     SECTION, SUBJECT, COMMENT_TYPE, BODY, ATTACHMENT_NAME, ATTACHMENT_PATH, RESPONSE, RESPONSE_BY,
     RESPONSE_DATE, SUBMITTED_AT, EDITED_AT, DELETED_AT, CREATED_BY, SOURCE)
  SELECT 'K' || c.COMMENT_ID, c.STUDY_ID, 'P' || c.PDA_ID, c.COMMENT_ID, COALESCE(c.COMMENTER, 'Unknown'),
         c.COMMENTER_INFERRED, NULL, 'Stakeholder', NULL, c.SECTION, c.SUBJECT, c.COMMENT_TYPE,
         c.COMMENT_TEXT, c.ATTACHMENT, fa.STAGE_PATH,
         c.RESPONSE, c.RESPONSE_BY, c.RESPONSE_DATE, c.COMMENT_DATE::TIMESTAMP_TZ, NULL, NULL, 'PDA index', 'PDA'
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_COMMENT c
    LEFT JOIN (SELECT COMMENT_ID, MIN(STAGE_PATH) AS STAGE_PATH
                 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_FILE
                WHERE COMMENT_ID IS NOT NULL AND STAGE_PATH IS NOT NULL GROUP BY COMMENT_ID) fa
      ON fa.COMMENT_ID = c.COMMENT_ID
   WHERE NOT EXISTS (SELECT 1 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_COMMENT e
                      WHERE e.COMMENT_ID = 'K' || c.COMMENT_ID);
  v_c := SQLROWCOUNT;

  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILE
    (FILE_ID, STUDY_ID, DELIVERABLE_ID, COMMENT_ID, ROLE, FILE_NAME, STAGE_PATH, SIZE_BYTES, AVAILABLE,
     NOTE, SOURCE, UPLOADED_AT, UPLOADED_BY, REMOVED_AT)
  SELECT 'F' || ROW_NUMBER() OVER (ORDER BY f.STUDY_ID, f.PDA_ID, f.COMMENT_ID NULLS FIRST, f.ORIGINAL_FILE_NAME, f.PATH_IN_ZIP),
         f.STUDY_ID, 'P' || f.PDA_ID, IFF(f.COMMENT_ID IS NULL, NULL, 'K' || f.COMMENT_ID),
         REGEXP_REPLACE(f.ROLE, ' \\(comment [0-9]+\\)', ''), f.ORIGINAL_FILE_NAME, f.STAGE_PATH, f.SIZE_BYTES,
         f.STAGE_PATH IS NOT NULL, IFF(f.STAGE_PATH IS NULL, f.STATUS, NULL), 'PDA', :v_at, 'PDA index', NULL
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_PDA_FILE f
   WHERE REGEXP_LIKE(f.STUDY_ID, 'S[0-9]{4}')
     AND NOT EXISTS (SELECT 1 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_FILE e WHERE e.SOURCE = 'PDA');
  v_f := SQLROWCOUNT;

  RETURN OBJECT_CONSTRUCT('studies', :v_s, 'deliverables', :v_d, 'comments', :v_c, 'files', :v_f);
END;
$$;

-- ---------------------------------------------------------------- claims to apply results to
-- Loaded claims grouped by year x quarter x PA x program x sector x segment x
-- measure, with the electric / gas split of TSB and benefits and the claimed
-- net-to-gross, so ex post factors can be applied per fuel. Rebuilt by
-- CEDARS_PROTO_EVAL_BUILD_BASE (the app calls it when the claims are newer).
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_BUILD_BASE()
RETURNS NUMBER
LANGUAGE SQL
AS
$$
BEGIN
  CREATE OR REPLACE TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_CLAIM_BASE
    COMMENT = 'CEDARS prototype: loaded claims by year x quarter x PA x program x sector x segment x measure, with the electric / gas split, for applying ex post results'
  AS
  SELECT c.PROGRAM_YEAR, c.QUARTER, c.PA, c.PROGRAM_ID, ANY_VALUE(c.PROGRAM_NAME) AS PROGRAM_NAME,
         c.SECTOR, c.SEGMENT, COALESCE(r.MEASURE_ID, '(none)') AS MEASURE_ID,
         ANY_VALUE(c.MEASURE_DESCRIPTION) AS MEASURE_DESCRIPTION, ANY_VALUE(c.MEASURE_GROUP) AS MEASURE_GROUP,
         COUNT(*) AS N_CLAIMS, SUM(c.EXPENDITURE) AS EXPENDITURE, SUM(c.TSB) AS TSB,
         SUM(c.TSB * COALESCE(r.ELECTRIC_BENEFITS::FLOAT / NULLIF(r.ELECTRIC_BENEFITS::FLOAT + r.GAS_BENEFITS::FLOAT, 0), 1)) AS TSB_ELEC,
         SUM(c.CE_BENEFITS) AS CE_BENEFITS,
         SUM(c.CE_BENEFITS * COALESCE(r.ELECTRIC_BENEFITS::FLOAT / NULLIF(r.ELECTRIC_BENEFITS::FLOAT + r.GAS_BENEFITS::FLOAT, 0), 1)) AS CE_BENEFITS_ELEC,
         SUM(c.TRC_COST) AS TRC_COST, SUM(c.PAC_COST) AS PAC_COST,
         SUM(c.FY_NET_KWH) AS FY_NET_KWH, SUM(c.FY_NET_KW) AS FY_NET_KW, SUM(c.FY_NET_THERM) AS FY_NET_THERM,
         SUM(r.FIRST_YEAR_GROSS_KWH::FLOAT) AS FY_GROSS_KWH, SUM(r.FIRST_YEAR_GROSS_THERM::FLOAT) AS FY_GROSS_THERM,
         MAX(c.BUILT_AT) AS BUILT_AT
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM c
    JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM r ON r.CLAIM_ID = c.CLAIM_ID AND r.BATCH_ID = c.BATCH_ID
   GROUP BY c.PROGRAM_YEAR, c.QUARTER, c.PA, c.PROGRAM_ID, c.SECTOR, c.SEGMENT, COALESCE(r.MEASURE_ID, '(none)');
  RETURN (SELECT COUNT(*) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_CLAIM_BASE);
END;
$$;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_BUILD_BASE();

-- Each claim group with the most specific result in effect for its year
-- (measure 4 > sector 2 > PA 1), and its evaluated values: GRR scales gross
-- savings, a published NTG replaces the claimed one (net / gross). Costs stay as
-- filed; there is no CET rerun here, so evaluated values are approximate.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_CLAIM_V
  COMMENT = 'CEDARS prototype: claim groups with the ex post result in effect and evaluated TSB, benefits and net savings (approximate: no CET rerun)'
AS
WITH m AS (
  SELECT b.*, r.RESULT_ID, r.STUDY_ID, r.GRR_KWH, r.GRR_THERM, r.NTG_KWH, r.NTG_THERM
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_CLAIM_BASE b
    LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_RESULT_CURRENT r
      ON r.PROGRAM_YEAR = b.PROGRAM_YEAR
     AND (r.PA = 'All' OR r.PA = b.PA)
     AND (r.SECTOR = 'All' OR r.SECTOR = b.SECTOR)
     AND (r.MEASURE_ID = 'All' OR r.MEASURE_ID = b.MEASURE_ID)
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY b.PROGRAM_YEAR, b.QUARTER, b.PA, b.PROGRAM_ID, b.SECTOR, b.SEGMENT, b.MEASURE_ID
    ORDER BY IFF(r.MEASURE_ID <> 'All', 4, 0) + IFF(r.SECTOR <> 'All', 2, 0) + IFF(r.PA <> 'All', 1, 0) DESC NULLS LAST,
             r.PUBLISHED DESC NULLS LAST, r.RESULT_ID) = 1
), f AS (
  SELECT m.*,
         IFF(RESULT_ID IS NULL, 1, COALESCE(GRR_KWH, 1)
           * IFF(NTG_KWH IS NULL, 1, COALESCE(NTG_KWH / NULLIF(FY_NET_KWH / NULLIF(FY_GROSS_KWH, 0), 0), 1))) AS F_ELEC,
         IFF(RESULT_ID IS NULL, 1, COALESCE(GRR_THERM, GRR_KWH, 1)
           * IFF(NTG_THERM IS NULL, 1, COALESCE(NTG_THERM / NULLIF(FY_NET_THERM / NULLIF(FY_GROSS_THERM, 0), 0), 1))) AS F_GAS
    FROM m
)
SELECT f.*, RESULT_ID IS NOT NULL AS EVALUATED,
       TSB_ELEC * F_ELEC + (TSB - TSB_ELEC) * F_GAS AS EV_TSB,
       CE_BENEFITS_ELEC * F_ELEC + (CE_BENEFITS - CE_BENEFITS_ELEC) * F_GAS AS EV_CE_BENEFITS,
       FY_NET_KWH * F_ELEC AS EV_FY_NET_KWH, FY_NET_KW * F_ELEC AS EV_FY_NET_KW,
       FY_NET_THERM * F_GAS AS EV_FY_NET_THERM
  FROM f;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_EVAL_SEED(FALSE);
*
ˆÅéŸ 9053e95c4ea9215735798c5474b455ad
¬ø
cedars_app/sql/06_cet.sql˜æ-- ==========================================================================
-- 06 -- CEDARS prototype: CET sandbox (ReCET) and Under the hood
-- ==========================================================================
-- The CET sandbox prices claims with ReCET, the CET rebuild that EE Ops runs
-- inside Snowflake (EE Ops deploy/sql/05_cet: EEOPS_BCA_RUN_JOB, reference
-- library EEOPS_RECET_*). This file adds only what CEDARS needs on top; the
-- EE Ops objects are read, and the app inserts job rows into EEOPS_BCA_JOB /
-- _JOB_INPUT (PURPOSE 'cedars_sandbox', NAME 'CEDARS: ...') and CALLs the
-- procedure, exactly as the EE Ops page does (eeops/recet/jobs.py).
--
-- CEDARS_PROTO_CET_CLAIM_INPUT_V   each loaded claim as one ReCET Measure row and
--                                  its own ProgramCost row (EE Ops 05-15
--                                  EEOPS_BCA_CLAIM_INPUT_V, over CEDARS_PROTO_RAW_CLAIM)
-- CEDARS_PROTO_CET_ZTRM            zTRM: a PLACEHOLDER for the eTRM measure lookup,
--                                  built from the filed claims (median per-unit
--                                  values, modal shapes). Not eTRM data.
-- CEDARS_PROTO_CET_PROGRAM_COST_V  ProgramCost (CET fields) per program x year,
--                                  summed from the claims' WEIGHTED_* costs
-- CEDARS_PROTO_CET_COST_SHARE_V    typical program-cost shares of incentives by
--                                  PA x segment (estimates for hypothetical programs)
-- CEDARS_PROTO_CET_COMBO           avoided-cost combos (OpenBCA
--                                  avoided_cost_load_shape_combos): first-year $ per
--                                  annual kWh of each ACC component, for a load
--                                  shape x territory x zone; built on demand
-- CEDARS_PROTO_CET_RUN             one row per sandbox run (the ReCET job + how its
--                                  inputs were made)
-- CEDARS_PROTO_CET_EXAMPLE         traced example claims for Under the hood
-- CEDARS_PROTO_CET_RUN_PARAMETERS  ReCET's run parameters (CET E3Settings: discount rates by PA)
--
-- CEDARS_PROTO_CET_BUILD_ZTRM() rebuilds the zTRM; CEDARS_PROTO_CET_BUILD_COMBOS
-- (acc, keys) adds missing combos (keys NULL = every combo the loaded claims use).
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

-- ---------------------------------------------------------------- claims as ReCET inputs
-- Same field pairs as EE Ops 05-15 (eeops/recet/catalog.MEASURE_MAP). Every loaded claim
-- (2024-2026) files IOU_AC_TERRITORY (checked 12/2026: 0 blank), so EE Ops' territory fill
-- for pre-2023 claims is not needed; an IOU's own claim falls back to its PA.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_CLAIM_INPUT_V
  COMMENT = 'CEDARS prototype: each loaded claim as one ReCET Measure row and its own ProgramCost row (EE Ops 05-15 mapping)'
AS
SELECT
  c.BATCH_ID, c.CLAIM_ID, c.YEAR, c.PA, c.PROGRAM_ID, c.PROGRAM_NAME, c.CLAIM_YEAR_QUARTER, c.MEASURE_SECTOR, c.CLIMATE_ZONE,
  c.USE_CATEGORY, c.DELIVERY_TYPE, c.MEASURE_DESCRIPTION, c.MEASURE_ID, c.MEASURE_ELECTRIC_END_USE_SHAPE, c.TARGET_SECTOR,
  COALESCE(c.IOU_AC_TERRITORY, IFF(c.PA IN ('PGE', 'SCE', 'SCG', 'SDGE'), c.PA, NULL)) AS IOU_AC_TERRITORY,
  OBJECT_CONSTRUCT_KEEP_NULL(
    'CEInputID', c.CLAIM_ID, 'PrgID', c.PROGRAM_ID, 'ClaimYearQuarter', c.CLAIM_YEAR_QUARTER, 'Sector', c.MEASURE_SECTOR,
    'DeliveryType', c.DELIVERY_TYPE, 'BldgType', c.BUILDING_TYPE, 'AC_Climate_Zone', c.CLIMATE_ZONE,
    'AC_Gas_Impact_Profile', c.GAS_SAVINGS_PROFILE, 'AC_Gas_Target_Sector', c.GAS_SECTOR,
    'AC_Elec_Impact_Profile', c.MEASURE_ELECTRIC_END_USE_SHAPE, 'AC_Elec_Target_Sector', c.TARGET_SECTOR,
    'MeasAppType', c.MEASURE_APPLICATION_TYPE, 'MeasCode', c.MEASURE_CODE, 'MeasDescription', c.MEASURE_DESCRIPTION,
    'MeasImpactType', c.MEASURE_IMPACT_TYPE, 'FuelID', c.FUEL_ID, 'MeasureID', c.MEASURE_ID, 'TechGroup', c.TECHNOLOGY_GROUP,
    'TechType', c.TECHNOLOGY_TYPE, 'UseCategory', c.USE_CATEGORY, 'UseSubCategory', c.USE_SUBCATEGORY, 'WaterUse', c.WATER_USE,
    'PreDesc', c.PRE_EXISTING_TECHNOLOGY_DESCRIPTION, 'StdDesc', c.STANDARD_TECHNOLOGY_DESCRIPTION, 'SourceDesc', c.SOURCE_DESCRIPTION,
    'Version', c.VERSION, 'NormUnit', c.NORMALIZING_UNIT, 'NumUnits', c.NUMBER_OF_UNITS,
    'UnitkW1stBaseline', c.UNIT_KW_FIRST_BASELINE, 'UnitkWh1stBaseline', c.UNIT_KWH_FIRST_BASELINE,
    'UnitTherm1stBaseline', c.UNIT_THERM_FIRST_BASELINE, 'UnitkW2ndBaseline', c.UNIT_KW_SECOND_BASELINE,
    'UnitkWh2ndBaseline', c.UNIT_KWH_SECOND_BASELINE, 'UnitTherm2ndBaseline', c.UNIT_THERM_SECOND_BASELINE,
    'UnitkWhIOUWater1stBaseline', COALESCE(c.UNIT_KWH_IOU_WATER_1ST_BASELINE, 0), 'UnitkWhIOUWater2ndBaseline', COALESCE(c.UNIT_KWH_IOU_WATER_2ND_BASELINE, 0),
    'UnitMeaCost1stBaseline', c.UNIT_GROSS_MEASURE_COST_FIRST_BASELINE, 'UnitMeaCost2ndBaseline', c.UNIT_GROSS_MEASURE_COST_SECOND_BASELINE,
    'UnitDirectInstallLab', c.UNIT_DIRECT_INSTALL_LABOR, 'UnitDirectInstallMat', c.UNIT_DIRECT_INSTALL_MATERIALS,
    'UnitEndUserRebate', c.UNIT_END_USER_REBATE, 'UnitIncentiveToOthers', c.UNIT_INCENTIVE_TO_OTHERS,
    'NTG_ID', c.NTG_ID, 'NTGRkW', c.NTGR_KW, 'NTGRkWh', c.NTGR_KWH, 'NTGRTherm', c.NTGR_THERM, 'NTGRCost', c.NTGR_COST,
    'EUL_ID', c.EUL_ID, 'EUL_Yrs', c.EUL_YEARS, 'RUL_ID', c.RUL_ID, 'RUL_Yrs', c.RUL_YEARS, 'GSIA_ID', c.GSIA_ID,
    'RealizationRatekW', c.REALIZATION_RATE_KW, 'RealizationRatekWh', c.REALIZATION_RATE_KWH, 'RealizationRateTherm', c.REALIZATION_RATE_THERM,
    'InstallationRatekW', c.INSTALLATION_RATE_KW, 'InstallationRatekWh', c.INSTALLATION_RATE_KWH, 'InstallationRateTherm', c.INSTALLATION_RATE_THERM,
    'Residential_Flag', IFF(LOWER(TO_VARCHAR(c.MEASURE_RESIDENTIAL_FLAG)) IN ('true', '1', 'y', 'yes'), 1, 0),
    'Upstream_Flag', IFF(LOWER(TO_VARCHAR(c.MEASURE_UPSTREAM_FLAG)) IN ('true', '1', 'y', 'yes'), 1, 0),
    'IOU_AC_Territory', COALESCE(c.IOU_AC_TERRITORY, IFF(c.PA IN ('PGE', 'SCE', 'SCG', 'SDGE'), c.PA, NULL)),
    'UnitGasInfraBens', COALESCE(c.UNIT_GAS_INFRA_BENEFITS, 0), 'UnitRefrigCosts', COALESCE(c.UNIT_REFRIGERANT_COSTS, 0),
    'UnitRefrigBens', COALESCE(c.UNIT_REFRIGERANT_BENEFITS, 0), 'UnitMiscCosts', COALESCE(c.UNIT_MISC_COSTS, 0), 'MiscCostsDesc', c.MISC_COSTS_DESCRIPTION,
    'UnitMiscBens', COALESCE(c.UNIT_MISC_BENEFITS, 0), 'MiscBensDesc', c.MISC_BENEFITS_DESCRIPTION, 'UnitTaxCredits', COALESCE(c.UNIT_TAX_CREDITS, 0),
    'RateScheduleElec', c.RATE_SCHEDULE_ELECTRIC, 'RateScheduleGas', c.RATE_SCHEDULE_GAS, 'CombustionType', c.COMBUSTION_TYPE,
    'MeasInflation', c.MEASURE_INFLATION, 'Comments', c.COMMENTS
  ) AS MEASURE_ROW,
  OBJECT_CONSTRUCT_KEEP_NULL(
    'PrgID', c.PROGRAM_ID, 'PrgYear', c.YEAR, 'ClaimYearQuarter', c.CLAIM_YEAR_QUARTER,
    'AdminCostsOverheadAndGA', COALESCE(c.WEIGHTED_ADMIN_COSTS_OVERHEAD_AND_GA, 0), 'AdminCostsOther', COALESCE(c.WEIGHTED_ADMIN_COSTS_OTHER, 0),
    'MarketingOutreach', COALESCE(c.WEIGHTED_MARKETING_OUTREACH, 0),
    'DIActivity', COALESCE(c.WEIGHTED_DIRECT_INSTALL_ACTIVITY, c.WEIGHTED_DIRECT_IMPLEMENTATION_ACTIVITY, 0),
    'DIInstallation', COALESCE(c.WEIGHTED_DIRECT_INSTALL_INSTALLATION, c.WEIGHTED_DIRECT_IMPLEMENTATION_INSTALLATION, 0),
    'DIHardwareAndMaterials', COALESCE(c.WEIGHTED_DIRECT_INSTALL_HARDWARE_AND_MATERIALS, c.WEIGHTED_DIRECT_IMPLEMENTATION_HARDWARE_AND_MATERIALS, 0),
    'DIRebateAndInspection', COALESCE(c.WEIGHTED_DIRECT_INSTALL_REBATE_AND_INSPECTION, c.WEIGHTED_DIRECT_IMPLEMENTATION_REBATE_AND_INSPECTION, 0),
    'EMV', COALESCE(c.WEIGHTED_EMV, 0), 'UserInputIncentive', COALESCE(c.WEIGHTED_USER_INPUT_INCENTIVE, 0), 'OnBillFinancing', 0,
    'CostsRecoveredFromOtherSources', COALESCE(c.WEIGHTED_COSTS_RECOVERED_FROM_OTHER_SOURCES, 0), 'PA', c.PA
  ) AS PROGRAMCOST_ROW,
  c.TOTAL_SYSTEM_BENEFIT, c.ELECTRIC_BENEFITS, c.GAS_BENEFITS, c.OTHER_BENEFITS, c.TRC_COST, c.PAC_COST, c.TRC, c.PAC,
  c.WEIGHTED_PROGRAM_COST, c.FIRST_YEAR_NET_KWH, c.LIFECYCLE_NET_KWH, c.FIRST_YEAR_NET_THERM, c.LIFECYCLE_NET_THERM, c.EXCLUDE_FROM_CE_FLAG
FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM c;

-- ---------------------------------------------------------------- zTRM (eTRM placeholder)
-- One row per measure (CLIMATE_ZONE = 'ALL') and per measure x climate zone: the median
-- per-unit inputs and the most common text fields of the filed claims of that measure.
-- TEMPLATE_CLAIM_ID is a filed claim on the measure's usual load shape and sector: the
-- sandbox copies its ReCET Measure row for the fields a user and the zTRM do not set.
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_ZTRM (
  MEASURE_ID VARCHAR, CLIMATE_ZONE VARCHAR,
  MEAS_DESCRIPTION VARCHAR, NORM_UNIT VARCHAR, SECTOR VARCHAR, BLDG_TYPE VARCHAR, TARGET_SECTOR VARCHAR, GAS_SECTOR VARCHAR,
  ELEC_SHAPE VARCHAR, GAS_PROFILE VARCHAR, MEAS_APP_TYPE VARCHAR, FUEL_ID VARCHAR, MEAS_IMPACT_TYPE VARCHAR,
  DELIVERY_TYPE VARCHAR, USE_CATEGORY VARCHAR, TECH_GROUP VARCHAR,
  UNIT_KW FLOAT, UNIT_KWH FLOAT, UNIT_THERM FLOAT, UNIT_COST FLOAT, UNIT_REBATE FLOAT, UNIT_REFRIG_BENS FLOAT,
  NTGR_KW FLOAT, NTGR_KWH FLOAT, NTGR_THERM FLOAT, NTGR_COST FLOAT, EUL_YRS FLOAT,
  INSTALL_RATE_KWH FLOAT, REALIZATION_RATE_KWH FLOAT,
  FUEL_SUB BOOLEAN, N_CLAIMS NUMBER, UNITS FLOAT, PAS ARRAY, TERRITORIES ARRAY, ZONES ARRAY,
  FIRST_QUARTER VARCHAR, LAST_QUARTER VARCHAR, TEMPLATE_CLAIM_ID VARCHAR, BUILT_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: zTRM, a placeholder for the eTRM measure lookup built from filed claims (median per-unit values). Not eTRM data.';

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_BUILD_ZTRM()
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: rebuild the zTRM placeholder measure library from the loaded claims'
  EXECUTE AS CALLER
AS
$$
DECLARE
  n NUMBER;
BEGIN
  BEGIN TRANSACTION;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_ZTRM;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_ZTRM
  WITH c AS (
    SELECT r.MEASURE_ID, COALESCE(TO_VARCHAR(r.CLIMATE_ZONE), '-') AS CZ, r.CLAIM_ID, r.CLAIM_YEAR_QUARTER AS Q, r.PA, r.IOU_AC_TERRITORY AS T,
           r.MEASURE_DESCRIPTION, r.NORMALIZING_UNIT, r.MEASURE_SECTOR, r.BUILDING_TYPE, r.TARGET_SECTOR, r.GAS_SECTOR,
           r.MEASURE_ELECTRIC_END_USE_SHAPE, r.GAS_SAVINGS_PROFILE, r.MEASURE_APPLICATION_TYPE, r.FUEL_ID, r.MEASURE_IMPACT_TYPE,
           r.DELIVERY_TYPE, r.USE_CATEGORY, r.TECHNOLOGY_GROUP, r.NUMBER_OF_UNITS,
           r.UNIT_KW_FIRST_BASELINE, r.UNIT_KWH_FIRST_BASELINE, r.UNIT_THERM_FIRST_BASELINE, r.UNIT_GROSS_MEASURE_COST_FIRST_BASELINE,
           r.UNIT_END_USER_REBATE, r.UNIT_REFRIGERANT_BENEFITS, r.NTGR_KW, r.NTGR_KWH, r.NTGR_THERM, r.NTGR_COST, r.EUL_YEARS,
           r.INSTALLATION_RATE_KWH, r.REALIZATION_RATE_KWH
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM r
     WHERE r.MEASURE_ID IS NOT NULL AND r.NUMBER_OF_UNITS > 0
       AND r.MEASURE_SECTOR IN ('Residential', 'Commercial', 'Industrial', 'Agricultural', 'Public')
       AND r.MEASURE_ELECTRIC_END_USE_SHAPE IS NOT NULL
  ),
  g AS (
    SELECT MEASURE_ID, IFF(GROUPING(CZ) = 1, 'ALL', CZ) AS CLIMATE_ZONE,
           MODE(MEASURE_DESCRIPTION) MD, MODE(NORMALIZING_UNIT) NU, MODE(MEASURE_SECTOR) SEC, MODE(BUILDING_TYPE) BT,
           MODE(TARGET_SECTOR) TS, MODE(GAS_SECTOR) GS, MODE(MEASURE_ELECTRIC_END_USE_SHAPE) SH, MODE(GAS_SAVINGS_PROFILE) GP,
           MODE(MEASURE_APPLICATION_TYPE) AT, MODE(FUEL_ID) FU, MODE(MEASURE_IMPACT_TYPE) IT, MODE(DELIVERY_TYPE) DT,
           MODE(USE_CATEGORY) UC, MODE(TECHNOLOGY_GROUP) TG,
           MEDIAN(UNIT_KW_FIRST_BASELINE) KW, MEDIAN(UNIT_KWH_FIRST_BASELINE) KWH, MEDIAN(UNIT_THERM_FIRST_BASELINE) THM,
           MEDIAN(UNIT_GROSS_MEASURE_COST_FIRST_BASELINE) COST, MEDIAN(UNIT_END_USER_REBATE) REB, MEDIAN(UNIT_REFRIGERANT_BENEFITS) RB,
           MEDIAN(NTGR_KW) NKW, MEDIAN(NTGR_KWH) NKWH, MEDIAN(NTGR_THERM) NTH, MEDIAN(NTGR_COST) NC, MEDIAN(EUL_YEARS) EUL,
           MEDIAN(INSTALLATION_RATE_KWH) IR, MEDIAN(REALIZATION_RATE_KWH) RR,
           COUNT(*) N, SUM(NUMBER_OF_UNITS) U, ARRAY_SORT(ARRAY_AGG(DISTINCT PA)) PAS, ARRAY_SORT(ARRAY_AGG(DISTINCT T)) TS_ARR,
           ARRAY_SORT(ARRAY_AGG(DISTINCT CZ)) ZS, MIN(Q) Q0, MAX(Q) Q1
      FROM c
     GROUP BY GROUPING SETS ((MEASURE_ID), (MEASURE_ID, CZ))
  ),
  -- the template: the newest claim of the measure (and zone) on its usual shape and sector, not a statewide
  -- <IOU>_SW- copy (those are one IOU's share of a statewide row; EE Ops prices them apart, eeops/recet/statewide.py)
  t AS (
    SELECT g.MEASURE_ID, g.CLIMATE_ZONE,
           MAX_BY(c.CLAIM_ID, IFF(REGEXP_LIKE(c.CLAIM_ID, '^(PGE|SCE|SCG|SDGE)_SW-.+'), '0', '1') || c.Q || c.CLAIM_ID) AS TPL
      FROM g JOIN c ON c.MEASURE_ID = g.MEASURE_ID AND (g.CLIMATE_ZONE = 'ALL' OR c.CZ = g.CLIMATE_ZONE)
                   AND c.MEASURE_ELECTRIC_END_USE_SHAPE = g.SH AND c.MEASURE_SECTOR = g.SEC
     GROUP BY 1, 2
  )
  SELECT g.MEASURE_ID, g.CLIMATE_ZONE, g.MD, g.NU, g.SEC, g.BT, g.TS, g.GS, g.SH, g.GP, g.AT, g.FU, g.IT, g.DT, g.UC, g.TG,
         g.KW, g.KWH, g.THM, g.COST, g.REB, g.RB, g.NKW, g.NKWH, g.NTH, g.NC, g.EUL, g.IR, g.RR,
         (g.GP ILIKE '%FuelSub%' OR (g.KWH < 0 AND g.THM > 0) OR (g.KWH > 0 AND g.THM < 0)) AS FUEL_SUB,
         g.N, g.U, g.PAS, g.TS_ARR, g.ZS, g.Q0, g.Q1, t.TPL, CURRENT_TIMESTAMP()
    FROM g LEFT JOIN t ON t.MEASURE_ID = g.MEASURE_ID AND t.CLIMATE_ZONE = g.CLIMATE_ZONE;
  n := SQLROWCOUNT;
  COMMIT;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'rows', n);
END;
$$;

-- ---------------------------------------------------------------- ProgramCost on record
-- A program-year's ProgramCost: the sum of its claims' weighted cost columns (as EE Ops
-- 05-15 EEOPS_BCA_PROGRAM_COST_V sums them per quarter). INCENTIVES as 03.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_PROGRAM_COST_V
  COMMENT = 'CEDARS prototype: ProgramCost (CET fields) per program x year, summed from the loaded claims'' WEIGHTED_* costs'
AS
WITH s AS (
  SELECT PROGRAM_ID, MODE(SEGMENT) AS SEGMENT, MODE(SECTOR) AS MAIN_SECTOR FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM GROUP BY 1
)
SELECT c.PROGRAM_ID, c.YEAR AS PROGRAM_YEAR, ANY_VALUE(c.PA) AS PA, MODE(c.PROGRAM_NAME) AS PROGRAM_NAME,
       ANY_VALUE(s.SEGMENT) AS SEGMENT, ANY_VALUE(s.MAIN_SECTOR) AS MAIN_SECTOR, COUNT(*) AS CLAIMS,
       MAX(c.CLAIM_YEAR_QUARTER) AS LAST_QUARTER, COUNT(DISTINCT c.CLAIM_YEAR_QUARTER) AS QUARTERS,
       SUM(COALESCE(c.WEIGHTED_ADMIN_COSTS_OVERHEAD_AND_GA, 0)) AS ADMIN_COSTS_OVERHEAD_AND_GA,
       SUM(COALESCE(c.WEIGHTED_ADMIN_COSTS_OTHER, 0)) AS ADMIN_COSTS_OTHER,
       SUM(COALESCE(c.WEIGHTED_MARKETING_OUTREACH, 0)) AS MARKETING_OUTREACH,
       SUM(COALESCE(c.WEIGHTED_DIRECT_INSTALL_ACTIVITY, c.WEIGHTED_DIRECT_IMPLEMENTATION_ACTIVITY, 0)) AS DI_ACTIVITY,
       SUM(COALESCE(c.WEIGHTED_DIRECT_INSTALL_INSTALLATION, c.WEIGHTED_DIRECT_IMPLEMENTATION_INSTALLATION, 0)) AS DI_INSTALLATION,
       SUM(COALESCE(c.WEIGHTED_DIRECT_INSTALL_HARDWARE_AND_MATERIALS, c.WEIGHTED_DIRECT_IMPLEMENTATION_HARDWARE_AND_MATERIALS, 0)) AS DI_HARDWARE_AND_MATERIALS,
       SUM(COALESCE(c.WEIGHTED_DIRECT_INSTALL_REBATE_AND_INSPECTION, c.WEIGHTED_DIRECT_IMPLEMENTATION_REBATE_AND_INSPECTION, 0)) AS DI_REBATE_AND_INSPECTION,
       SUM(COALESCE(c.WEIGHTED_EMV, 0)) AS EMV,
       SUM(COALESCE(c.WEIGHTED_USER_INPUT_INCENTIVE, 0)) AS USER_INPUT_INCENTIVE,
       SUM(COALESCE(c.WEIGHTED_COSTS_RECOVERED_FROM_OTHER_SOURCES, 0)) AS COSTS_RECOVERED_FROM_OTHER_SOURCES,
       SUM(COALESCE(c.END_USER_REBATE, 0) + COALESCE(c.INCENTIVE_TO_OTHERS, 0) + COALESCE(c.DIRECT_INSTALL_LABOR, 0)
           + COALESCE(c.DIRECT_INSTALL_MATERIALS, 0)) AS INCENTIVES,
       SUM(COALESCE(c.TOTAL_SYSTEM_BENEFIT, 0)) AS FILED_TSB, SUM(COALESCE(c.TRC_COST, 0)) AS FILED_TRC_COST,
       SUM(COALESCE(c.PAC_COST, 0)) AS FILED_PAC_COST
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM c
  LEFT JOIN s ON s.PROGRAM_ID = c.PROGRAM_ID
 GROUP BY c.PROGRAM_ID, c.YEAR;

-- Each program-cost line as a share of incentives, by PA x segment (programs with incentives).
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COST_SHARE_V
  COMMENT = 'CEDARS prototype: program-cost lines as a share of incentives by PA x segment, from ProgramCost on record'
AS
SELECT PA, COALESCE(SEGMENT, 'Unassigned') AS SEGMENT, COUNT(*) AS PROGRAM_YEARS, SUM(INCENTIVES) AS INCENTIVES,
       DIV0(SUM(ADMIN_COSTS_OVERHEAD_AND_GA), SUM(INCENTIVES)) AS ADMIN_COSTS_OVERHEAD_AND_GA,
       DIV0(SUM(ADMIN_COSTS_OTHER), SUM(INCENTIVES)) AS ADMIN_COSTS_OTHER,
       DIV0(SUM(MARKETING_OUTREACH), SUM(INCENTIVES)) AS MARKETING_OUTREACH,
       DIV0(SUM(DI_ACTIVITY), SUM(INCENTIVES)) AS DI_ACTIVITY,
       DIV0(SUM(DI_INSTALLATION), SUM(INCENTIVES)) AS DI_INSTALLATION,
       DIV0(SUM(DI_HARDWARE_AND_MATERIALS), SUM(INCENTIVES)) AS DI_HARDWARE_AND_MATERIALS,
       DIV0(SUM(DI_REBATE_AND_INSPECTION), SUM(INCENTIVES)) AS DI_REBATE_AND_INSPECTION,
       DIV0(SUM(EMV), SUM(INCENTIVES)) AS EMV
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_PROGRAM_COST_V
 WHERE INCENTIVES > 0
 GROUP BY 1, 2;

-- ---------------------------------------------------------------- avoided-cost combos
-- A combo is a load shape priced at one territory and zone: for the ACC's first year, the
-- sum over 8,760 hours of the ReCET impact profile's share x each TRC avoided-cost component
-- ($/MWh -> $ per annual kWh saved). It explains where value comes from; the sandbox's
-- numbers are ReCET's own. Routing is a simplified copy of ReCET real_avoided_cost_v2:
-- SoCalGas = PG&E in zones 1-5, 11, 12, else SCE; SCE CZ5 <- CZ9, SDG&E CZ6/8 <- CZ7;
-- a zone the utility's ACC does not cover uses the mean of its zones (ROUTE 'blended').
-- Profiles: ReCET's match (end use x territory x target sector, else sector-loose), then the
-- profile's own zone, else its System zone.
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO (
  ACC_VERSION VARCHAR, COMBO_ID VARCHAR, IOU_AC_TERRITORY VARCHAR, CLIMATE_ZONE VARCHAR, TARGET_SECTOR VARCHAR, SHAPE VARCHAR,
  PROFILE_ID NUMBER, PROFILE_MATCH VARCHAR, PROFILE_ZONE VARCHAR, ACC_IOU VARCHAR, ACC_ZONE VARCHAR, ROUTE VARCHAR, ACC_YEAR NUMBER,
  ENERGY FLOAT, LOSSES FLOAT, ANCILLARY FLOAT, GEN_CAPACITY FLOAT, TRANSMISSION FLOAT, DISTRIBUTION FLOAT,
  GHG_CAP FLOAT, GHG_ADDER FLOAT, GHG_REBALANCING FLOAT, METHANE FLOAT, AIR_QUALITY FLOAT, TOTAL FLOAT,
  KWH_SHARE_4_9PM FLOAT, VALUE_SHARE_4_9PM FLOAT, PEAK_HOUR NUMBER,
  SOURCE VARCHAR COMMENT 'library (built for the loaded claims) | run (generated the first time a sandbox run needed it)',
  BUILT_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: avoided-cost load-shape combos (first-year $ per annual kWh by ACC component)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO_KEY (
  IOU_AC_TERRITORY VARCHAR, CLIMATE_ZONE VARCHAR, TARGET_SECTOR VARCHAR, SHAPE VARCHAR, REQUESTED_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: work table of combos CEDARS_PROTO_CET_BUILD_COMBOS is asked to build';

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_BUILD_COMBOS(P_ACC VARCHAR, P_KEYS ARRAY)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: add missing avoided-cost combos for an ACC (2024 | 2026); P_KEYS [{t, cz, ts, shape}] or NULL = the loaded claims'
  EXECUTE AS CALLER
AS
$$
DECLARE
  acc_table VARCHAR;
  ghg_cap VARCHAR;
  ghg_reb VARCHAR;
  src VARCHAR;
  stmt VARCHAR;
  n NUMBER;
  total NUMBER;
BEGIN
  IF (:P_ACC = '2026') THEN
    acc_table := 'CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY';
    ghg_cap := 'a."ghg_cap_and_invest"';
    ghg_reb := '0';
  ELSEIF (:P_ACC = '2024') THEN
    acc_table := 'CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_ACC_2024_ELECTRIC_HOURLY';
    ghg_cap := 'a."ghg_cap_and_trade"';
    ghg_reb := 'a."ghg_portfolio_rebalancing"';
  ELSE
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'ACC is 2024 or 2026');
  END IF;

  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO_KEY;
  IF (:P_KEYS IS NULL) THEN
    src := 'library';
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO_KEY
    SELECT DISTINCT IOU_AC_TERRITORY, TO_VARCHAR(CLIMATE_ZONE), TARGET_SECTOR, MEASURE_ELECTRIC_END_USE_SHAPE, CURRENT_TIMESTAMP()
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
     WHERE MEASURE_ELECTRIC_END_USE_SHAPE IS NOT NULL AND IOU_AC_TERRITORY IS NOT NULL AND CLIMATE_ZONE IS NOT NULL;
  ELSE
    src := 'run';
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO_KEY
    SELECT DISTINCT f.value:t::VARCHAR, f.value:cz::VARCHAR, f.value:ts::VARCHAR, f.value:shape::VARCHAR, CURRENT_TIMESTAMP()
      FROM TABLE(FLATTEN(INPUT => :P_KEYS)) f
     WHERE f.value:t IS NOT NULL AND f.value:cz IS NOT NULL AND f.value:shape IS NOT NULL;
  END IF;

  -- Identifiers and column names come from the constants above only; P_ACC is a bind.
  stmt := '
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO
  WITH k AS (
    SELECT DISTINCT k.IOU_AC_TERRITORY T, k.CLIMATE_ZONE CZ, COALESCE(k.TARGET_SECTOR, ''-'') TS, k.SHAPE
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO_KEY k
     WHERE NOT EXISTS (SELECT 1 FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO c
                        WHERE c.ACC_VERSION = ? AND c.IOU_AC_TERRITORY = k.IOU_AC_TERRITORY AND c.CLIMATE_ZONE = k.CLIMATE_ZONE
                          AND c.TARGET_SECTOR = COALESCE(k.TARGET_SECTOR, ''-'') AND c.SHAPE = k.SHAPE)
  ),
  hp AS (SELECT DISTINCT "impact_profile_id" PID FROM CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_PROFILE_ZONE),
  cat AS (SELECT p."id" PID, p."end_use_name" EU, p."iou_ac_territory" IOU, UPPER(p."target_sector") TSU
            FROM CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_IMPACT_PROFILES_CATALOG p JOIN hp ON hp.PID = p."id"),
  m AS (
    SELECT k.*, COALESCE(ex.PID, lo.PID) PID, IFF(ex.PID IS NOT NULL, ''exact'', IFF(lo.PID IS NOT NULL, ''sector-loose'', ''none'')) PMATCH
      FROM k
      LEFT JOIN (SELECT EU, IOU, TSU, MIN(PID) PID FROM cat GROUP BY 1, 2, 3) ex ON ex.EU = k.SHAPE AND ex.IOU = k.T AND ex.TSU = UPPER(k.TS)
      LEFT JOIN (SELECT EU, IOU, MIN(PID) PID FROM cat GROUP BY 1, 2) lo ON lo.EU = k.SHAPE AND lo.IOU = k.T
  ),
  z AS (
    SELECT m.*, IFF(pz."impact_profile_id" IS NOT NULL, m.CZ, ''System'') PZONE,
           CASE m.T WHEN ''PGE'' THEN ''PG&E'' WHEN ''SDGE'' THEN ''SDG&E'' WHEN ''SCE'' THEN ''SCE''
                    WHEN ''SCG'' THEN IFF(m.CZ IN (''1'', ''2'', ''3A'', ''3B'', ''4'', ''5'', ''11'', ''12''), ''PG&E'', ''SCE'') END AIOU
      FROM m LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_PROFILE_ZONE pz ON pz."impact_profile_id" = m.PID AND pz."climate_zone" = m.CZ
  ),
  az AS (SELECT DISTINCT "iou" IOU, "climate_zone" ZONE FROM ' || :acc_table || ' WHERE "hour_of_year" = 1),
  y AS (SELECT MIN("year") Y FROM ' || :acc_table || ' WHERE "year" >= 2026),
  r AS (
    SELECT z.*,
           CASE WHEN EXISTS (SELECT 1 FROM az WHERE az.IOU = z.AIOU AND az.ZONE = ''CZ'' || z.CZ) THEN ''CZ'' || z.CZ
                WHEN z.AIOU = ''SCE'' AND z.CZ = ''5'' THEN ''CZ9''
                WHEN z.AIOU = ''SDG&E'' AND z.CZ IN (''6'', ''8'') THEN ''CZ7'' END AZONE
      FROM z
  ),
  s AS (
    SELECT r.T, r.CZ, r.TS, r.SHAPE, p."hour_of_year" H, p."impact" W
      FROM r JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_RECET_PROFILE_SHAPE p ON p."impact_profile_id" = r.PID AND p."climate_zone" = r.PZONE
  ),
  a AS (
    SELECT a."iou" IOU, a."climate_zone" ZONE, a."hour_of_year" H, a."hour" HR,
           a."energy" EN, a."losses" LO, a."avoided_as_procurement" AN, a."generation_capacity" GC, a."transmission" TR,
           a."distribution" DI, ' || :ghg_cap || ' GCAP, a."ghg_adder" GA, ' || :ghg_reb || ' GR, a."methane_leakage" ME,
           a."air_quality_adder" AQ, a."total_avoided_cost" TOT
      FROM ' || :acc_table || ' a, y WHERE a."cost_test" = ''TRC'' AND a."year" = y.Y
  ),
  ab AS (
    SELECT IOU, ''*'' ZONE, H, ANY_VALUE(HR) HR, AVG(EN) EN, AVG(LO) LO, AVG(AN) AN, AVG(GC) GC, AVG(TR) TR, AVG(DI) DI, AVG(GCAP) GCAP,
           AVG(GA) GA, AVG(GR) GR, AVG(ME) ME, AVG(AQ) AQ, AVG(TOT) TOT FROM a GROUP BY IOU, H
  ),
  v AS (
    SELECT r.T, r.CZ, r.TS, r.SHAPE, SUM(s.W) WSUM,
           SUM(s.W * x.EN) EN, SUM(s.W * x.LO) LO, SUM(s.W * x.AN) AN, SUM(s.W * x.GC) GC, SUM(s.W * x.TR) TR, SUM(s.W * x.DI) DI,
           SUM(s.W * x.GCAP) GCAP, SUM(s.W * x.GA) GA, SUM(s.W * x.GR) GR, SUM(s.W * x.ME) ME, SUM(s.W * x.AQ) AQ, SUM(s.W * x.TOT) TOT,
           SUM(IFF(x.HR BETWEEN 16 AND 20, s.W, 0)) W49, SUM(IFF(x.HR BETWEEN 16 AND 20, s.W * x.TOT, 0)) V49,
           MAX_BY(x.HR, s.W * x.TOT) PK
      FROM r JOIN s ON s.T = r.T AND s.CZ = r.CZ AND s.TS = r.TS AND s.SHAPE = r.SHAPE
      JOIN (SELECT * FROM a UNION ALL SELECT * FROM ab) x ON x.IOU = r.AIOU AND x.ZONE = COALESCE(r.AZONE, ''*'') AND x.H = s.H
     GROUP BY 1, 2, 3, 4
  )
  SELECT ?, r.T || ''|'' || r.CZ || ''|'' || r.TS || ''|'' || r.SHAPE, r.T, r.CZ, r.TS, r.SHAPE, r.PID, r.PMATCH, r.PZONE, r.AIOU,
         COALESCE(r.AZONE, ''mean of zones''), CASE WHEN r.AZONE IS NULL THEN ''blended'' WHEN r.AZONE = ''CZ'' || r.CZ THEN ''native'' ELSE ''stand-in'' END,
         (SELECT Y FROM y),
         v.EN / 1000, v.LO / 1000, v.AN / 1000, v.GC / 1000, v.TR / 1000, v.DI / 1000, v.GCAP / 1000, v.GA / 1000, v.GR / 1000,
         v.ME / 1000, v.AQ / 1000, v.TOT / 1000, DIV0(v.W49, v.WSUM), DIV0(v.V49, v.TOT), v.PK, ?, CURRENT_TIMESTAMP()
    FROM r LEFT JOIN v ON v.T = r.T AND v.CZ = r.CZ AND v.TS = r.TS AND v.SHAPE = r.SHAPE';
  EXECUTE IMMEDIATE :stmt USING (P_ACC, P_ACC, src);
  n := SQLROWCOUNT;
  SELECT COUNT(*) INTO :total FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_COMBO WHERE ACC_VERSION = :P_ACC;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'acc', :P_ACC, 'source', :src, 'added', :n, 'total', :total);
END;
$$;

-- ---------------------------------------------------------------- run parameters
-- ReCET's RunParameters (recet/data/run_parameters.csv in recet-0.1.95.zip: CET's dbo.E3Settings
-- export), copied so the data model can show it: per PA and CET avoided-cost version, the discount
-- rates, base year and gas emission factors. ACC = the ACC year that CET version holds
-- (recet.versions.CET_VERSION_TO_ACC). Reference data, re-created on every run of this file.
CREATE OR REPLACE TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_RUN_PARAMETERS (
  PA VARCHAR, CET_VERSION NUMBER, ACC_VERSION NUMBER, AVOIDED_COST_VERSION VARCHAR,
  DISCOUNT_RATE_ANNUAL FLOAT, DISCOUNT_RATE_QTR FLOAT, BASE_YEAR NUMBER, CO2_GAS FLOAT, NOX_GAS FLOAT,
  DISCOUNT_RATE_ANNUAL_SCT FLOAT, DISCOUNT_RATE_QTR_SCT FLOAT
) COMMENT = 'CEDARS prototype: ReCET run parameters (CET E3Settings) per PA x CET version: discount rates, base year, gas emission factors';
INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_RUN_PARAMETERS VALUES
  ('PGE', 2013, NULL, '7/2/2011', 0.076600, 0.019150, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2013, NULL, '8/4/2011', 0.076500, 0.019125, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2013, NULL, '8/4/2011', 0.073800, 0.018450, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2013, NULL, '7/2/2011', 0.073600, 0.018400, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BayREN', 2013, NULL, '7/2/2011', 0.076600, 0.019150, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2013, NULL, '7/2/2011', 0.076600, 0.019150, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SoCalREN', 2013, NULL, '8/4/2011', 0.076500, 0.019125, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2013, NULL, '7/2/2011', 0.076600, 0.019150, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2013, NULL, '8/4/2011', 0.076500, 0.019125, 2013, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2017, NULL, '7/2/2011', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2017, NULL, '8/4/2011', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2017, NULL, '8/4/2011', 0.073800, 0.018450, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2017, NULL, '7/2/2011', 0.073600, 0.018400, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BayREN', 2017, NULL, '7/2/2011', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2017, NULL, '7/2/2011', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SoCalREN', 2017, NULL, '8/4/2011', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2017, NULL, '7/2/2011', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2017, NULL, '8/4/2011', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2018, 2017, '9/1/2017', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2018, 2017, '9/1/2017', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2018, 2017, '9/1/2017', 0.073800, 0.018450, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2018, 2017, '9/1/2017', 0.073600, 0.018400, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BayREN', 2018, 2017, '9/1/2017', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2018, 2017, '9/1/2017', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SoCalREN', 2018, 2017, '9/1/2017', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2018, 2017, '9/1/2017', 0.076600, 0.019150, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2018, 2017, '9/1/2017', 0.076500, 0.019125, 2017, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2019, 2018, '6/28/2018', 0.076500, 0.019125, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2019, 2018, '6/28/2018', 0.073800, 0.018450, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2019, 2018, '6/28/2018', 0.073600, 0.018400, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BayREN', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SoCalREN', 2019, 2018, '6/28/2018', 0.076500, 0.019125, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2019, 2018, '6/28/2018', 0.076500, 0.019125, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('LCE', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('TCR', 2019, 2018, '6/28/2018', 0.076600, 0.019150, 2018, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2020, 2019, '9/15/2019', 0.076500, 0.019125, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2020, 2019, '9/15/2019', 0.073800, 0.018450, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2020, 2019, '9/15/2019', 0.073600, 0.018400, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BayREN', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SoCalREN', 2020, 2019, '9/15/2019', 0.076500, 0.019125, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2020, 2019, '9/15/2019', 0.076500, 0.019125, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('LCE', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('TCR', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('RCEA', 2020, 2019, '9/15/2019', 0.076600, 0.019150, 2019, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2021, 2020, '06/24/2020', 0.076500, 0.019125, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2021, 2020, '06/24/2020', 0.073800, 0.018450, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2021, 2020, '06/24/2020', 0.073600, 0.018400, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2021, 2020, '06/24/2020', 0.076500, 0.019125, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('LCE', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('TCR', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('RCEA', 2021, 2020, '06/24/2020', 0.076600, 0.019150, 2020, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCE', 2022, 2021, '08/28/2021', 0.076500, 0.019125, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCG', 2022, 2021, '08/28/2021', 0.073800, 0.018450, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2022, 2021, '08/28/2021', 0.073600, 0.018400, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('MCE', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('BAY', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SCR', 2022, 2021, '08/28/2021', 0.076500, 0.019125, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('LCE', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('TCR', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('RCEA', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SJCE', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('SJCE', 2022, 2021, '08/28/2021', 0.076600, 0.019150, 2021, 0.00585, 0.0092, 0.0503, 0.012575),
  ('PGE', 2024, 2022, '09/26/2022', 0.076600, 0.019150, 2022, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCE', 2024, 2022, '09/26/2022', 0.076500, 0.019125, 2022, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCG', 2024, 2022, '09/26/2022', 0.073800, 0.018450, 2022, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2024, 2022, '09/26/2022', 0.073600, 0.018400, 2022, 0.00531, 0.0092, 0.0503, 0.012575),
  ('PGE', 2026, 2024, '12/12/2024', 0.076600, 0.019150, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCE', 2026, 2024, '12/12/2024', 0.076500, 0.019125, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCG', 2026, 2024, '12/12/2024', 0.073800, 0.018450, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2026, 2024, '12/12/2024', 0.073600, 0.018400, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('PAC', 2026, 2024, '12/12/2024', 0.076600, 0.019150, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('PGE', 2027, 2026, '5/25/2026', 0.076600, 0.019150, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCE', 2027, 2026, '5/25/2026', 0.076500, 0.019125, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SCG', 2027, 2026, '5/25/2026', 0.073800, 0.018450, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('SDGE', 2027, 2026, '5/25/2026', 0.073600, 0.018400, 2024, 0.00531, 0.0092, 0.0503, 0.012575),
  ('PAC', 2027, 2026, '5/25/2026', 0.076600, 0.019150, 2024, 0.00531, 0.0092, 0.0503, 0.012575);

-- ---------------------------------------------------------------- sandbox runs and examples
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_RUN (
  RUN_ID       VARCHAR COMMENT 'the ReCET job id (EEOPS_BCA_JOB.JOB_ID)',
  MODE         VARCHAR COMMENT 'existing | new | shell',
  PROGRAM_ID   VARCHAR, PROGRAM_NAME VARCHAR, PA VARCHAR, SEGMENT VARCHAR, ACC_VERSION VARCHAR,
  NEW_CLAIMS   NUMBER COMMENT 'sandbox claims in the run',
  PRIOR_CLAIMS NUMBER COMMENT 'the program''s filed claims priced with them (what-if mode)',
  PRIOR_SCOPE  VARCHAR COMMENT 'which filed claims were added, e.g. PY2025 (all quarters)',
  PROGRAM_COST VARIANT COMMENT '[{field, amount, source, why}] as used',
  REVIEW       VARIANT COMMENT 'source counts and notes from the review step',
  QUERY_REF    VARIANT COMMENT 'the detached CALL''s query reference (SAR SDK QueryReference)',
  CREATED_BY   VARCHAR, CREATED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP()
) COMMENT = 'CEDARS prototype: CET sandbox runs (never filed); results live in EEOPS_BCA_* under the job id';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_EXAMPLE (
  CLAIM_ID VARCHAR, JOB_ID VARCHAR COMMENT 'ReCET hourly job with the trace setting on this claim',
  LABEL VARCHAR, KIND VARCHAR COMMENT 'seeded | on_demand', ORDINAL NUMBER, CREATED_BY VARCHAR,
  CREATED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP()
) COMMENT = 'CEDARS prototype: traced claims the Under the hood pipeline can follow (EEOPS_BCA_TRACE*)';

-- Queue a ReCET hourly job that traces one loaded claim (EE Ops eeops/recet/claims.verify's
-- shape: the claim is its own ProgramCost pool, PrgID '<program>~<claim>', so its filed costs
-- are kept; CET's 5 % market effects; the filing's ACC, as ReCET hourly has it). The caller
-- starts it: CALL EEOPS_BCA_RUN_JOB(job_id) (the app submits that CALL detached).
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  P_CLAIM_ID VARCHAR, P_LABEL VARCHAR, P_KIND VARCHAR, P_ORDINAL NUMBER)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: queue a traced ReCET hourly job for one loaded claim (EEOPS_BCA_JOB PURPOSE cedars_trace)'
  EXECUTE AS CALLER
AS
$$
DECLARE
  n NUMBER;
  q VARCHAR;
  filed_acc VARCHAR;
  acc VARCHAR;
  job VARCHAR;
  seq NUMBER;
BEGIN
  SELECT COUNT(*), MAX(CLAIM_YEAR_QUARTER) INTO :n, :q FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  IF (n <> 1) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'Not one loaded claim with that ID.');
  END IF;
  SELECT MAX(ACC_VERSION) INTO :filed_acc FROM CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_BCA_CET_RELEASE
   WHERE FILING_KIND = 'claims' AND FROM_PERIOD = :q;
  -- ReCET hourly's built-in ACCs are 2021 / 2022 / 2024 / 2026 (eeops/recet/catalog.hourly_acc)
  acc := CASE WHEN filed_acc IN ('2021', '2022', '2024', '2026') THEN filed_acc WHEN filed_acc IS NULL THEN '2024'
              WHEN filed_acc < '2021' THEN '2021' WHEN filed_acc < '2022' THEN '2022' WHEN filed_acc < '2024' THEN '2024' ELSE '2026' END;
  SELECT CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_JOB_SEQ.NEXTVAL INTO :seq;
  job := 'cedars-' || TO_CHAR(CURRENT_DATE(), 'YYYYMMDD') || '-' || LPAD(TO_VARCHAR(seq), 4, '0');
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_JOB
    (JOB_ID, NAME, MODE, SOURCE_KIND, SOURCE_REF, PURPOSE, CALCULATION, ENGINE_RELEASE, ACC_VERSION, SETTINGS, MEASURES, STATUS, QUEUED_AT, CREATED_BY)
  SELECT :job, 'CEDARS: trace ' || :P_CLAIM_ID || ' on ReCET hourly (ACC ' || :acc || ')', 'full', 'claims', :P_CLAIM_ID, 'cedars_trace', 'recet',
         (SELECT MAX(RELEASE) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_ENGINE WHERE STATUS = 'active'), :acc,
         OBJECT_CONSTRUCT('market_effects', 0.05, 'added_load', 'pac_cost', 'components', TRUE, 'trace', :P_CLAIM_ID), 1,
         'QUEUED', CURRENT_TIMESTAMP(), CURRENT_USER();
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_JOB_INPUT (JOB_ID, KIND, ROW_NO, ROW_DATA)
  SELECT :job, 'measure', 1, OBJECT_INSERT(MEASURE_ROW, 'PrgID', PROGRAM_ID || '~' || CLAIM_ID, TRUE)
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_CLAIM_INPUT_V WHERE CLAIM_ID = :P_CLAIM_ID
  UNION ALL
  -- ProgramCost PA: CEDARS passes a non-IOU program's costs to CET as SCE's (ReCET docs/CALCULATIONS.md "PAs in a replica
  -- run"); ReCET hourly has run parameters (discount rates) only for the IOUs on the 2024 / 2026 ACCs.
  SELECT :job, 'programcost', 1,
         OBJECT_INSERT(OBJECT_INSERT(PROGRAMCOST_ROW, 'PrgID', PROGRAM_ID || '~' || CLAIM_ID, TRUE),
                       'PA', IFF(PA IN ('PGE', 'SCE', 'SCG', 'SDGE'), PA, 'SCE'), TRUE)
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_CLAIM_INPUT_V WHERE CLAIM_ID = :P_CLAIM_ID;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_EXAMPLE (CLAIM_ID, JOB_ID, LABEL, KIND, ORDINAL, CREATED_BY)
  SELECT :P_CLAIM_ID, :job, :P_LABEL, :P_KIND, :P_ORDINAL, CURRENT_USER();
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'job_id', job, 'acc', acc);
END;
$$;

-- ---------------------------------------------------------------- first build
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_BUILD_ZTRM();
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_BUILD_COMBOS('2026', NULL);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_BUILD_COMBOS('2024', NULL);
*
¥‡çŸ ab6798e459e6f232bacd5f21cf0ff41a
Û
"cedars_app/sql/07_cet_examples.sql†-- ==========================================================================
-- 07 -- CEDARS prototype: seed the traced example claims (run after 06)
-- ==========================================================================
-- Under the hood follows one claim through the pipeline using ReCET's own
-- trace of it (EEOPS_BCA_TRACE*). This queues one traced ReCET hourly job per
-- example and runs them in one call (about a minute each). Re-runnable: it
-- adds new jobs; the app shows the newest succeeded trace of each claim.
-- Chosen 12/2026 from the 2025 claims to cover the main cases (filed values as
-- they are, including CEDARS quirks such as a water heater on a lighting shape).
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'BAY-2025-Com-NMEC-2023-TU-revised', 'BayREN commercial lighting (meter-based), priced on PG&E avoided costs', 'seeded', 1);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCE-2025-Q5_21634477', 'SCE agricultural LED grow lighting, CZ14', 'seeded', 2);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCE-2025-Q3_20733557', 'SCE commercial heat pump water heater replacing gas (fuel substitution)', 'seeded', 3);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCG-2025-SCG3935-13860468-7568418', 'SoCalGas residential duct sealing, CZ13 (electric and gas)', 'seeded', 4);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCG-2025-SCG3890-13822603-7519838', 'SoCalGas greenhouse heat curtain (gas savings)', 'seeded', 5);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'PGE-2025-HEC-25-02-Audit', 'PG&E home energy checkup (residential HVAC shape, system zone)', 'seeded', 6);

-- Run every queued example in one call (EE Ops 05-14).
EXECUTE IMMEDIATE $$
DECLARE
  ids ARRAY;
  msg VARCHAR;
BEGIN
  SELECT ARRAY_AGG(e.JOB_ID) INTO :ids FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_EXAMPLE e
    JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_JOB j ON j.JOB_ID = e.JOB_ID AND j.STATUS = 'QUEUED';
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_RUN_JOBS(:ids) INTO :msg;
  RETURN msg;
END;
$$;
*
‰÷çŸ d11366a660ef107083516afad09db5a1
≈z
cedars_app/sql/05_programs.sqlˆy-- ==========================================================================
-- 05 -- CEDARS prototype: Programs and Claims
-- ==========================================================================
-- Program budgets as filed, and the claim history behind amend / withdraw.
--
-- CEDARS_PROTO_PROGRAM_CYCLE  one row per PA x program: the 2024-2027 budget and
--                             TSB from the advice-letter A1 program table
--                             (mid-cycle update where filed, else the TUAL), or
--                             the sum of the 4.1 program years where no A1 lists it
-- CEDARS_PROTO_PROGRAM_PY     one row per PA x program x year where a program-year
--                             budget is filed (business-plan appendix tab 4.1:
--                             RuralREN, SDREN, CC-REN, PCE, SJCE, Sonoma CP). The
--                             IOUs and other PAs file program budgets per cycle only.
--
-- CEDARS_PROTO_CLAIM_EVENT    every amend / withdraw / restore / upload, field by field
-- CEDARS_PROTO_WITHDRAWN_CLAIM raw rows taken out of the claims (restorable)
-- CEDARS_PROTO_AMEND_CLAIM / _WITHDRAW_CLAIM / _RESTORE_CLAIM change one claim
-- in CEDARS_PROTO_RAW_CLAIM, log it, then rebuild (03).
--
-- A change to NUMBER_OF_UNITS scales the claim's quantity totals (savings,
-- emissions, benefits, measure, incentive and CE costs) in proportion. Per-unit
-- inputs, rates, ratios, levelized values and the weighted program costs stay as
-- filed. An incentive entered as an amount is applied after the scaling.
-- There is no CET here to recompute a claim, so amended rows are approximate.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

-- ---------------------------------------------------------------- budgets
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_PROGRAM_PY
  COMMENT = 'CEDARS prototype: filed program-year budgets (BP appendix 4.1), by cost category, with net savings forecasts'
AS
SELECT PA, PROGRAM_ID, PROGRAM_YEAR,
       ANY_VALUE(PROGRAM_NAME) AS PROGRAM_NAME,
       SUM(IFF(METRIC = 'BUDGET', VALUE, NULL)) AS BUDGET,
       SUM(IFF(METRIC = 'BUDGET_ADMIN', VALUE, NULL)) AS BUDGET_ADMIN,
       SUM(IFF(METRIC = 'BUDGET_MARKETING', VALUE, NULL)) AS BUDGET_MARKETING,
       SUM(IFF(METRIC = 'BUDGET_DI', VALUE, NULL)) AS BUDGET_DI,
       SUM(IFF(METRIC = 'BUDGET_INCENTIVE', VALUE, NULL)) AS BUDGET_INCENTIVE,
       SUM(IFF(METRIC = 'FY_NET_KWH', VALUE, NULL)) AS FY_NET_KWH,
       SUM(IFF(METRIC = 'FY_NET_KW', VALUE, NULL)) AS FY_NET_KW,
       SUM(IFF(METRIC = 'FY_NET_THERM', VALUE, NULL)) AS FY_NET_THERM,
       ANY_VALUE(SOURCE_FILE) AS SOURCE_FILE, ANY_VALUE(SHEET) AS SHEET
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'PROGRAM' AND VINTAGE = 'BP_APP' AND PROGRAM_YEAR BETWEEN 2024 AND 2027
 GROUP BY PA, PROGRAM_ID, PROGRAM_YEAR;

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_PROGRAM_CYCLE
  COMMENT = 'CEDARS prototype: 2024-2027 budget and TSB per program (A1 mid-cycle update > A1 TUAL > sum of 4.1 years)'
AS
WITH a1 AS (
  SELECT f.PA, f.PROGRAM_ID, f.VINTAGE, f.SOURCE_FILE,
         ANY_VALUE(f.PROGRAM_NAME) AS PROGRAM_NAME, ANY_VALUE(f.SECTOR) AS SECTOR,
         ANY_VALUE(f.SEGMENT) AS SEGMENT, ANY_VALUE(f.PROGRAM_TYPE) AS PROGRAM_TYPE,
         SUM(IFF(f.METRIC = 'BUDGET', f.VALUE, NULL)) AS BUDGET,
         SUM(IFF(f.METRIC = 'TSB', f.VALUE, NULL)) AS TSB,
         -- the newer appendix also carries a mid-cycle (MCAL) group
         MAX(IFF(m.SOURCE_FILE IS NULL, 0, 1)) AS FILE_HAS_MCAL
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING f
    LEFT JOIN (SELECT DISTINCT SOURCE_FILE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
                WHERE LEVEL = 'PROGRAM' AND VINTAGE = 'MCAL') m ON m.SOURCE_FILE = f.SOURCE_FILE
   WHERE f.LEVEL = 'PROGRAM' AND f.VINTAGE IN ('MCAL', 'TUAL') AND f.PROGRAM_ID IS NOT NULL
   GROUP BY 1, 2, 3, 4
), a1_pick AS (
  SELECT * FROM a1
  QUALIFY ROW_NUMBER() OVER (PARTITION BY PA, PROGRAM_ID
                             ORDER BY IFF(VINTAGE = 'MCAL', 0, 1), FILE_HAS_MCAL DESC, SOURCE_FILE DESC) = 1
), py AS (
  SELECT f.PA, f.PROGRAM_ID, ANY_VALUE(f.PROGRAM_NAME) AS PROGRAM_NAME, ANY_VALUE(f.SECTOR) AS SECTOR,
         ANY_VALUE(f.SEGMENT) AS SEGMENT, ANY_VALUE(f.PROGRAM_TYPE) AS PROGRAM_TYPE,
         SUM(f.VALUE) AS BUDGET, ANY_VALUE(f.SOURCE_FILE) AS SOURCE_FILE
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING f
   WHERE f.LEVEL = 'PROGRAM' AND f.VINTAGE = 'BP_APP' AND f.METRIC = 'BUDGET' AND f.PROGRAM_YEAR BETWEEN 2024 AND 2027
   GROUP BY 1, 2
)
SELECT COALESCE(a.PA, p.PA) AS PA, COALESCE(a.PROGRAM_ID, p.PROGRAM_ID) AS PROGRAM_ID,
       COALESCE(a.PROGRAM_NAME, p.PROGRAM_NAME) AS PROGRAM_NAME,
       COALESCE(a.SECTOR, p.SECTOR) AS SECTOR, COALESCE(a.SEGMENT, p.SEGMENT) AS SEGMENT,
       COALESCE(a.PROGRAM_TYPE, p.PROGRAM_TYPE) AS PROGRAM_TYPE,
       COALESCE(a.BUDGET, p.BUDGET) AS CYCLE_BUDGET,
       a.TSB AS CYCLE_TSB,
       IFF(a.PROGRAM_ID IS NOT NULL, a.VINTAGE, 'BP_APP') AS CYCLE_VINTAGE,
       COALESCE(a.SOURCE_FILE, p.SOURCE_FILE) AS SOURCE_FILE
  FROM a1_pick a
  FULL OUTER JOIN py p ON p.PA = a.PA AND p.PROGRAM_ID = a.PROGRAM_ID;

-- ---------------------------------------------------------------- claim history
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM_EVENT (
  AT         TIMESTAMP_LTZ,
  CLAIM_ID   VARCHAR,
  BATCH_ID   VARCHAR,
  PA         VARCHAR,
  PROGRAM_ID VARCHAR,
  ACTION     VARCHAR,        -- AMEND | WITHDRAW | RESTORE | UPLOAD
  FIELD      VARCHAR,
  FROM_VALUE VARCHAR,
  TO_VALUE   VARCHAR,
  REASON     VARCHAR,
  ACTOR      VARCHAR
) COMMENT = 'CEDARS prototype: claim amendments, withdrawals, restores and uploads, one row per field changed';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM
  LIKE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM ADD COLUMN IF NOT EXISTS WITHDRAWN_AT TIMESTAMP_LTZ;
COMMENT ON TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM IS
  'CEDARS prototype: claims withdrawn from CEDARS_PROTO_RAW_CLAIM (same shape + WITHDRAWN_AT), restorable';

-- P_CHANGES: {"NUMBER_OF_UNITS": 12, "CLIMATE_ZONE": "CZ12", ...}. Only the fields
-- below are accepted; anything else is ignored. P_ACTOR is the signed-in viewer.
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AMEND_CLAIM(
  P_CLAIM_ID VARCHAR, P_CHANGES VARIANT, P_REASON VARCHAR, P_ACTOR VARCHAR)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: amend one claim (quarter, units, CZ, building type, rebate, incentive to others), log, rebuild'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_n NUMBER DEFAULT 0;
  v_year NUMBER;
  v_units FLOAT;
  v_ratio FLOAT;
  v_scale VARCHAR;
  v_changed NUMBER DEFAULT 0;
  v_build VARIANT;
  v_at TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP();
  -- requested values (NULL = leave as is)
  v_q VARCHAR DEFAULT P_CHANGES:CLAIM_YEAR_QUARTER::VARCHAR;
  v_cz VARCHAR DEFAULT P_CHANGES:CLIMATE_ZONE::VARCHAR;
  v_bt VARCHAR DEFAULT P_CHANGES:BUILDING_TYPE::VARCHAR;
  v_units_s VARCHAR DEFAULT P_CHANGES:NUMBER_OF_UNITS::VARCHAR;
  v_reb_s VARCHAR DEFAULT P_CHANGES:END_USER_REBATE::VARCHAR;
  v_ito_s VARCHAR DEFAULT P_CHANGES:INCENTIVE_TO_OTHERS::VARCHAR;
  v_new_units FLOAT;
  v_reb FLOAT;
  v_ito FLOAT;
BEGIN
  SELECT COUNT(*), ANY_VALUE(YEAR), ANY_VALUE(NUMBER_OF_UNITS)
    INTO :v_n, :v_year, :v_units
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  IF (v_n = 0) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'No loaded claim ' || :P_CLAIM_ID);
  END IF;

  -- validate before touching anything
  IF (v_q IS NOT NULL AND NOT RLIKE(v_q, v_year || 'Q[1-4]')) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'Quarter must be in ' || :v_year || ', e.g. ' || :v_year || 'Q3');
  END IF;
  v_new_units := TRY_TO_DOUBLE(v_units_s);
  IF (v_units_s IS NOT NULL AND (v_new_units IS NULL OR v_new_units <= 0)) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'Number of units must be greater than 0');
  END IF;
  v_reb := TRY_TO_DOUBLE(v_reb_s);
  v_ito := TRY_TO_DOUBLE(v_ito_s);
  IF ((v_reb_s IS NOT NULL AND v_reb IS NULL) OR (v_ito_s IS NOT NULL AND v_ito IS NULL)) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'Incentives must be numbers');
  END IF;

  BEGIN TRANSACTION;
  -- one event per field that actually changes
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM_EVENT
    (AT, CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, ACTION, FIELD, FROM_VALUE, TO_VALUE, REASON, ACTOR)
  SELECT :v_at, r.CLAIM_ID, r.BATCH_ID, r.PA, r.PROGRAM_ID, 'AMEND',
         c.value:f::VARCHAR, c.value:o::VARCHAR, c.value:n::VARCHAR, :P_REASON, :P_ACTOR
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM r,
         LATERAL FLATTEN(INPUT => ARRAY_CONSTRUCT(
           OBJECT_CONSTRUCT('f', 'CLAIM_YEAR_QUARTER', 'o', r.CLAIM_YEAR_QUARTER, 'n', :v_q),
           OBJECT_CONSTRUCT('f', 'NUMBER_OF_UNITS', 'o', TO_VARCHAR(r.NUMBER_OF_UNITS), 'n', TO_VARCHAR(:v_new_units)),
           OBJECT_CONSTRUCT('f', 'CLIMATE_ZONE', 'o', r.CLIMATE_ZONE, 'n', :v_cz),
           OBJECT_CONSTRUCT('f', 'BUILDING_TYPE', 'o', r.BUILDING_TYPE, 'n', :v_bt),
           OBJECT_CONSTRUCT('f', 'END_USER_REBATE', 'o', TO_VARCHAR(r.END_USER_REBATE), 'n', TO_VARCHAR(:v_reb)),
           OBJECT_CONSTRUCT('f', 'INCENTIVE_TO_OTHERS', 'o', TO_VARCHAR(r.INCENTIVE_TO_OTHERS), 'n', TO_VARCHAR(:v_ito)))) c
   WHERE r.CLAIM_ID = :P_CLAIM_ID AND c.value:n IS NOT NULL
     AND c.value:n::VARCHAR IS DISTINCT FROM c.value:o::VARCHAR;
  v_changed := SQLROWCOUNT;
  IF (v_changed = 0) THEN
    ROLLBACK;
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'Nothing changed');
  END IF;

  -- units first: scale every quantity total (savings, emissions, benefits, measure,
  -- incentive and CE costs) in proportion
  IF (v_new_units IS NOT NULL AND v_units IS NOT NULL AND v_units <> 0 AND v_new_units <> v_units) THEN
    v_ratio := v_new_units / v_units;
    SELECT LISTAGG(COLUMN_NAME || ' = ' || COLUMN_NAME || ' * ' || TO_VARCHAR(:v_ratio), ', ')
      INTO :v_scale
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME = 'CEDARS_PROTO_RAW_CLAIM' AND DATA_TYPE = 'FLOAT'
       AND NOT RLIKE(COLUMN_NAME, '^(UNIT_|NTGR_|LEVELIZED_|WEIGHTED_|REALIZATION_RATE|INSTALLATION_RATE).*')
       AND COLUMN_NAME NOT IN ('EUL_YEARS', 'RUL_YEARS', 'TRC', 'PAC', 'TRC_NO_ADMIN', 'PAC_NO_ADMIN', 'RIM',
                               'MEASURE_INFLATION', 'PARTIAL_PAYMENT_PERCENT', 'BUDGET', 'MISC_COSTS_DESCRIPTION');
    EXECUTE IMMEDIATE 'UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM SET ' || :v_scale ||
                      ' WHERE CLAIM_ID = ?' USING (P_CLAIM_ID);
  END IF;

  -- then descriptive fields and incentives entered as amounts (PAC cost moves with the incentive paid)
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
     SET CLAIM_YEAR_QUARTER = COALESCE(:v_q, CLAIM_YEAR_QUARTER),
         CLIMATE_ZONE = COALESCE(:v_cz, CLIMATE_ZONE),
         BUILDING_TYPE = COALESCE(:v_bt, BUILDING_TYPE),
         PAC_COST = COALESCE(PAC_COST, 0)
           + COALESCE(:v_reb - COALESCE(END_USER_REBATE, 0), 0)
           + COALESCE(:v_ito - COALESCE(INCENTIVE_TO_OTHERS, 0), 0),
         END_USER_REBATE = COALESCE(:v_reb, END_USER_REBATE),
         INCENTIVE_TO_OTHERS = COALESCE(:v_ito, INCENTIVE_TO_OTHERS)
   WHERE CLAIM_ID = :P_CLAIM_ID;
  COMMIT;

  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'claim', :P_CLAIM_ID, 'fields', :v_changed, 'build', :v_build);
EXCEPTION
  WHEN OTHER THEN
    ROLLBACK;
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', SQLERRM, 'code', SQLCODE);
END;
$$;

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAW_CLAIM(
  P_CLAIM_ID VARCHAR, P_REASON VARCHAR, P_ACTOR VARCHAR)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: move one claim from raw to withdrawn, log, rebuild'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_n NUMBER DEFAULT 0;
  v_build VARIANT;
BEGIN
  SELECT COUNT(*) INTO :v_n FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  IF (v_n = 0) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'No loaded claim ' || :P_CLAIM_ID);
  END IF;
  BEGIN TRANSACTION;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM
    SELECT *, CURRENT_TIMESTAMP() FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM_EVENT
    (AT, CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, ACTION, FIELD, FROM_VALUE, TO_VALUE, REASON, ACTOR)
    SELECT CURRENT_TIMESTAMP(), CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, 'WITHDRAW', NULL, NULL, NULL, :P_REASON, :P_ACTOR
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  COMMIT;
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'claim', :P_CLAIM_ID, 'build', :v_build);
EXCEPTION
  WHEN OTHER THEN
    ROLLBACK;
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', SQLERRM, 'code', SQLCODE);
END;
$$;

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RESTORE_CLAIM(
  P_CLAIM_ID VARCHAR, P_REASON VARCHAR, P_ACTOR VARCHAR)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: put a withdrawn claim back into raw, log, rebuild'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_n NUMBER DEFAULT 0;
  v_build VARIANT;
BEGIN
  SELECT COUNT(*) INTO :v_n FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  IF (v_n = 0) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'No withdrawn claim ' || :P_CLAIM_ID);
  END IF;
  BEGIN TRANSACTION;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
    SELECT * EXCLUDE (WITHDRAWN_AT) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM_EVENT
    (AT, CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, ACTION, FIELD, FROM_VALUE, TO_VALUE, REASON, ACTOR)
    SELECT CURRENT_TIMESTAMP(), CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, 'RESTORE', NULL, NULL, NULL, :P_REASON, :P_ACTOR
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_WITHDRAWN_CLAIM WHERE CLAIM_ID = :P_CLAIM_ID;
  COMMIT;
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'claim', :P_CLAIM_ID, 'build', :v_build);
EXCEPTION
  WHEN OTHER THEN
    ROLLBACK;
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', SQLERRM, 'code', SQLCODE);
END;
$$;

-- ---------------------------------------------------------------- checks
SELECT CYCLE_VINTAGE, COUNT(*) AS PROGRAMS, ROUND(SUM(CYCLE_BUDGET) / 1e6, 1) AS BUDGET_M
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_PROGRAM_CYCLE GROUP BY 1 ORDER BY 1;
SELECT PA, PROGRAM_YEAR, COUNT(*) AS PROGRAMS, ROUND(SUM(BUDGET) / 1e6, 2) AS BUDGET_M
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_PROGRAM_PY GROUP BY 1, 2 ORDER BY 1, 2;
*
°ºçŸ c6b3d385a77d30eab975bf09d98fa99b
Œ%
$cedars_app/sql/04_business_plans.sql˘$-- ==========================================================================
-- 04 -- CEDARS prototype: business plan applications (2028-2035 cycle)
-- ==========================================================================
-- The Business plans page (app/business-plans) builds each PA's next
-- portfolio program by program. Nothing here projects claims: every measure
-- value is entered by the user (or, later, imported from eTRM once that API
-- is connected). Filed results stay blank until a PA's application appendix
-- is uploaded.
--
--   CEDARS_PROTO_BP_VERSION    append-only plan documents: one row per save,
--                              branch, filing, decision or saved CET run. The
--                              latest row per PA x cycle x version is current;
--                              the rest are the history.
--   CEDARS_PROTO_BP_UPLOAD     one row per uploaded application appendix
--   CEDARS_PROTO_BP_FILED      the uploaded values, long format, with
--                              provenance (file, sheet, row)
--   CEDARS_PROTO_BP_CURRENT    view: current row per PA x cycle x version
--   CEDARS_PROTO_BP_SEED       view: the programs a new draft starts from (the
--                              2024-2027 mid-cycle program table), with their
--                              filed 2024-2027 budget and TSB as reference
-- Idempotent.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_VERSION (
  PA            VARCHAR,
  CYCLE         VARCHAR,        -- '2028-2035'
  VERSION_KEY   VARCHAR,        -- 'main' = the application; 'b1', 'b2' ... = branches
  VERSION_NAME  VARCHAR,
  ACTION        VARCHAR,        -- CREATE | SAVE | BRANCH | PROMOTE | FILE | DECIDE | RUN | DELETE
  STATUS        VARCHAR,        -- application status after this row: Draft | Filed | Approved
  FILED_AT      DATE,
  DECIDED_AT    DATE,
  NOTE          VARCHAR,
  DOC           VARIANT,        -- programs, measures and costs as built (lib/bp-calc.ts PlanDoc)
  SUMMARY       VARIANT,        -- budget, TSB, TRC, PAC, net GWh per period at save time
  SAVED_BY      VARCHAR,
  SAVED_AT      TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: business plan drafts, append-only (latest row per PA x cycle x version is current)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_UPLOAD (
  UPLOAD_ID     VARCHAR,
  PA            VARCHAR,
  PA_AS_FILED   VARCHAR,
  CYCLE         VARCHAR,        -- reference years as filed, e.g. '2028-2035'
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  N_ROWS        NUMBER,
  NOTE          VARCHAR,
  UPLOADED_BY   VARCHAR,
  UPLOADED_AT   TIMESTAMP_LTZ,
  REMOVED_BY    VARCHAR,
  REMOVED_AT    TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: uploaded business plan application appendices (REMOVED_AT set = withdrawn)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_FILED (
  UPLOAD_ID     VARCHAR,
  PA            VARCHAR,
  CYCLE         VARCHAR,
  LEVEL         VARCHAR,        -- PA | SEGMENT | PROGRAM
  SEGMENT       VARCHAR,
  SECTOR        VARCHAR,
  PROGRAM_ID    VARCHAR,
  PROGRAM_NAME  VARCHAR,
  PROGRAM_YEAR  NUMBER(4, 0),
  METRIC        VARCHAR,        -- BUDGET | TSB | TRC | PAC | FY_NET_KWH | FY_NET_KW | FY_NET_THERM
  VALUE         FLOAT,
  SHEET         VARCHAR,
  SOURCE_ROW    NUMBER
) COMMENT = 'CEDARS prototype: business plan application values as filed, one value per PA x level x year x metric';

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_CURRENT
  COMMENT = 'CEDARS prototype: current business plan version per PA x cycle x version (deleted branches dropped)'
AS
SELECT *
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_VERSION
QUALIFY ROW_NUMBER() OVER (PARTITION BY PA, CYCLE, VERSION_KEY ORDER BY SAVED_AT DESC) = 1
    AND ACTION <> 'DELETE';

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_SEED
  COMMENT = 'CEDARS prototype: programs a new business plan draft starts from (2024-2027 MCAL program table)'
AS
SELECT PA, PROGRAM_ID,
       ANY_VALUE(PROGRAM_NAME) AS PROGRAM_NAME,
       ANY_VALUE(SECTOR) AS SECTOR,
       ANY_VALUE(SEGMENT) AS SEGMENT,
       ANY_VALUE(PROGRAM_TYPE) AS PROGRAM_TYPE,
       SUM(IFF(METRIC = 'BUDGET', VALUE, 0)) AS BUDGET_2024_2027,
       SUM(IFF(METRIC = 'TSB', VALUE, 0)) AS TSB_2024_2027,
       ANY_VALUE(SOURCE_FILE) AS SOURCE_FILE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'PROGRAM' AND VINTAGE = 'MCAL' AND PROGRAM_ID IS NOT NULL
 GROUP BY PA, PROGRAM_ID;
*
©éçŸ fb4f78ef1b7620c6bd3eadc311b59721
Ü5
cedars_app/sql/01_budget.sqlπ4-- ==========================================================================
-- 01 -- CEDARS prototype: budget filings
-- ==========================================================================
-- Budgets compiled from the PAs' filings in References/Budget filings (plus
-- the 2025 all-PA filing summary from the EE Ops workspace) by
-- etl/compile_budgets.py, which loads CEDARS_PROTO_BUDGET_FILING and
-- CEDARS_PROTO_BUDGET_SOURCE. Idempotent: run before the compile script.
--
-- VINTAGE
--   ANNUAL_FILING  CEDARS all-PA filing summary / statewide program filing (one PY)
--   TUAL           advice-letter appendix, TUAL vintage (T2 2.1 / 2.3, 2.1b / 2.3b, A1 "TUAL Filing")
--   MCAL           advice-letter appendix, mid-cycle update (T2 2.1a / 2.3a, A1 "Updated MCAL Forecasts")
--   BP_APP         business-plan application appendix (0 Validations, Tab 4 PA spending request)
-- LEVEL  PA | SECTOR | SEGMENT | PROGRAM
-- METRIC BUDGET | TSB | TSB_GOAL | TRC | PAC | OBF_LOAN_POOL | ED_OVERSIGHT | BUDGET_CAP
--
-- Budget = "Total Budget w/o OBF Loan Pool" (includes EM&V), the same basis as
-- the filing summary's Budget column.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE STAGE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW
  ENCRYPTION = (TYPE = 'SNOWFLAKE_SSE')
  DIRECTORY = (ENABLE = TRUE)
  COMMENT = 'CEDARS prototype: raw uploads (budget/, claims/) kept for provenance';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_SOURCE (
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  FAMILY        VARCHAR,   -- ANNUAL_FILING_CSV | STATEWIDE_CSV | AL_APPENDIX | AL_PROGRAM_TABLE | BP_APPENDIX | OTHER
  PA            VARCHAR,
  STATUS        VARCHAR,   -- USED | DUPLICATE | EXCLUDED_TEST_TEMPLATE | EXCLUDED_NOTE | EXCLUDED_UNRECOGNIZED
  DUPLICATE_OF  VARCHAR,
  N_ROWS        NUMBER,
  STAGE_PATH    VARCHAR,
  NOTE          VARCHAR,
  LOADED_AT     TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: every budget file seen by the compile, what it is and whether it was used';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING (
  PA            VARCHAR,
  PROGRAM_YEAR  NUMBER(4, 0),   -- NULL for multi-year values (PERIOD)
  PERIOD        VARCHAR,        -- '2026' or '2024-2027'
  VINTAGE       VARCHAR,
  LEVEL         VARCHAR,
  SECTOR        VARCHAR,
  SEGMENT       VARCHAR,
  PROGRAM_ID    VARCHAR,
  PROGRAM_NAME  VARCHAR,
  PROGRAM_TYPE  VARCHAR,
  TARGET_EXEMPT BOOLEAN,
  METRIC        VARCHAR,
  VALUE         FLOAT,
  COLUMN_LABEL  VARCHAR,        -- header as filed, e.g. 'PY 2024-Actual'
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  SHEET         VARCHAR,
  SOURCE_ROW    NUMBER,
  LOADED_AT     TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: budget filings, long format, one value per PA x year x level x metric with provenance';

-- One budget per PA x program year: the annual filing summary, else (2026 on)
-- the mid-cycle update, else the TUAL, else the business-plan application.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY
  COMMENT = 'CEDARS prototype: one budget and TSB goal per PA x program year (ANNUAL_FILING > MCAL > TUAL > BP_APP)'
AS
WITH pa_budget AS (
  SELECT PA, PROGRAM_YEAR, VINTAGE, VALUE, SOURCE_FILE,
         CASE VINTAGE WHEN 'ANNUAL_FILING' THEN 1 WHEN 'MCAL' THEN 2 WHEN 'TUAL' THEN 3 WHEN 'BP_APP' THEN 4 END AS RANK_
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
   WHERE LEVEL = 'PA' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
     AND NOT (VINTAGE = 'MCAL' AND COLUMN_LABEL ILIKE '%actual%')
  QUALIFY ROW_NUMBER() OVER (PARTITION BY PA, PROGRAM_YEAR ORDER BY RANK_, VALUE DESC) = 1
)
SELECT b.PA, b.PROGRAM_YEAR, b.VALUE AS BUDGET, b.VINTAGE AS BUDGET_VINTAGE, b.SOURCE_FILE AS BUDGET_SOURCE,
       g.TSB_GOAL
  FROM pa_budget b
  LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CDB_TSB_GOAL g
    ON g.PA = b.PA AND g.CLAIM_YEAR = b.PROGRAM_YEAR;

-- Budget by segment per PA x year: TUAL for 2024-2025 (equals the filed
-- budgets), MCAL from 2026. Segments include EM&V, as filed.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY_SEGMENT
  COMMENT = 'CEDARS prototype: budget by portfolio segment per PA x program year (TUAL to 2025, MCAL from 2026)'
AS
SELECT PA, PROGRAM_YEAR, SEGMENT, VALUE AS BUDGET, VINTAGE AS BUDGET_VINTAGE, SOURCE_FILE AS BUDGET_SOURCE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'SEGMENT' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
   AND ((PROGRAM_YEAR <= 2025 AND VINTAGE = 'TUAL') OR (PROGRAM_YEAR >= 2026 AND VINTAGE = 'MCAL'));

-- Budget by sector per PA x year: the annual filing summaries (2024, 2025).
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY_SECTOR
  COMMENT = 'CEDARS prototype: budget by primary sector per PA x program year (annual filing summaries)'
AS
SELECT PA, PROGRAM_YEAR, SECTOR, VALUE AS BUDGET, SOURCE_FILE AS BUDGET_SOURCE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'SECTOR' AND METRIC = 'BUDGET' AND VINTAGE = 'ANNUAL_FILING';

-- Reconciliation: each PA x year budget in every vintage against the annual
-- filing (2024-2025) or the TUAL (2026 on), within $1 = MATCH, 1 % = CLOSE.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_CHECK
  COMMENT = 'CEDARS prototype: PA x year budget per vintage vs the reference vintage (MATCH / CLOSE / DIFF / ONLY)'
AS
WITH v AS (
  SELECT PA, PROGRAM_YEAR, VINTAGE, IFF(COLUMN_LABEL ILIKE '%actual%', 'MCAL_ACTUAL', VINTAGE) AS SERIES,
         MAX(VALUE) AS BUDGET, ANY_VALUE(SOURCE_FILE) AS SOURCE_FILE
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
   WHERE LEVEL = 'PA' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
   GROUP BY 1, 2, 3, 4
), ref AS (
  SELECT PA, PROGRAM_YEAR, BUDGET AS REF_BUDGET, SERIES AS REF_SERIES
    FROM v
   WHERE SERIES = IFF(PROGRAM_YEAR <= 2025, 'ANNUAL_FILING', 'TUAL')
)
SELECT v.PA, v.PROGRAM_YEAR, v.SERIES, v.BUDGET, r.REF_SERIES, r.REF_BUDGET,
       v.BUDGET - r.REF_BUDGET AS DIFF,
       CASE WHEN r.REF_BUDGET IS NULL THEN 'ONLY'
            WHEN v.SERIES = r.REF_SERIES THEN 'REFERENCE'
            WHEN ABS(v.BUDGET - r.REF_BUDGET) <= 1 THEN 'MATCH'
            WHEN ABS(v.BUDGET - r.REF_BUDGET) <= 0.01 * ABS(r.REF_BUDGET) THEN 'CLOSE'
            WHEN v.SERIES = 'MCAL_ACTUAL' THEN 'ACTUAL_VS_FILED'
            ELSE 'DIFF' END AS STATUS,
       v.SOURCE_FILE
  FROM v LEFT JOIN ref r ON r.PA = v.PA AND r.PROGRAM_YEAR = v.PROGRAM_YEAR;
*
∫ÇçŸ 7e880d19c1aeffe340a71e7003b837c4
•v
cedars_app/sql/03_build.sqlŸu-- ==========================================================================
-- 03 -- CEDARS prototype: the build, batch load / rollback, checks
-- ==========================================================================
-- CEDARS_PROTO_BUILD() rebuilds everything the app reads from the loaded raw
-- claims (CEDARS_PROTO_RAW_CLAIM):
--   CEDARS_PROTO_CLAIM   one row per claim: standardized metrics (the EE Ops
--                        CEDARS ETL step 1 definitions), C&S / ESA flags,
--                        measure group (EE Ops measure-group rules, read only)
--   CEDARS_PROTO_CUBE    claims summed by year x quarter x PA x program x
--                        sector x segment x measure, with a site sketch (HLL)
--                        so distinct sites combine across any grouping
--   CEDARS_PROTO_CHECK   PA x year totals vs the filed quarterly claim
--                        summaries (DATA_CLEAN_CEDARS_QUARTERLY_CLAIMS)
-- CEDARS_PROTO_LOAD_BATCH(id) moves a held batch into raw and rebuilds;
-- CEDARS_PROTO_ROLLBACK_BATCH(id) moves it back and rebuilds.
--
-- Metric definitions (as EE Ops 03-12):
--   EXPENDITURE  weighted program cost + end-user rebate + incentive to others
--                + DI labor + DI materials (TOTAL_EXPENDITURE is empty before 2026)
--   INCENTIVES   end-user rebate + incentive to others + DI labor + DI materials
--   TSB, CE_BENEFITS (BENEFITS, else PAC_BENEFITS), TRC_COST, PAC_COST:
--                0 on EXCLUDE_FROM_CE rows, as the filed summaries do
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM (
  BATCH_ID VARCHAR, CLAIM_ID VARCHAR, PROGRAM_YEAR NUMBER(4, 0), QUARTER VARCHAR,
  PA VARCHAR, PROGRAM_ID VARCHAR, PROGRAM_NAME VARCHAR, SECTOR VARCHAR, SEGMENT VARCHAR,
  IS_CS BOOLEAN, IS_ESA BOOLEAN, EXCLUDE_FROM_CE BOOLEAN, RESOURCE BOOLEAN,
  DELIVERY_TYPE VARCHAR, MEASURE_DESCRIPTION VARCHAR, MEASURE_GROUP VARCHAR, SITE_ID VARCHAR,
  NUM_UNITS FLOAT, TSB FLOAT, EXPENDITURE FLOAT, INCENTIVES FLOAT, ADMIN_COST FLOAT,
  CE_BENEFITS FLOAT, TRC_COST FLOAT, PAC_COST FLOAT,
  FY_NET_KWH FLOAT, FY_NET_KW FLOAT, FY_NET_THERM FLOAT, LC_NET_KWH FLOAT, LC_NET_THERM FLOAT,
  BILL_SAVINGS FLOAT, BUILT_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: one row per loaded claim, standardized metrics + measure group';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CUBE (
  PROGRAM_YEAR NUMBER(4, 0), QUARTER VARCHAR, PA VARCHAR, PROGRAM_ID VARCHAR, PROGRAM_NAME VARCHAR,
  SECTOR VARCHAR, SEGMENT VARCHAR, IS_CS BOOLEAN, MEASURE_GROUP VARCHAR, MEASURE_DESCRIPTION VARCHAR,
  N_CLAIMS NUMBER, NUM_UNITS FLOAT, TSB FLOAT, EXPENDITURE FLOAT, INCENTIVES FLOAT, ADMIN_COST FLOAT,
  CE_BENEFITS FLOAT, TRC_COST FLOAT, PAC_COST FLOAT, FY_NET_KWH FLOAT, FY_NET_KW FLOAT,
  FY_NET_THERM FLOAT, LC_NET_KWH FLOAT, LC_NET_THERM FLOAT, BILL_SAVINGS FLOAT,
  SITES_HLL OBJECT, BUILT_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: loaded claims summed by year x quarter x PA x program x sector x segment x measure; SITES_HLL = HLL_EXPORT of site IDs';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CHECK (
  PROGRAM_YEAR NUMBER(4, 0), PA VARCHAR, METRIC VARCHAR, BUILD_VALUE FLOAT, SOT_VALUE FLOAT,
  STATUS VARCHAR, NOTE VARCHAR, BUILT_AT TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: build vs filed quarterly claim summaries, per PA x year x metric';

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD()
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: raw claims -> CLAIM -> CUBE + CHECK'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_at TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP();
  v_claims NUMBER DEFAULT 0;
  v_cube NUMBER DEFAULT 0;
  v_off NUMBER DEFAULT 0;
  v_thru VARCHAR;
BEGIN
  -- ------------------------------------------------------------ claims
  INSERT OVERWRITE INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM
  WITH std AS (
    SELECT r.*,
           CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(r.PROGRAM_SEGMENT) AS SEG0,
           COALESCE(k1.NAME, r.USE_CATEGORY) AS CAT, COALESCE(k2.NAME, r.USE_SUBCATEGORY) AS SUB,
           COALESCE(k3.NAME, r.DELIVERY_TYPE) AS DELIV,
           HASH(COALESCE(k1.NAME, r.USE_CATEGORY), COALESCE(k2.NAME, r.USE_SUBCATEGORY),
                COALESCE(k3.NAME, r.DELIVERY_TYPE), r.TECHNOLOGY_GROUP, r.TECHNOLOGY_TYPE,
                r.MEASURE_DESCRIPTION, r.PROGRAM_GROUP) AS COMBO
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM r
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_CED_CODE k1 ON k1.KIND = 'CATEGORY' AND k1.CODE = UPPER(r.USE_CATEGORY)
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_CED_CODE k2 ON k2.KIND = 'SUBCATEGORY' AND k2.CODE = UPPER(r.USE_SUBCATEGORY)
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_CED_CODE k3 ON k3.KIND = 'DELIVERY' AND k3.CODE = UPPER(r.DELIVERY_TYPE)
  ),
  combo AS (
    SELECT COMBO, ANY_VALUE(CAT) AS CAT, ANY_VALUE(SUB) AS SUB, ANY_VALUE(DELIV) AS DELIV,
           ANY_VALUE(TECHNOLOGY_GROUP) AS TG, ANY_VALUE(TECHNOLOGY_TYPE) AS TT,
           ANY_VALUE(MEASURE_DESCRIPTION) AS DSC, ANY_VALUE(PROGRAM_GROUP) AS PG
      FROM std GROUP BY COMBO
  ),
  hit AS (
    SELECT k.COMBO, r.MEASURE_GROUP
      FROM combo k
      JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_CED_MEASURE_GROUP r
        ON CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_MG_HIT(r.PATTERN, r.ALSO_CATEGORY, r.NOT_DESCRIPTION,
           CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_MG_VALUE(r.MATCH_FIELD, k.PG, k.DELIV, k.CAT, k.SUB, k.TG, k.TT, k.DSC),
           k.CAT, k.DSC)
    QUALIFY ROW_NUMBER() OVER (PARTITION BY k.COMBO ORDER BY r.PRIORITY, r.RULE_ID) = 1
  )
  SELECT s.BATCH_ID, s.CLAIM_ID, s.YEAR, s.CLAIM_YEAR_QUARTER, s.PA,
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(s.PROGRAM_ID),
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(s.PROGRAM_NAME),
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(s.PRIMARY_SECTOR),
         IFF(s.SEG0 = 'Evaluation Measurement and Verification', 'EM&V', s.SEG0),
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_IS_CS(s.SEG0, h.MEASURE_GROUP),
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_IS_ESA(s.PROGRAM_NAME),
         COALESCE(s.EXCLUDE_FROM_CE_FLAG = 'True', FALSE), s.RESOURCE_FLAG = 'True',
         s.DELIV, CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(s.MEASURE_DESCRIPTION),
         COALESCE(h.MEASURE_GROUP, 'Unclassified'),
         CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_TXT(s.SITE_ID),
         s.NUMBER_OF_UNITS,
         IFF(s.EXCLUDE_FROM_CE_FLAG = 'True', 0, s.TOTAL_SYSTEM_BENEFIT),
         COALESCE(s.WEIGHTED_PROGRAM_COST, 0) + COALESCE(s.END_USER_REBATE, 0) + COALESCE(s.INCENTIVE_TO_OTHERS, 0)
           + COALESCE(s.DIRECT_INSTALL_LABOR, 0) + COALESCE(s.DIRECT_INSTALL_MATERIALS, 0),
         COALESCE(s.END_USER_REBATE, 0) + COALESCE(s.INCENTIVE_TO_OTHERS, 0)
           + COALESCE(s.DIRECT_INSTALL_LABOR, 0) + COALESCE(s.DIRECT_INSTALL_MATERIALS, 0),
         COALESCE(s.WEIGHTED_ADMIN_COSTS_OVERHEAD_AND_GA, 0) + COALESCE(s.WEIGHTED_ADMIN_COSTS_OTHER, 0),
         IFF(s.EXCLUDE_FROM_CE_FLAG = 'True', 0, COALESCE(s.BENEFITS, s.PAC_BENEFITS)),
         IFF(s.EXCLUDE_FROM_CE_FLAG = 'True', 0, s.TRC_COST),
         IFF(s.EXCLUDE_FROM_CE_FLAG = 'True', 0, s.PAC_COST),
         s.FIRST_YEAR_NET_KWH, s.FIRST_YEAR_NET_KW, s.FIRST_YEAR_NET_THERM,
         s.LIFECYCLE_NET_KWH, s.LIFECYCLE_NET_THERM,
         COALESCE(s.BILL_REDUCTION_ELECTRIC, 0) + COALESCE(s.BILL_REDUCTION_GAS, 0),
         :v_at
    FROM std s LEFT JOIN hit h ON h.COMBO = s.COMBO;

  SELECT COUNT(*), MAX(QUARTER) INTO :v_claims, :v_thru FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM;

  -- ------------------------------------------------------------ cube
  INSERT OVERWRITE INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CUBE
  WITH names AS (   -- one name per program: the latest filed
    SELECT PROGRAM_ID, PROGRAM_NAME FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM
    WHERE PROGRAM_NAME IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (PARTITION BY PROGRAM_ID ORDER BY QUARTER DESC, PROGRAM_NAME) = 1
  )
  SELECT c.PROGRAM_YEAR, c.QUARTER, c.PA, c.PROGRAM_ID, ANY_VALUE(n.PROGRAM_NAME), c.SECTOR, c.SEGMENT, c.IS_CS,
         c.MEASURE_GROUP, c.MEASURE_DESCRIPTION,
         COUNT(*), SUM(c.NUM_UNITS), SUM(c.TSB), SUM(c.EXPENDITURE), SUM(c.INCENTIVES), SUM(c.ADMIN_COST),
         SUM(c.CE_BENEFITS), SUM(c.TRC_COST), SUM(c.PAC_COST), SUM(c.FY_NET_KWH), SUM(c.FY_NET_KW),
         SUM(c.FY_NET_THERM), SUM(c.LC_NET_KWH), SUM(c.LC_NET_THERM), SUM(c.BILL_SAVINGS),
         HLL_EXPORT(HLL_ACCUMULATE(c.SITE_ID)), :v_at
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM c
    LEFT JOIN names n ON n.PROGRAM_ID = c.PROGRAM_ID
   GROUP BY c.PROGRAM_YEAR, c.QUARTER, c.PA, c.PROGRAM_ID, c.SECTOR, c.SEGMENT, c.IS_CS,
            c.MEASURE_GROUP, c.MEASURE_DESCRIPTION;

  SELECT COUNT(*) INTO :v_cube FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CUBE;

  -- ------------------------------------------------------------ checks
  -- Full years compare with the filed year; a partial year only when every
  -- quarter filed so far (the summary is year to date) is loaded.
  INSERT OVERWRITE INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CHECK
  WITH b AS (
    SELECT c.PROGRAM_YEAR, c.PA, ANY_VALUE(y.NQ) AS NQ, SUM(c.TSB) AS TSB, SUM(c.EXPENDITURE) AS EXPENDITURE,
           SUM(c.CE_BENEFITS) / NULLIF(SUM(c.TRC_COST), 0) AS TRC, SUM(c.CE_BENEFITS) / NULLIF(SUM(c.PAC_COST), 0) AS PAC
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM c
      JOIN (SELECT PROGRAM_YEAR, COUNT(DISTINCT QUARTER) AS NQ
              FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CLAIM GROUP BY 1) y ON y.PROGRAM_YEAR = c.PROGRAM_YEAR
     GROUP BY 1, 2
  ), fq AS (    -- quarters in the filed raw upload per year
    SELECT SOURCE_YEAR, COUNT(DISTINCT CLAIM_YEAR_QUARTER) AS NQ
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS GROUP BY 1
  ), s AS (
    SELECT q.SOURCE_YEAR AS PROGRAM_YEAR, p.PA, q.SOURCE_PERIOD,
           q.TOTAL_SYSTEM_BENEFIT::FLOAT AS TSB, q.TOTAL_EXPENDITURE::FLOAT AS EXPENDITURE, q.TRC, q.PAC
      FROM CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_CEDARS_QUARTERLY_CLAIMS q
      JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_REF_CED_PA p ON p.PA_NAME = q.PROGRAM_ADMINISTRATOR
     WHERE q.ROW_LEVEL = 'PA_TOTAL'
  ), m AS (
    SELECT b.PROGRAM_YEAR, b.PA, b.NQ, fq.NQ AS FNQ, s.SOURCE_PERIOD,
           x.VALUE:m::VARCHAR AS METRIC, x.VALUE:b::FLOAT AS BV, x.VALUE:s::FLOAT AS SV
      FROM b
      LEFT JOIN s ON s.PROGRAM_YEAR = b.PROGRAM_YEAR AND s.PA = b.PA
      LEFT JOIN fq ON fq.SOURCE_YEAR = b.PROGRAM_YEAR,
      LATERAL FLATTEN(INPUT => ARRAY_CONSTRUCT(
        OBJECT_CONSTRUCT('m', 'TSB', 'b', b.TSB, 's', s.TSB),
        OBJECT_CONSTRUCT('m', 'EXPENDITURE', 'b', b.EXPENDITURE, 's', s.EXPENDITURE),
        OBJECT_CONSTRUCT('m', 'TRC', 'b', b.TRC, 's', s.TRC),
        OBJECT_CONSTRUCT('m', 'PAC', 'b', b.PAC, 's', s.PAC))) x
  )
  SELECT PROGRAM_YEAR, PA, METRIC, BV, SV,
         IFF(NQ < FNQ, 'PARTIAL', CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CED_CHECK_STATUS(METRIC, BV, SV)),
         IFF(NQ < FNQ, NQ || ' of ' || FNQ || ' filed quarters loaded; compared with ' || SOURCE_PERIOD || ' once complete', SOURCE_PERIOD),
         :v_at
    FROM m;

  SELECT COUNT(*) INTO :v_off FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CHECK WHERE STATUS IN ('OFF', 'NO_STEP');

  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
  SELECT :v_at, NULL, 'BUILD', :v_claims, CURRENT_USER(),
         OBJECT_CONSTRUCT('cube_rows', :v_cube, 'checks_off', :v_off, 'data_thru', :v_thru);

  RETURN OBJECT_CONSTRUCT('claims', :v_claims, 'cube_rows', :v_cube, 'checks_off', :v_off, 'data_thru', :v_thru, 'built_at', :v_at);
END;
$$;

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_LOAD_BATCH(P_BATCH_ID VARCHAR)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: move a held claims batch into raw, then rebuild'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_n NUMBER DEFAULT 0;
  v_build VARIANT;
BEGIN
  SELECT COUNT(*) INTO :v_n FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  IF (v_n = 0) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'No held rows for batch ' || :P_BATCH_ID);
  END IF;
  BEGIN TRANSACTION;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
    SELECT * FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM SET LOADED_AT = CURRENT_TIMESTAMP() WHERE BATCH_ID = :P_BATCH_ID;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
     SET STATUS = 'LOADED', LOADED_AT = CURRENT_TIMESTAMP(), UPDATED_AT = CURRENT_TIMESTAMP()
   WHERE BATCH_ID = :P_BATCH_ID;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
    SELECT CURRENT_TIMESTAMP(), :P_BATCH_ID, 'LOAD', :v_n, CURRENT_USER(), NULL;
  COMMIT;
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'batch', :P_BATCH_ID, 'rows', :v_n, 'build', :v_build);
END;
$$;

CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_ROLLBACK_BATCH(P_BATCH_ID VARCHAR)
  RETURNS VARIANT
  LANGUAGE SQL
  COMMENT = 'CEDARS prototype: move a loaded claims batch back to held, then rebuild'
  EXECUTE AS CALLER
AS
$$
DECLARE
  v_n NUMBER DEFAULT 0;
  v_build VARIANT;
BEGIN
  SELECT COUNT(*) INTO :v_n FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  IF (v_n = 0) THEN
    RETURN OBJECT_CONSTRUCT('ok', FALSE, 'error', 'No loaded rows for batch ' || :P_BATCH_ID);
  END IF;
  BEGIN TRANSACTION;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM
    SELECT * FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM SET LOADED_AT = NULL WHERE BATCH_ID = :P_BATCH_ID;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH
     SET STATUS = 'HELD', LOADED_AT = NULL, HELD_AT = CURRENT_TIMESTAMP(), UPDATED_AT = CURRENT_TIMESTAMP()
   WHERE BATCH_ID = :P_BATCH_ID;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BATCH_EVENT (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
    SELECT CURRENT_TIMESTAMP(), :P_BATCH_ID, 'ROLLBACK', :v_n, CURRENT_USER(), NULL;
  COMMIT;
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;
  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'batch', :P_BATCH_ID, 'rows', :v_n, 'build', :v_build);
END;
$$;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD();
*
∫ÇçŸ f5443384a670813edde933ac1cd380fb
Ï
cedars_app/app.ymlßversion: 2
runtime: node

name: CEDARS_APP
schema: PUBLIC
database: USER$
query_warehouse: CPUC_ED_TITLE20_S_WH

# To change this after the first deploy, drop the app and deploy it again.
compute_resource: SERVERLESS

# Display metadata.
label: 'CEDARS Rebuilt'
description: 'Proof of concept of the California Energy Data and Reporting System on real CEDARS claims (PY2016‚Äì2026) and budget filings'
icon: public/icon.svg

# Serverless only: the path Snowflake checks to decide whether a new version is
# ready. Each check gives up after about 100 ms, so it points at
# app/status/route.ts, which answers without doing any work. Without it, Snowflake
# checks `/`, which fails once the home page waits on a query. Other compute
# ignores it.
health_check: /status

build:
  commands:
    - ['npm', 'run', 'build']
    # For standalone mode
    - ['cp', '-r', '.next/static', '.next/standalone/.next']
    - ['cp', '-r', 'public', '.next/standalone']
    # Standalone includes its own node_modules. Drop the root copy, the links into it
    # under .next/node_modules, and the build cache in .next/cache.
    - ['rm', '-rf', 'node_modules', '.next/node_modules', '.next/cache']

run:
  command: ['node', '.next/standalone/server.js']

# Secrets read via snowflake.secrets (lib/snowflake.ts) must be declared here so
# the SPCS runtime mounts them under /secrets/<name>/. Map a logical `name` to an
# existing Snowflake SECRET object. `secrets:` (and `environment_variables:`) are
# TOP-LEVEL keys ‚Äî siblings of install/run at column 0. Do NOT nest them under `run:`.
# Uncomment when the app uses secrets. See README ‚Üí Secrets.
# secrets:
#   - name: SOME_API_KEY
#     secret: DB.SCHEMA.API_KEY
#   - name: SOME_USER_PASS
#     secret: DB.SCHEMA.API_KEY_2
#
# environment_variables:
#   - name: LOG_LEVEL
#     value: "INFO"
,
ùãêŸ""74ecdf10100fb68b726ed0105c26ed4a"