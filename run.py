"""Run the fictional dashboard on loopback only; no service installation."""
import argparse
import os
from pathlib import Path

import uvicorn

from app.main import create_app


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qa", action="store_true", help="Use the separate synthetic QA database")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    database = root / ".local" / ("qa.db" if args.qa else "workflow.db")
    uvicorn.run(
        create_app(db_path=database),
        host="127.0.0.1",
        port=18743,
        proxy_headers=False,
        access_log=False,
        server_header=False,
        workers=1,
    )


if __name__ == "__main__":
    main()
