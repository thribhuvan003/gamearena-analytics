# db.py: the only place that opens a database connection. Used by pipeline/__main__.py.

import psycopg

from pipeline import config


def connect():                                               # Opens a connection to the derived database (TLS and query timeout from config). Called by run_command and status_command
    extra = {"sslrootcert": config.DB_SSLROOTCERT} if config.DB_SSLROOTCERT else {}
    if config.STATEMENT_TIMEOUT_SECONDS:
        extra["options"] = f"-c statement_timeout={config.STATEMENT_TIMEOUT_SECONDS}s"
    return psycopg.connect(
        host=config.DB_HOST,
        port=config.DB_PORT,
        dbname=config.DB_NAME,
        user=config.DB_USER,
        password=config.DB_PASSWORD,
        sslmode=config.DB_SSLMODE,
        connect_timeout=5,
        **extra,
    )
