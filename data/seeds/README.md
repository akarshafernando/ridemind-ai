# Seed Datasets

- `synthetic_25k.csv` — Generated synthetic test data (25,000 rows). Used by default (`SEED_CSV=data/seeds/synthetic_25k.csv`) so the Phase 0 pipeline can run end to end without external downloads. It is **not** real NYC TLC trip data.
- `tlc_manhattan_sample_25k.csv` — **Future-only.** This file is not committed and is not present in a fresh clone. The repository's `data/raw/yellow_tripdata_2015-01.csv` is a placeholder XML error response, not usable TLC data. Real-data extraction requires a separately downloaded, verified raw CSV:

```bash
# Prerequisite: download and verify a real pre-July-2016 Yellow Taxi CSV first.
python3 scripts/extract-seed.py --input data/raw/yellow_tripdata_2015-01.csv --output data/seeds/tlc_manhattan_sample_25k.csv
```

After that prerequisite is met, set `SEED_CSV=data/seeds/tlc_manhattan_sample_25k.csv` in `.env`. The default demo, walkthrough, and Phase 5 evidence use only `synthetic_25k.csv`.
