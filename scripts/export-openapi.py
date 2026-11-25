#!/usr/bin/env python3
"""
Exports OpenAPI JSON schema from FastAPI application to packages/contracts/openapi.json
"""
import json
import os
import sys
from pathlib import Path

# Add services/ml-service to path
ml_service_dir = Path(__file__).resolve().parents[1] / "services" / "ml-service"
sys.path.insert(0, str(ml_service_dir))

from app.main import app

out_path = Path(__file__).resolve().parents[1] / "packages" / "contracts" / "openapi.json"
out_path.parent.mkdir(parents=True, exist_ok=True)

schema = app.openapi()
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(schema, f, indent=2)

print(f"Exported OpenAPI schema to {out_path}")
