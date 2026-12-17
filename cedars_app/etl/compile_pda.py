"""Load the CPUC Public Document Area (PDA) index into the CEDARS_PROTO_EVAL_PDA_* tables.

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
PY_RE = re.compile(r"\bPY\s?(20\d{2}|19\d{2})(?:\s?(?:-|–|to|and|&)\s?(?:PY\s?)?(\d{2,4}))?", re.I)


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
