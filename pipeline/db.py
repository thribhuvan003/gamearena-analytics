"""Opens the connection to the derived database."""

import psycopg

from pipeline import config


def connect():
    optional = {}
    if config.DB_SSLROOTCERT:
        optional["sslrootcert"] = config.DB_SSLROOTCERT
    if config.STATEMENT_TIMEOUT_SECONDS:
        optional["options"] = f"-c statement_timeout={config.STATEMENT_TIMEOUT_SECONDS}s"
    return psycopg.connect(
        host=config.DB_HOST,
        port=config.DB_PORT,
        dbname=config.DB_NAME,
        user=config.DB_USER,
        password=config.DB_PASSWORD,
        sslmode=config.DB_SSLMODE,
        connect_timeout=5,
        **optional,
    )
