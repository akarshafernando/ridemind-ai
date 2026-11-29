# Base OS: Debian 12 (Bookworm) via python:3.11-slim-bookworm
FROM python:3.11-slim-bookworm

RUN apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Check-Date=false update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY services/ml-service/pyproject.toml ./

RUN python3 -c "import tomllib, subprocess; deps = tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']; subprocess.check_call(['pip', 'install', '--no-cache-dir', '--retries', '10', '--timeout', '120', *deps])"

COPY services/ml-service/app ./app
COPY services/ml-service/ml ./ml
COPY data/seeds/synthetic_25k.csv ./data/seeds/synthetic_25k.csv

# Train the versioned artifact at image build time from the committed synthetic
# seed. No real TLC download is needed, and serving never trains at runtime.
RUN python3 -m ml.train --dataset data/seeds/synthetic_25k.csv --output-dir artifacts

RUN useradd --create-home --shell /bin/bash appuser \
    && chown -R appuser:appuser /app
USER appuser

ENV PYTHONUNBUFFERED=1
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
