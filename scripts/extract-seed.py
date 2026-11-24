#!/usr/bin/env python3
"""
Step 0 Data Gate: NYC TLC Trip Data Coordinate Verification and Manhattan Seed Extraction.

Validates coordinate presence, applies Manhattan bounding box and sanity filters,
performs deterministic reservoir sampling (seed=42), and writes the curated seed CSV.
"""

import argparse
import csv
import random
import sys
from typing import Dict, List, Optional

# Manhattan bounding box and sanity filters
MIN_LAT = 40.7000
MAX_LAT = 40.8200
MIN_LON = -74.0200
MAX_LON = -73.9300
MIN_PASSENGERS = 1
MIN_FARE = 2.50
RANDOM_SEED = 42
TARGET_SAMPLE_SIZE = 25000

REQUIRED_COLS = [
    "tpep_pickup_datetime",
    "tpep_dropoff_datetime",
    "passenger_count",
    "trip_distance",
    "pickup_longitude",
    "pickup_latitude",
    "dropoff_longitude",
    "dropoff_latitude",
    "fare_amount",
]

FATAL_MISSING_COORDS_MSG = (
    "Fatal: Dataset lacks pickup_latitude/pickup_longitude coordinate columns. "
    "Verification failed; supply pre-July 2016 Yellow Taxi data."
)


def validate_header(header: List[str]) -> None:
    """Verify that required coordinate and attribute columns exist."""
    cleaned_header = [col.strip().lower() for col in header if col]
    if "pickup_latitude" not in cleaned_header or "pickup_longitude" not in cleaned_header:
        sys.stderr.write(FATAL_MISSING_COORDS_MSG + "\n")
        sys.exit(1)


def parse_and_filter_row(row: Dict[str, str]) -> Optional[Dict[str, str]]:
    """
    Validates and filters a single row.
    Returns the row dictionary if valid, None if it should be skipped/filtered out.
    """
    try:
        pickup_lat_val = row.get("pickup_latitude")
        pickup_lon_val = row.get("pickup_longitude")
        dropoff_lat_val = row.get("dropoff_latitude")
        dropoff_lon_val = row.get("dropoff_longitude")
        passengers_val = row.get("passenger_count")
        fare_val = row.get("fare_amount")

        if (
            pickup_lat_val is None
            or pickup_lon_val is None
            or dropoff_lat_val is None
            or dropoff_lon_val is None
            or passengers_val is None
            or fare_val is None
        ):
            return None

        pickup_lat = float(pickup_lat_val)
        pickup_lon = float(pickup_lon_val)
        dropoff_lat = float(dropoff_lat_val)
        dropoff_lon = float(dropoff_lon_val)
        passenger_count = int(float(passengers_val))
        fare_amount = float(fare_val)

        # Coordinate sanity: non-zero
        if (
            pickup_lat == 0.0
            or pickup_lon == 0.0
            or dropoff_lat == 0.0
            or dropoff_lon == 0.0
        ):
            return None

        # Manhattan bounding box check for pickup location
        if not (MIN_LAT <= pickup_lat <= MAX_LAT and MIN_LON <= pickup_lon <= MAX_LON):
            return None

        # Manhattan bounding box check for dropoff location
        if not (MIN_LAT <= dropoff_lat <= MAX_LAT and MIN_LON <= dropoff_lon <= MAX_LON):
            return None

        # Sanity thresholds
        if passenger_count < MIN_PASSENGERS:
            return None

        if fare_amount <= MIN_FARE:
            return None

        return row
    except (ValueError, TypeError):
        return None


def extract_sample(
    input_path: str,
    output_path: str,
    sample_size: int = TARGET_SAMPLE_SIZE,
    seed: int = RANDOM_SEED,
) -> int:
    """
    Streams CSV rows from input_path, filters for Manhattan bounding box,
    performs reservoir sampling, and writes sampled rows to output_path.
    """
    rng = random.Random(seed)
    reservoir: List[Dict[str, str]] = []
    seen_valid = 0
    header_fields: Optional[List[str]] = None

    with open(input_path, mode="r", newline="", encoding="utf-8", errors="replace") as f:
        reader = csv.reader(f)
        try:
            raw_header = next(reader)
        except StopIteration:
            sys.stderr.write("Error: Empty CSV file.\n")
            sys.exit(1)

        # Clean header column names
        header_fields = [h.strip() for h in raw_header]
        validate_header(header_fields)

        # Process rows line by line, handling truncated or malformed lines gracefully
        for row_parts in reader:
            if len(row_parts) != len(header_fields):
                # Truncated or malformed row: skip without crashing
                continue

            row_dict = dict(zip(header_fields, row_parts))
            valid_row = parse_and_filter_row(row_dict)
            if valid_row is None:
                continue

            seen_valid += 1
            if len(reservoir) < sample_size:
                reservoir.append(valid_row)
            else:
                j = rng.randint(0, seen_valid - 1)
                if j < sample_size:
                    reservoir[j] = valid_row

    if not reservoir:
        print(f"Warning: No valid rows passed filters from {input_path}")
    else:
        # Write output CSV
        with open(output_path, mode="w", newline="", encoding="utf-8") as out_f:
            writer = csv.DictWriter(out_f, fieldnames=header_fields)
            writer.writeheader()
            writer.writerows(reservoir)

        print(
            f"Successfully sampled {len(reservoir)} rows from {seen_valid} valid records. Output: {output_path}"
        )

    return len(reservoir)


def main():
    parser = argparse.ArgumentParser(
        description="Extract and verify NYC TLC Manhattan sample dataset."
    )
    parser.add_argument(
        "--input",
        dest="input_path",
        default="data/raw/yellow_tripdata_2015-01.csv",
        help="Path to raw NYC TLC yellow taxi CSV file (default: data/raw/yellow_tripdata_2015-01.csv)",
    )
    parser.add_argument(
        "--output",
        dest="output_path",
        default="data/seeds/tlc_manhattan_sample_25k.csv",
        help="Path to output sampled CSV file (default: data/seeds/tlc_manhattan_sample_25k.csv)",
    )
    parser.add_argument(
        "--sample-size",
        type=int,
        default=TARGET_SAMPLE_SIZE,
        help=f"Target reservoir sample size (default: {TARGET_SAMPLE_SIZE})",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=RANDOM_SEED,
        help=f"Random seed for deterministic sampling (default: {RANDOM_SEED})",
    )

    args = parser.parse_args()
    extract_sample(
        input_path=args.input_path,
        output_path=args.output_path,
        sample_size=args.sample_size,
        seed=args.seed,
    )


if __name__ == "__main__":
    main()
