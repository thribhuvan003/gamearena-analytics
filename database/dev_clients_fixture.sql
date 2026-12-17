-- dev_clients_fixture.sql: LOCAL DOCKER ONLY. Never run it anywhere else.
-- The local raw data has host_sessions but no organizations table. This makes one with made-up names
-- ("Org A", "Org B", ... and "Gamearena Dev", an internal one) for the org_ids in the local host_sessions,
-- so /clients can be tried on a laptop. Real organizations come from the real table.
-- Run: docker exec -i cockroachdb ./cockroach sql --insecure < database/dev_clients_fixture.sql
-- Then: just setup, just run.

CREATE TABLE IF NOT EXISTS gamearena_source.public.third_party_organization (
    id UUID PRIMARY KEY,
    name STRING NOT NULL,
    description STRING NULL,
    logo_url STRING NULL,
    user_id UUID NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_active BOOL NOT NULL DEFAULT true,
    deleted_at TIMESTAMPTZ NULL
);

-- The organization with the fewest sessions is the internal one; the others are Org A, B, C... by size.
UPSERT INTO gamearena_source.public.third_party_organization (id, name)
SELECT org_id, CASE WHEN rank = count(*) OVER () THEN 'Gamearena Dev' ELSE 'Org ' || chr(64 + rank::INT) END
FROM (
    SELECT org_id, row_number() OVER (ORDER BY count(*) DESC, org_id) AS rank
    FROM gamearena_source.public.host_sessions
    WHERE org_id IS NOT NULL
    GROUP BY org_id
);
