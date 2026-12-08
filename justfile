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

# Compare every session with what was saved and classify the changed ones (finds late events with old timestamps)
reconcile:
    {{python}} -m pipeline run --full

# Drop the pipeline's four tables in the derived database only (never the raw telemetry); run just setup after
reset:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{db}} -e "DROP TABLE IF EXISTS client_events, client_outcomes, processed_sessions, pipeline_rounds"

# Start over: drop the derived tables, create them again and classify every ready session
rebuild: reset setup reconcile

# Show the outcomes, errors no rule names yet, sessions waiting and the last rounds
status:
    {{python}} -m pipeline status

# Compare the derived tables with the raw telemetry (every missing / extra / wrong count must be 0)
check:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker(check_source=True)"
    {{db}} < database/check.sql

# The five outcomes, errors by family and error patterns
report:
    {{db}} < database/reports/report.sql

# Questions to look into: when failures come, errors by system, mixed errors, retries, bad days, missing data (only reads)
investigate:
    {{db}} < database/reports/investigate.sql

# Unit tests for the pipeline rules and classification (no database needed)
test:
    {{python}} -m unittest discover -s pipeline/tests -t .

# Run the whole pipeline on two new test databases, check the saved rows and delete them (needs the local container)
test-db:
    {{python}} -m unittest pipeline.tests.database_tests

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
