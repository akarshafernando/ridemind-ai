import csv
import os
import subprocess
import sys
import tempfile
from pathlib import Path
import pytest

FIXTURES_DIR = Path(__file__).parent / "fixtures"

HEADER = [
    "VendorID",
    "tpep_pickup_datetime",
    "tpep_dropoff_datetime",
    "passenger_count",
    "trip_distance",
    "pickup_longitude",
    "pickup_latitude",
    "RateCodeID",
    "store_and_fwd_flag",
    "dropoff_longitude",
    "dropoff_latitude",
    "payment_type",
    "fare_amount",
    "extra",
    "mta_tax",
    "tip_amount",
    "tolls_amount",
    "improvement_surcharge",
    "total_amount",
]

FATAL_SPEC_ERROR = "Fatal: Dataset lacks pickup_latitude/pickup_longitude coordinate columns. Verification failed; supply pre-July 2016 Yellow Taxi data."


def make_row(
    pickup_lat=40.7500,
    pickup_lon=-73.9800,
    dropoff_lat=40.7600,
    dropoff_lon=-73.9700,
    passenger_count=1,
    fare_amount=12.50,
    trip_distance=1.5,
):
    return [
        "1",
        "2015-01-15 10:00:00",
        "2015-01-15 10:15:00",
        str(passenger_count),
        str(trip_distance),
        str(pickup_lon),
        str(pickup_lat),
        "1",
        "N",
        str(dropoff_lon),
        str(dropoff_lat),
        "1",
        str(fare_amount),
        "0.5",
        "0.5",
        "2.0",
        "0.0",
        "0.3",
        str(fare_amount + 3.3),
    ]


