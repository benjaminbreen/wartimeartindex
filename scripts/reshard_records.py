#!/usr/bin/env python3
"""Split the record files into shards of 100 records (public/data/records/rNNN.json).

build_records.py now writes 100-record shards itself; this script converts an existing set of
larger shards without rebuilding the records from their sources.
"""

import json
from pathlib import Path

DIR = Path(__file__).resolve().parent.parent / "public" / "data" / "records"
SHARD = 100


def main():
    old = sorted(DIR.glob("r*.json"))
    records = []
    for f in old:
        records.extend(json.loads(f.read_text(encoding="utf-8")))
    for i, r in enumerate(records):
        assert r is None or r.get("idx", i) == i, f"record {i} out of order"
    for f in old:
        f.unlink()
    for s in range(0, len(records), SHARD):
        (DIR / f"r{s // SHARD:03d}.json").write_text(
            json.dumps(records[s : s + SHARD], ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
    print(f"{len(records)} records → {(len(records) + SHARD - 1) // SHARD} shards of {SHARD}")


if __name__ == "__main__":
    main()
