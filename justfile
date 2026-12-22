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
    {{python}} -c "from pipeline import db, store; store.rename_old_columns(db.connect())"
    {{db}} < database/setup.sql

# Classify the sessions that are ready, once
run:
    {{python}} -m pipeline run --once

# Run the pipeline continuously until Ctrl+C
live:
    {{python}} -m pipeline run

# Check every session against its saved result and classify the changed ones
full:
    {{python}} -m pipeline run --full

# DELETES the derived tables (and client_outcomes, an old name), never the raw telemetry. Stop every pipeline first
reset:
    {{python}} -c "from pipeline.config import check_local_docker; check_local_docker()"
    {{db}} -e "DROP TABLE IF EXISTS client_events, client_connection_summary, client_outcomes, connection_stats, sessions, organizations, processed_sessions, pipeline_rounds"

# DELETES the derived tables, creates them again and classifies every session
rebuild: reset setup full

# Show the outcomes, the sessions that wait and the last rounds
status:
    {{python}} -m pipeline status

# Check the saved results against the raw telemetry; fails unless every missing, extra and wrong is 0
check:
    {{python}} -m pipeline check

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

# Start the dashboard at http://127.0.0.1:3000 (starts the database first, then just setup)
dev:
    npm run predev
    just setup
    npm run dev --ignore-scripts

# Check every dashboard number against its list and the raw telemetry
verify:
    npm run verify

# Type-check the backend and frontend
typecheck:
    npm run typecheck
