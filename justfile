# justfile: every command for the pipeline (Python), the database (SQL), the backend and the frontend (Node), run from the repo root.

set windows-shell := ["cmd.exe", "/C"]

python := if os_family() == "windows" { "python" } else { "python3" }

# The derived database (same setting and default as pipeline/config.py); the SQL runs inside the local cockroachdb container.
database := env_var_or_default("ANALYTICS_DB_NAME", "gamearena_derived")
sql := "docker exec -i cockroachdb ./cockroach sql --insecure --format=table"
db := sql + " -d " + database

# List the commands
default:
    @just --list

# Create the derived database and its tables if missing (safe to run again); refuses the source database
setup:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{sql}} -e "CREATE DATABASE IF NOT EXISTS {{database}}"
    {{db}} < database/setup.sql

# Classify the sessions that are ready (ended and quiet, or inactive), once
run:
    {{python}} -m pipeline run --once

# Run the pipeline continuously (a round every ANALYTICS_WAIT_SECONDS) until Ctrl+C
live:
    {{python}} -m pipeline run

# Forget which sessions were classified, so the next run classifies every session again (after changing a rule)
reclassify:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{db}} -e "DELETE FROM processed_sessions WHERE true"

# Show how connections ended, uncategorized events, sessions waiting and the last rounds
status:
    {{python}} -m pipeline status

# Compare the derived tables with the raw telemetry (every missing / extra / wrong count must be 0)
check:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker(check_source=True)"
    {{db}} < database/check.sql

# How client connections ended, which errors ended them, problem patterns and rejoins
report:
    {{db}} < database/reports/report.sql

# Every client warn/error signature by category and when it happened
errors:
    {{db}} < database/reports/errors.sql

# Client connections per day: video or not, and the problem endings
trends:
    {{db}} < database/reports/trends.sql

# Unit tests for the pipeline rules and classification (no database needed)
test:
    {{python}} -m unittest discover -s pipeline/tests -t .

# Install the locked Node dependencies (backend + frontend)
install:
    npm ci

# Start the dashboard at http://127.0.0.1:3000
dev:
    npm run dev

# Recount every dashboard number from the raw telemetry and check it, drill-downs included
verify:
    npm run verify

# Type-check the backend and frontend
typecheck:
    npm run typecheck
