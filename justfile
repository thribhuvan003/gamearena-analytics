# Run from the repository root. CockroachDB CLI connects to the local or configured cluster.
set windows-shell := ["cmd.exe", "/C"]

python := if os_family() == "windows" { "python" } else { "python3" }
cockroach := "\"" + env_var_or_default("COCKROACH_BIN", "cockroach") + "\""
host := env_var_or_default("DB_HOST", "127.0.0.1")
port := env_var_or_default("DB_PORT", "26257")
database := env_var_or_default("DB_NAME", "gamearena_derived")
sql_args := env_var_or_default("COCKROACH_SQL_ARGS", "--insecure")
sql := cockroach + " sql --host " + host + " --port " + port + " " + sql_args + " --format=table"
db := sql + " --database " + database

default:
    @just --list

setup:
    {{sql}} -e "CREATE DATABASE IF NOT EXISTS {{database}}"
    {{db}} < database/setup.sql

run:
    {{python}} -m pipeline run --once

live:
    {{python}} -m pipeline run

rebuild:
    {{python}} -m pipeline run --all

status:
    {{python}} -m pipeline status

check:
    {{db}} < database/check.sql

test:
    {{python}} -m unittest discover -s pipeline/tests -t .

install:
    npm ci

dev:
    npm run dev

verify:
    npm run verify

typecheck:
    npm run typecheck
