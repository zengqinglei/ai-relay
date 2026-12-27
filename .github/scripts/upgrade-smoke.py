"""Run only on the disposable GitHub Actions runner. Never forward raw application output."""

import base64
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from urllib.parse import urlsplit


OLD_IMAGE = "ghcr.io/zengqinglei/ai-relay:v1.13.2"
LEGACY_IMAGE = "ghcr.io/zengqinglei/ai-relay:v1.11.0"
NEW_IMAGE = "ai-relay:smoke"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def mask(value):
    require(value and "\r" not in value and "\n" not in value, "Invalid secret format")
    print("::add-mask::" + value.replace("%", "%25"), flush=True)
    return value


def run(*args, stdin=None, env=None):
    return subprocess.run(args, input=stdin, text=True, capture_output=True, env=env, timeout=180)


def request(path, data=None, headers=None):
    client = http.client.HTTPConnection("127.0.0.1", 18080, timeout=8)
    try:
        body = json.dumps(data) if data is not None else None
        client.request("POST" if body else "GET", path, body,
                       {"Content-Type": "application/json", "Accept": "application/json",
                        "User-Agent": "upgrade-smoke", **(headers or {})})
        response = client.getresponse()
        return response.status, response.headers, response.read()
    finally:
        client.close()


def wait_for_health():
    last_status = None
    for attempt in range(60):
        try:
            last_status = request("/api/health")[0]
            if last_status == 200:
                return
        except (OSError, http.client.HTTPException):
            pass
        if attempt % 5 == 4:
            restarts = run("docker", "inspect", "--format", "{{.RestartCount}}", "ai-relay")
            if restarts.returncode == 0 and int(restarts.stdout) >= 3:
                break
        time.sleep(2)
    logs = run("docker", "logs", "ai-relay")
    diagnostic = (logs.stdout + logs.stderr).lower()
    for category in ("npgsql", "invalidoperationexception", "authentication failed", "redis",
                     "argumentexception", "connection refused", "migration", "outofmemoryexception",
                     "exception", "application terminated", "now listening", "starting web application"):
        if category in diagnostic:
            print("Startup diagnostic:", category)
    raise SystemExit(f"Health check timed out (last HTTP status {last_status})")


def check_response(action, status):
    if 200 <= status < 300:
        return
    # Only emit known categories. Exception messages and request data may contain secrets.
    logs = run("docker", "logs", "--tail", "200", "ai-relay")
    diagnostic = (logs.stdout + logs.stderr).lower()
    for category in ("authentication failed", "unable to resolve service", "idistributedlock",
                     "invalidoperationexception", "nullable object", "argumentexception",
                     "nullreferenceexception", "notimplementedexception", "invalidcastexception",
                     "formatexception", "jsonexception", "cryptographicexception", "redisexception",
                     "redisconnectionexception", "dbupdateexception", "postgresexception",
                     "npgsqlexception", "mapster", "openiddict", "apikeyappservice.createasync",
                     "apikeydomainservice.createwithkeyasync", "apikeyauthenticationhandler",
                     "smartreverseproxymiddleware", "aesencryptionprovider"):
        if category in diagnostic:
            print("HTTP diagnostic:", category)
    raise SystemExit(f"{action} failed (HTTP {status})")


def create_key(password):
    status, headers, _ = request("/api/v1/auth/session-login",
                                 {"usernameOrEmail": "smokeadmin", "password": password})
    check_response("Session login", status)
    cookies = [item.split(";", 1)[0] for item in headers.get_all("Set-Cookie", [])]
    for cookie in cookies:
        mask(cookie.split("=", 1)[1])
    require(cookies, "No session cookie returned")
    secret = mask("sk-1" + secrets.token_hex(18))
    status, _, _ = request("/api/v1/api-keys", {"name": "upgrade", "customSecret": secret},
                           {"Cookie": "; ".join(cookies)})
    check_response("API key creation", status)
    return secret


def verify_proxy(secret):
    anonymous = request("/v1/models")[0]
    require(anonymous == 401, f"Anonymous model request returned HTTP {anonymous}")
    status, _, body = request("/v1/models", headers={"x-api-key": secret})
    check_response("Proxy authentication", status)
    require(status == 200 and isinstance(json.loads(body).get("data"), list), "Expected a model list response")


def verify_legacy_proxy(secret):
    # v1.11.0 predates /v1/models. Only an authenticated request can reach group selection.
    path = "/v1/chat/completions"
    payload = {"model": "smoke", "messages": [{"role": "user", "content": "test"}]}
    # The legacy policy also challenges anonymous requests through its cookie login.
    status, headers, _ = request(path, payload)
    require(status == 302 and urlsplit(headers.get("Location", "")).path == "/auth/login",
            f"Legacy anonymous request returned HTTP {status} without the expected login redirect")
    status, _, body = request(path, payload, {"x-api-key": secret})
    require(status == 403, f"Legacy proxy request returned HTTP {status}")
    require("未绑定任何资源池" in json.loads(body).get("detail", ""), "Legacy group check not reached")


def random_key():
    return mask(base64.b64encode(secrets.token_bytes(32)).decode())


