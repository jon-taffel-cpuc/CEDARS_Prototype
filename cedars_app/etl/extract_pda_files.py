"""Copy the PDA study files from the @PDA_STAGE zips onto @CEDARS_PROTO_EVAL_FILES.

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
    """The member's real name: zips without the UTF-8 flag decode as cp437, which garbles ™ and ’."""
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