@pytest.fixture(scope="session", autouse=True)
def create_fixture_files():
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)

    # 1. mixed_dataset.csv: 100 valid Manhattan rows + 50 out-of-bounds + 20 zero coords + 20 passenger_count 0 + 20 fare <= 2.50
    mixed_path = FIXTURES_DIR / "mixed_dataset.csv"
    with open(mixed_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(HEADER)
        # 100 valid rows inside Manhattan (lat: 40.70 to 40.82, lon: -74.02 to -73.93)
        for i in range(100):
            writer.writerow(make_row(pickup_lat=40.7100 + (i * 0.001), pickup_lon=-74.0000 + (i * 0.0005)))
        # 50 rows outside Manhattan bounding box (lat < 40.7000 or > 40.8200)
        for i in range(25):
            writer.writerow(make_row(pickup_lat=40.6500, pickup_lon=-73.9800))  # south of Manhattan
        for i in range(25):
            writer.writerow(make_row(pickup_lat=40.7500, pickup_lon=-73.8000))  # east of Manhattan (Queens)
        # 20 rows with zero coordinates
        for i in range(10):
            writer.writerow(make_row(pickup_lat=0.0, pickup_lon=0.0))
        for i in range(10):
            writer.writerow(make_row(dropoff_lat=0.0, dropoff_lon=0.0))
        # 20 rows with passenger_count == 0
        for i in range(20):
            writer.writerow(make_row(passenger_count=0))
        # 20 rows with fare_amount <= 2.50
        for i in range(10):
            writer.writerow(make_row(fare_amount=2.50))
        for i in range(10):
            writer.writerow(make_row(fare_amount=1.00))

    # 2. missing_coords.csv: post-2016 schema without pickup_latitude/pickup_longitude
    missing_path = FIXTURES_DIR / "missing_coords.csv"
    with open(missing_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow([
            "VendorID", "tpep_pickup_datetime", "tpep_dropoff_datetime",
            "passenger_count", "trip_distance", "RatecodeID", "PULocationID",
            "DOLocationID", "fare_amount"
        ])
        writer.writerow(["1", "2016-07-01 00:00:00", "2016-07-01 00:10:00", "1", "1.5", "1", "142", "236", "10.00"])

    # 3. truncated_line.csv: 10 valid rows followed by an incomplete last row (abrupt EOF)
    trunc_path = FIXTURES_DIR / "truncated_line.csv"
    with open(trunc_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(HEADER)
        for i in range(10):
            writer.writerow(make_row())
    # Append incomplete row without newline or full columns
    with open(trunc_path, "ab") as f:
        f.write(b"1,2015-01-15 10:00:00,2015-01-15 10:15:00,1,1.5,-73.98")


def test_missing_coordinates_exits_one_with_spec_message():
    """Verify that a CSV missing coordinate columns exits 1 with the exact spec message."""
    script_path = Path(__file__).parents[1] / "extract-seed.py"
    input_file = FIXTURES_DIR / "missing_coords.csv"

    proc = subprocess.run(
        [sys.executable, str(script_path), "--input", str(input_file), "--output", "/tmp/unused.csv"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 1
    assert FATAL_SPEC_ERROR in proc.stderr.strip()


def test_filters_out_of_bounds_zero_coords_passenger_count_and_fare():
    """Verify out-of-bounds coordinates, zero coordinates, passenger_count 0, and fare <= 2.50 are filtered out."""
    script_path = Path(__file__).parents[1] / "extract-seed.py"
    input_file = FIXTURES_DIR / "mixed_dataset.csv"

    with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as tmp_out:
        output_file = tmp_out.name

    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(script_path),
                "--input",
                str(input_file),
                "--output",
                output_file,
                "--sample-size",
                "500",
            ],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0

        # Read output and count rows
        with open(output_file, "r", encoding="utf-8") as f:
            reader = list(csv.reader(f))
            header = reader[0]
            rows = reader[1:]

        # In mixed_dataset.csv, exactly 100 valid rows were written; all 110 invalid rows must be excluded
        assert len(rows) == 100

        # Verify all extracted rows satisfy criteria
        lat_idx = header.index("pickup_latitude")
        lon_idx = header.index("pickup_longitude")
        pass_idx = header.index("passenger_count")
        fare_idx = header.index("fare_amount")

        for r in rows:
            lat = float(r[lat_idx])
            lon = float(r[lon_idx])
            passengers = int(float(r[pass_idx]))
            fare = float(r[fare_idx])

            assert 40.7000 <= lat <= 40.8200
            assert -74.0200 <= lon <= -73.9300
            assert lat != 0.0 and lon != 0.0
            assert passengers > 0
            assert fare > 2.50
    finally:
        if os.path.exists(output_file):
            os.remove(output_file)


def test_truncated_last_line_skipped_without_crashing():
    """Verify that a file with a truncated last line does not crash and processes the preceding valid rows."""
    script_path = Path(__file__).parents[1] / "extract-seed.py"
    input_file = FIXTURES_DIR / "truncated_line.csv"

    with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as tmp_out:
        output_file = tmp_out.name

    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(script_path),
                "--input",
                str(input_file),
                "--output",
                output_file,
            ],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0

        with open(output_file, "r", encoding="utf-8") as f:
            reader = list(csv.reader(f))
            rows = reader[1:]

        # Exactly the 10 valid lines before the truncated line
        assert len(rows) == 10
    finally:
        if os.path.exists(output_file):
            os.remove(output_file)


def test_custom_cli_args_and_deterministic_seed():
    """Verify --input, --output, --sample-size, --seed behavior and determinism."""
    script_path = Path(__file__).parents[1] / "extract-seed.py"
    input_file = FIXTURES_DIR / "mixed_dataset.csv"

    with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as tmp1, \
         tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as tmp2:
        out1 = tmp1.name
        out2 = tmp2.name

    try:
        # Sample 10 out of 100 with seed 42
        proc1 = subprocess.run(
            [sys.executable, str(script_path), "--input", str(input_file), "--output", out1, "--sample-size", "10", "--seed", "42"],
            capture_output=True,
            text=True,
        )
        assert proc1.returncode == 0

        proc2 = subprocess.run(
            [sys.executable, str(script_path), "--input", str(input_file), "--output", out2, "--sample-size", "10", "--seed", "42"],
            capture_output=True,
            text=True,
        )
        assert proc2.returncode == 0

        with open(out1, "r", encoding="utf-8") as f1, open(out2, "r", encoding="utf-8") as f2:
            content1 = f1.read()
            content2 = f2.read()

        assert content1 == content2
        assert len(content1.strip().split("\n")) == 11  # 1 header + 10 sampled rows
    finally:
        if os.path.exists(out1):
            os.remove(out1)
        if os.path.exists(out2):
            os.remove(out2)
