"""Tests for the synthetic-data fare training pipeline."""

import json
from pathlib import Path

import joblib
import pytest

from ml.features import FEATURE_NAMES, feature_values
from ml.train import DEFAULT_VERSION, default_dataset_path, train

REPO_ROOT = Path(__file__).resolve().parents[3]
DATASET = REPO_ROOT / "data" / "seeds" / "synthetic_25k.csv"


def test_dataset_exists_and_has_expected_size():
    assert DATASET.is_file(), f"missing committed seed: {DATASET}"
    with DATASET.open(encoding="utf-8") as handle:
        assert sum(1 for _ in handle) == 25_001  # header + 25,000 rows


def test_default_dataset_path_resolves_in_repo_layout():
    assert default_dataset_path().resolve() == DATASET.resolve()


def test_features_match_between_training_and_inference():
    from datetime import datetime, timezone

    utc = datetime(2015, 1, 20, 21, 30, tzinfo=timezone.utc)  # 16:30 NYC (EST)
    vector = feature_values(
        trip_distance_miles=2.5, passenger_count=1, pickup_datetime=utc
    )
    assert vector == [2.5, 1.0, 16.0, 1.0, 1.0]  # Tuesday 16:30 => peak
    assert len(FEATURE_NAMES) == len(vector)


def test_training_selects_a_model_beating_the_baseline(tmp_path: Path):
    metadata = train(DATASET, tmp_path, max_rows=6000)
    assert metadata["version"] == DEFAULT_VERSION
    assert metadata["is_stub"] is False
    assert metadata["dataset"] == "synthetic_25k.csv"
    assert metadata["row_count"] == 6000
    assert metadata["train_rows"] + metadata["test_rows"] == 6000
    assert metadata["split"]["type"] == "time_ordered"
    assert metadata["features"] == list(FEATURE_NAMES)
    assert len(metadata["dataset_sha256"]) == 64
    assert set(metadata["metrics"]) == {
        "baseline_mean",
        "linear_regression",
        "challenger_random_forest",
    }
    assert metadata["model_type"] != "baseline_mean"
    winner = metadata["metrics"][metadata["model_type"]]
    baseline = metadata["metrics"]["baseline_mean"]
    assert winner["mae"] < baseline["mae"]
    assert 0.0 < metadata["confidence_score"] < 1.0
    assert len(metadata["known_skew"]) >= 1

    active = json.loads((tmp_path / "active.json").read_text(encoding="utf-8"))
    assert active == metadata
    artifact = joblib.load(tmp_path / metadata["artifact"])
    assert artifact["features"] == list(FEATURE_NAMES)
    assert hasattr(artifact["model"], "predict")


def test_training_is_deterministic_apart_from_timestamp(tmp_path: Path):
    first = train(DATASET, tmp_path / "a", max_rows=4000)
    second = train(DATASET, tmp_path / "b", max_rows=4000)
    for metadata in (first, second):
        metadata.pop("trained_at")
    assert first == second


def test_training_rejects_bad_inputs(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        train(tmp_path / "missing.csv", tmp_path / "out")
    with pytest.raises(ValueError, match="test_fraction"):
        train(DATASET, tmp_path / "out", test_fraction=0.0)

    broken = tmp_path / "broken.csv"
    broken.write_text("fare_amount\n1.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="missing required columns"):
        train(broken, tmp_path / "out")
