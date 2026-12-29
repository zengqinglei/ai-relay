"""Run the production image and browser checks on an isolated Actions runner."""
import os
import runpy
import subprocess
import sys
from pathlib import Path

if os.getenv("GITHUB_ACTIONS") != "true":
    sys.exit("Requires an isolated Actions runner")


def main():
    smoke = runpy.run_path("scripts/relay-smoke.py")
    docker = smoke["docker"]
    docker("run", "-d", "--name", "relay-db", "-p", "127.0.0.1:15432:5432",
           "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:18-alpine")
    docker("run", "-d", "--name", "relay-redis", "-p", "127.0.0.1:16379:6379", "redis:7-alpine")
    smoke["wait_database"]()
    smoke["sql"]("CREATE ROLE relay_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE; CREATE DATABASE fresh", "postgres")
    options = {
        "ConnectionStrings__Redis": "127.0.0.1:16379,abortConnect=false",
        "OAuth__Issuer": "https://localhost:18443/",
        "Passkeys__Origins__0": "https://localhost:18443",
        "ModelPricing__RemoteUrl": "",
        "ModelPricing__LocalPath": "/data/contract-pricing.json",
    }
    smoke["migrate"]("--apply", overrides={**options, "ENCRYPTION_KEY": smoke["KEY"]})
    docker("run", "--rm", "-i", "-v", "relay-fresh:/data", "--entrypoint", "sh",
           smoke["IMAGE"], "-c", "cat > /data/contract-pricing.json",
           stdin=Path("contracts/proxy/prices.json").read_bytes())
    smoke["start"](smoke["IMAGE"], overrides=options)
    try:
        subprocess.run(["node", "scripts/production-browser.mjs"], check=True,
                       env={**os.environ, "TEST_ADMIN": smoke["PASSWORD"]})
    finally:
        smoke["stop"]()


try:
    main()
except Exception as error:
    sys.exit("Browser verification failed: " + type(error).__name__)
