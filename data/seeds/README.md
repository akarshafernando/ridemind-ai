# Seed Datasets

- `synthetic_25k.csv` — Generated synthetic test data (25,000 rows). Used by default (`SEED_CSV=data/seeds/synthetic_25k.csv`) so the Phase 0 pipeline can run end to end without external downloads. It is **not** real NYC TLC trip data.
- `tlc_manhattan_sample_25k.csv` — Real NYC TLC Manhattan sample produced by `scripts/extract-seed.py` once the raw dataset (`data/raw/yellow_tripdata_2015-01.csv`) is downloaded:

```bash
python3 scripts/extract-seed.py --input data/raw/yellow_tripdata_2015-01.csv --output data/seeds/tlc_manhattan_sample_25k.csv
```

To seed from the real extracted CSV instead of the synthetic default, set `SEED_CSV=data/seeds/tlc_manhattan_sample_25k.csv` in `.env`.
