-- upgrade_from_v15.sql: run ONCE on a derived database made by the version before connection_stats (RULES_VERSION 15,
-- table client_outcomes), before database/setup.sql and before any pipeline of this version starts. Stop every pipeline
-- and take a backup first (README, "Upgrading a database with history").
-- Keeps every row: it renames tables, columns and indexes and adds columns; it drops nothing. Columns this version no
-- longer writes (possible_rejoin_of, round_id of client_outcomes, os_version, browser_version) stay, unused and null for new rows.
-- One transaction: it applies completely or not at all. Run again, it stops at its first statement (client_outcomes is
-- gone) and changes nothing.
-- CockroachDB locks a table's schema by default; these changes need it unlocked (locked again at the end).
ALTER TABLE client_outcomes SET (schema_locked = false);
ALTER TABLE processed_sessions SET (schema_locked = false);
SET autocommit_before_ddl = false;   -- keep the schema changes below in the one transaction
BEGIN;

ALTER TABLE client_outcomes RENAME COLUMN ice_gathered_at TO ice_gathering_complete_at;
ALTER TABLE client_outcomes RENAME COLUMN video_at TO first_decode_at;
ALTER TABLE client_outcomes RENAME COLUMN reconnects TO reconnect_count;
ALTER INDEX client_outcomes@client_outcomes_session RENAME TO client_connection_summary_session;
ALTER INDEX client_outcomes@client_outcomes_dashboard RENAME TO client_connection_summary_dashboard;
ALTER TABLE client_outcomes RENAME CONSTRAINT client_outcomes_pkey TO client_connection_summary_pkey;
ALTER TABLE client_outcomes RENAME TO client_connection_summary;

ALTER TABLE processed_sessions RENAME COLUMN closed_by TO end_reason;
-- Every existing row was saved: picked up and saved now, the exact time is unknown. The default fills the existing rows
-- once; new rows get these from the pipeline.
ALTER TABLE processed_sessions ADD COLUMN picked_up_at TIMESTAMPTZ NULL DEFAULT now();
ALTER TABLE processed_sessions ADD COLUMN processed_at TIMESTAMPTZ NULL DEFAULT now();

COMMIT;

ALTER TABLE processed_sessions ALTER COLUMN picked_up_at DROP DEFAULT;
ALTER TABLE processed_sessions ALTER COLUMN processed_at DROP DEFAULT;
ALTER TABLE client_connection_summary SET (schema_locked = true);
ALTER TABLE processed_sessions SET (schema_locked = true);
