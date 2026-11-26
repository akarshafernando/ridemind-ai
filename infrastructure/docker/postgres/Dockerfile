FROM postgis/postgis:16-3.4
RUN grep -rl 'apt.postgresql.org' /etc/apt | xargs sed -i 's#apt.postgresql.org#apt-archive.postgresql.org#g' \
 && apt-get update
RUN for i in 1 2 3 4 5 6; do \
      apt-get install -y --no-install-recommends \
        -o Acquire::Retries=5 -o Acquire::http::Timeout=120 -o Acquire::https::Timeout=120 \
        postgresql-16-pgvector && break; \
      echo "apt attempt $i failed, retrying in 10s"; sleep 10; \
    done \
 && dpkg -s postgresql-16-pgvector > /dev/null \
 && rm -rf /var/lib/apt/lists/*
