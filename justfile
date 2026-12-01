# justfile: every command for the pipeline (Python), the database (SQL), the backend and the frontend (Node), run from the repo root.

set windows-shell := ["cmd.exe", "/C"]

python := if os_family() == "windows" { "python" } else { "python3" }

sql := "docker exec -i cockroachdb ./cockroach sql --insecure --format=table"
db := sql + " -d gamearena_derived"

# List the commands
default:
    @just --list

# Create the derived database and its tables if missing (safe to run again)
setup:
    {{sql}} -e "CREATE DATABASE IF NOT EXISTS gamearena_derived"
    {{db}} < database/setup.sql

# Process sessions with new events once
run:
    {{python}} -m pipeline run --once

# Run the pipeline continuously (a round every WAIT_SECONDS) until Ctrl+C
live:
    {{python}} -m pipeline run

# Process every session again
rebuild:
    {{python}} -m pipeline run --all

# Show table counts and the last runs
status:
    {{python}} -m pipeline status

# Compare the derived tables with the raw telemetry (every missing / wrong count must be 0)
check:
    {{db}} < database/check.sql

# Unit tests for the pipeline rules (no database needed)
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
