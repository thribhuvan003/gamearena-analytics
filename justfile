# Every command of the project. Run them from the repository root.

set windows-shell := ["cmd.exe", "/C"]

python := if os_family() == "windows" { "python" } else { "python3" }

# The derived database, as in pipeline/config.py. The SQL runs inside the local cockroachdb container.
database := env_var_or_default("ANALYTICS_DB_NAME", "gamearena_derived")
sql := "docker exec -i cockroachdb ./cockroach sql --insecure --format=table"
db := sql + " -d " + database

# List the commands
default:
    @just --list

# Create the derived database and its tables (safe to run again)
setup:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{sql}} -e "CREATE DATABASE IF NOT EXISTS {{database}}"
    {{db}} < database/setup.sql

# Classify the sessions that are ready, once
run:
    {{python}} -m pipeline run --once

# Run the pipeline continuously until Ctrl+C
live:
    {{python}} -m pipeline run

# Compare every session with its saved result and classify the changed ones
reconcile:
    {{python}} -m pipeline run --full

# DELETES the four derived tables, never the raw telemetry. Run just setup after it
reset:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{db}} -e "DROP TABLE IF EXISTS client_events, client_outcomes, processed_sessions, pipeline_rounds"

# DELETES the four derived tables, creates them again and classifies every session
rebuild: reset setup reconcile

# Show the outcomes, the sessions that wait and the last rounds
status:
    {{python}} -m pipeline status

# Check the saved results against the raw telemetry (every missing, extra and wrong must be 0)
check:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker(check_source=True)"
    {{db}} < database/check.sql

# Show the outcomes, errors by family and error patterns
report:
    {{db}} < database/reports/report.sql

# Show queries for looking into errors (only reads)
investigate:
    {{db}} < database/reports/investigate.sql

# Run the unit tests (no database needed)
test:
    {{python}} -m unittest discover -s pipeline/tests -t .

# Run the whole pipeline on new test databases and delete them
test-db:
    {{python}} -m unittest pipeline.tests.database_tests

# Install the Node dependencies
install:
    npm ci

# Start the dashboard at http://127.0.0.1:3000
dev:
    npm run dev

# Check every dashboard number against its list and the raw telemetry
verify:
    npm run verify

# Type-check the backend and frontend
typecheck:
    npm run typecheck