def main():
    require(os.getenv("GITHUB_ACTIONS") == "true", "Requires a disposable Actions runner")
    template = Path("deploy/docker-compose.yml").read_text()
    # Retain the deployment connection options and service dependencies.
    template = re.sub(r"Password=[^;\n]+;", "Password=${SMOKE_DB};", template)
    template = re.sub(r"POSTGRES_PASSWORD: .*", "POSTGRES_PASSWORD: ${SMOKE_DB}", template)
    template = re.sub(r"DefaultAdmin__Username=.*", "DefaultAdmin__Username=smokeadmin", template)
    template = re.sub(r"DefaultAdmin__Password=.*", "DefaultAdmin__Password=${SMOKE_ADMIN}", template)
    template = re.sub(r"Jwt__SecretKey=.*", "Jwt__SecretKey=${SMOKE_JWT}", template)
    template = template.replace('"80:8080"', '"127.0.0.1:18080:8080"')
    template = template.replace("ghcr.io/zengqinglei/ai-relay:latest", "${SMOKE_IMAGE}")
    env = dict(os.environ, SMOKE_DB=mask(secrets.token_hex(24)),
               SMOKE_ADMIN=mask("Aa1!" + secrets.token_hex(14)), SMOKE_JWT=mask(secrets.token_hex(32)),
               SMOKE_IMAGE=NEW_IMAGE)
    env.pop("ENCRYPTION_KEY", None)
    env.pop("ENCRYPTION_PREVIOUS_KEY", None)
    env.pop("ENCRYPTION_INCLUDE_FALLBACK_KEY", None)

    def compose(*args, expected=0):
        config = template
        if env["SMOKE_IMAGE"] == LEGACY_IMAGE:
            config = re.sub(r"(?m)^ +[-] Encryption__.*$", "", config)
        result = run("docker", "compose", "-p", "upgrade-smoke", "-f", "-", *args, stdin=config, env=env)
        if expected == 0:
            require(result.returncode == 0, f"Compose {args[0]} failed ({result.returncode})")
        else:
            require(result.returncode != 0, f"Compose {args[0]} should have failed")
        return result

    def start():
        compose("up", "-d", "--pull", "missing")
        wait_for_health()

    def stop():
        compose("rm", "-s", "-f", "backend")

    def clean():
        compose("down", "--volumes", "--remove-orphans")

    def preflight(counts, expected=0):
        check = compose("run", "--rm", "--no-deps", "backend", "--check-encryption", expected=expected)
        require(check.returncode == expected and f"active {counts}" in check.stdout and
                "deleted current=0 previous=0 fallback=0 unavailable=0" in check.stdout,
                "Unexpected encryption preflight result")
        return check

    def verify_rotation(secret, version, option):
        start()
        verify_proxy(secret)
        print(f"PASS {version} upgrade authenticated the original API key", flush=True)
        stop()
        del env[option]
        preflight("current=1 previous=0 fallback=0 unavailable=0")
        start()
        verify_proxy(secret)
        print(f"PASS {version} restart with only the new key authenticated the original API key", flush=True)
        clean()

    missing = compose("config", "--quiet", expected=1)
    require("ENCRYPTION_KEY" in missing.stderr, "Missing encryption key not reported")
    print("PASS Compose requires ENCRYPTION_KEY", flush=True)
    env["ENCRYPTION_KEY"] = random_key()
    try:
        start()
        print("PASS Fresh deployment and /api/health", flush=True)
        clean()

        require(run("docker", "pull", OLD_IMAGE).returncode == 0, "Cannot pull v1.13.2")
        env["SMOKE_IMAGE"] = OLD_IMAGE
        previous = random_key()
        env["ENCRYPTION_KEY"] = previous
        start()
        secret = create_key(env["SMOKE_ADMIN"])
        verify_proxy(secret)
        print("PASS v1.13.2 created an API key and authenticated /v1/models", flush=True)
        stop()

        env["SMOKE_IMAGE"] = NEW_IMAGE
        env["ENCRYPTION_KEY"] = random_key()
        preflight("current=0 previous=0 fallback=0 unavailable=1", expected=1)
        start()
        logs = run("docker", "logs", "ai-relay")
        require("1 active API key rows failed encryption verification" in logs.stdout + logs.stderr,
                "Missing incompatible key startup error")
        print("PASS Missing PreviousKey was reported without blocking startup", flush=True)
        stop()

        env["ENCRYPTION_PREVIOUS_KEY"] = previous
        preflight("current=0 previous=1 fallback=0 unavailable=0")
        print("PASS Read-only preflight recognized the original key", flush=True)
        verify_rotation(secret, "v1.13.2", "ENCRYPTION_PREVIOUS_KEY")

        require(run("docker", "pull", LEGACY_IMAGE).returncode == 0, "Cannot pull v1.11.0")
        env["SMOKE_IMAGE"] = LEGACY_IMAGE
        del env["ENCRYPTION_KEY"]
        start()
        secret = create_key(env["SMOKE_ADMIN"])
        verify_legacy_proxy(secret)
        print("PASS v1.11.0 created an API key without configuration and authenticated the proxy request", flush=True)
        stop()

        env["SMOKE_IMAGE"] = NEW_IMAGE
        env["ENCRYPTION_KEY"] = random_key()
        blocked = preflight("current=0 previous=0 fallback=1 unavailable=0", expected=1)
        require("Encryption__IncludeFallbackKey=true" in blocked.stderr, "Missing legacy fallback guidance")
        env["ENCRYPTION_INCLUDE_FALLBACK_KEY"] = "true"
        preflight("current=0 previous=0 fallback=1 unavailable=0")
        print("PASS Legacy fallback preflight required explicit opt-in", flush=True)
        verify_rotation(secret, "v1.11.0", "ENCRYPTION_INCLUDE_FALLBACK_KEY")
    finally:
        clean()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Exceptions may include HTTP payloads, configuration or command output.
        raise SystemExit(f"Smoke check failed ({type(error).__name__})") from None
