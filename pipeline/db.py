# Opens a connection to the derived database. Used by __main__.py.

import psycopg

from pipeline import config


# Connect with the settings from config.py.
def connect():
    optional = {}
    if config.DB_SSLROOTCERT:
        optional["sslrootcert"] = config.DB_SSLROOTCERT
    if config.STATEMENT_TIMEOUT_SECONDS:
        timeout = f"{config.STATEMENT_TIMEOUT_SECONDS}s"
        optional["options"] = f"-c statement_timeout={timeout}"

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
