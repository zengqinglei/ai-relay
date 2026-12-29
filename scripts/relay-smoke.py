"""在 GitHub Actions 的独立 Linux 运行器中验证本地镜像和指定版本的历史镜像。"""
import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import ssl
import subprocess
import tempfile
from pathlib import Path
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = sys.argv[1] if len(sys.argv) > 1 else "fresh"
OLD = "ghcr.io/zengqinglei/ai-relay:" + ("v1.13.2" if VERSION == "scale" else VERSION)
IMAGE = "relay-smoke:local"
URL = "https://localhost:18080"
TLS = None
EDGE_CLIENT = None
COMPOSE = ["compose", "-p", "relaytls", "-f", "deploy/docker-compose.yml"]
BRIDGE = "relaytls_ai-relay-network"
DATABASE = "fresh"
PG = "18" if VERSION == "fresh" else "15"
CLIENT_IMAGE = "ghcr.io/zengqinglei/ai-relay:v1.13.2"
UPSTREAM = secrets.token_hex(32)
PASSWORD = "Smoke-v2!" + secrets.token_hex(14)
KEY = secrets.token_hex(32)
REFRESH = secrets.token_hex(32)
SETTINGS = {
    "Upgrade__ApplicationRole": "relay_app",
    "ASPNETCORE_URLS": "http://127.0.0.1:18080",
    "ASPNETCORE_ENVIRONMENT": "Production",
    "DefaultAdmin__Username": "admin",
    "DefaultAdmin__Email": "admin@example.test",
    "DefaultAdmin__Password": PASSWORD,
    "OAuth__Issuer": URL + "/",
    "OAuth__UseDevelopmentCertificates": "true",
    "DataProtection__KeysPath": "/data/keys",
    "Passkeys__RelyingPartyId": "localhost",
    "Passkeys__Origins__0": URL,
    "Leistd__Email__Smtp__Host": "localhost",
    "Leistd__Email__Smtp__Port": "2525",
    "Leistd__Email__Smtp__DefaultFromAddress": "admin@example.test",
    "Leistd__Security__VerificationCodes__Key": base64.b64encode(secrets.token_bytes(32)).decode(),
    "ExternalAuth__Github__Enabled": "true",
    "ExternalAuth__Github__ClientId": "local",
    "ExternalAuth__Github__ClientSecret": secrets.token_hex(24),
    "Encryption__Key": KEY,
}
APPLY = ["--apply", "--backup-confirmed"]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def docker(*args, stdin=None, check=True, env=None):
    result = subprocess.run(["docker", *args], input=stdin, env=env, capture_output=True, timeout=1800 if VERSION == "scale" else 300)
    if check:
        require(result.returncode == 0, "Docker operation failed: " + args[0])
    return result


def sql(statement, database=None):
    result = docker("exec", "-i", "relay-db", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                    "-U", "postgres", "-d", database or DATABASE, stdin=statement.encode())
    return result.stdout.decode().strip()


def run_image(image, *command, name=None, overrides=None):
    settings = {**SETTINGS, "ConnectionStrings__Default":
                f"Host=127.0.0.1;Port=15432;Database={DATABASE};Username=postgres;Include Error Detail=false",
                **(overrides or {})}
    flags = ["--network", "host"] if name else ["--network", "host", "--rm"]
    if image == "ghcr.io/zengqinglei/ai-relay:v1.11.0":
        settings["ENCRYPTION_KEY"] = settings.pop("Encryption__Key")
    if image != IMAGE:
        settings["ConnectionStrings__Redis"] = "127.0.0.1:16379,abortConnect=false"
    if image == IMAGE:
        flags += ["--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev", "-v", f"relay-{DATABASE}:/data"]
    if name:
        flags += ["--name", name, "-d"]
    for key in settings:
        flags += ["-e", key]
    return docker("run", *flags, image, *command, env={**os.environ, **settings}, check=bool(name))


def migrate(*args, success=True, contains=None, overrides=None):
    command = ["migrator/AiRelay.DbMigrator.dll", *args]
    result = run_image(IMAGE, *command, overrides=overrides)
    text = (result.stdout + result.stderr).decode(errors="replace")
    for value in (PASSWORD, UPSTREAM, KEY, REFRESH):
        require(value not in text, "Sensitive diagnostic output")
    if (result.returncode == 0) != success or (contains and contains not in text):
        # 只允许预先定义的诊断和 SQLSTATE 出现在公开日志中。
        for line in text.splitlines():
            if re.fullmatch(r"(Upgrade phase [A-Za-z ]+\.|Legacy fallback rows require explicit Encryption:IncludeFallbackKey=true\.|"
                            r"Unexpected 1.x table layout: \w+\.|Database command failed \([\w ]+\)\..*|"
                            r"Cannot verify API key [\da-f-]+\.|Invalid password format [\da-f-]+|"
                            r"Expected the complete 1.x history.*|Missing super administrator.*|"
                            r"Resolve the reported rows.*|Use a single Default connection.*)", line):
                print(line, flush=True)
        kinds = re.findall(r"(?:\b[A-Za-z.]{1,90}Exception\b|\b[0-9]{2}[0-9A-Z]{3}:|at AiRelay\.[A-Za-z.]{1,130}\()", text)
        print("Exception types and frames", sorted(set(kinds))[:15], flush=True)
        raise RuntimeError("Unexpected migration result for " + " ".join(args))


class Upstream(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if (self.path != "/v1/chat/completions" or body["model"] != "smoke-model" or
                self.headers.get("Authorization") != "Bearer " + UPSTREAM):
            self.send_error(400)
            return
        response = json.dumps({
            "id": "chatcmpl-local", "object": "chat.completion", "model": "smoke-model",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "relay-ok"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


def request(path, data=None, cookie=None, expected=(200, 201, 204), api_key=None, form=False):
    global EDGE_CLIENT
    # 浏览器脚本单独终止 TLS，只从这里直接探测容器的就绪端点。
    if TLS is None:
        require(path == "/healthz/ready", "HTTPS proxy required for application requests")
        conn = http.client.HTTPConnection("127.0.0.1", 18080, timeout=30)
    else:
        conn = http.client.HTTPSConnection("localhost", 18080, timeout=30, context=TLS)
    headers = {"Host": "localhost:18080", "Origin": URL, "Sec-Fetch-Site": "same-origin"}
    if VERSION.startswith("tls-"):
        headers.update({"X-Forwarded-For": "192.0.2.42", "X-Forwarded-Proto": "http",
                        "X-Forwarded-Host": "forged.invalid"})
    if cookie:
        headers["Cookie"] = cookie
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    body = None
    if data is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
        body = urllib.parse.urlencode(data) if form else json.dumps(data)
    try:
        conn.request("GET" if data is None else "POST", path, body, headers)
        response = conn.getresponse()
        raw = response.read()
        if response.status not in expected and response.status >= 500:
            logs = docker("logs", "--tail", "160", "relay-app", check=False)
            frames = re.findall(rb"(?:\b[A-Za-z.]{1,90}Exception\b|at AiRelay\.[A-Za-z.]{1,130}\()", logs.stdout + logs.stderr)
            print("Exception types and frames", sorted(set(item.decode() for item in frames))[:18], flush=True)
        require(response.status in expected, f"{path.split('?')[0]} returned {response.status}")
        if response.status == 302:
            return response.getheader("Location")
        if path.endswith("session-login"):
            EDGE_CLIENT = response.getheader("X-Smoke-Client")
            cookies = [v.split(";", 1)[0] for k, v in response.getheaders() if k.lower() == "set-cookie"]
            require(cookies, "No session established")
            return "; ".join(cookies)
        return json.loads(raw) if raw and response.status in (200, 201) and "json" in (response.getheader("Content-Type") or "") else raw
    finally:
        conn.close()


def start(image, overrides=None):
    print("Starting " + DATABASE + " with " + image, flush=True)
    if image == IMAGE and VERSION != "fresh":
        overrides = {"ConnectionStrings__Default":
                     f"Host=127.0.0.1;Port=15432;Database={DATABASE};Username=relay_app", **(overrides or {})}
    run_image(image, name="relay-app", overrides=overrides)
    for _ in range(90):
        try:
            request("/healthz/ready" if image == IMAGE else "/api/health")
            return
        except (ConnectionError, OSError, RuntimeError, http.client.HTTPException):
            time.sleep(1)
    # 宿主输出可能包含字段值，只摘取异常类型。
    errors = docker("logs", "relay-app", check=False)
    kinds = set(re.findall(rb"\b[A-Za-z.]{1,90}Exception\b", errors.stdout + errors.stderr))
    raise RuntimeError("Startup failed: " + ", ".join(sorted(x.decode() for x in kinds)))


def login(user="admin"):
    return request("/api/v1/auth/session-login", {"usernameOrEmail": user, "password": PASSWORD})


def stop():
    docker("stop", "-t", "35", "relay-app")
    docker("rm", "relay-app")


def proxy(api_key, schema, database=None):
    before = int(sql(f'SELECT count(*) FROM {schema}."UsageRecords"', database))
    response = request("/v1/chat/completions", {"model": "smoke-model", "stream": False,
                       "messages": [{"role": "user", "content": "hello"}]}, api_key=api_key)
    require(response["choices"][0]["message"]["content"] == "relay-ok", "Unexpected relay response")
    for _ in range(30):
        count = sql(f"""SELECT count(*) FROM {schema}."UsageRecords"
            WHERE "Status" = 'Success' AND "InputTokens" = 10 AND "OutputTokens" = 2""", database)
        if int(count) > before:
            return
        time.sleep(1)
    raise RuntimeError("Usage settlement failed")


def seed():
    admin = login()
    group = request("/api/v1/provider-groups", {"name": "smoke-group"}, admin)
    if VERSION != "fresh":
        group["id"] = sql("""SELECT "Id" FROM public."ProviderGroups" WHERE "IsDefault" AND NOT "IsDeleted" LIMIT 1""")
    request("/api/v1/account-tokens", {
        "name": "smoke-account", "provider": "OpenAICompatible", "authMethod": "ApiKey",
        "credential": UPSTREAM, "baseUrl": "http://127.0.0.1:18087", "modelWhites": ["smoke-model"],
        "providerGroupIds": [group["id"]]}, admin)
    if VERSION != "fresh":
        key = request("/api/v1/api-keys/default/default-models", cookie=admin)["apiKey"]
        sql("""UPDATE public."ApiKeys" SET "Name"='smoke-key' WHERE "Name"='default'""")
        return admin, key["secret"], group["id"]
    key = request("/api/v1/api-keys", {"name": "smoke-key",
                  "bindings": [{"providerGroupId": group["id"], "priority": 1}]}, admin)
    return admin, key["secret"], group["id"]


def snapshot():
    # 比较完整的逻辑备份，忽略 pg_dump 随机产生的 psql 限制标识。
    data = docker("exec", "relay-db", "pg_dump", "-U", "postgres", DATABASE).stdout
    return re.sub(rb"(?m)^\\(?:un)?restrict .*$", b"", data)


def service_token(client_secret):
    response = request("/connect/token", {
        "grant_type": "client_credentials", "client_id": "smoke-service",
        "client_secret": client_secret, "scope": "s2s"}, form=True)
    encoded = response["access_token"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    require(claims["iss"] == URL + "/" and claims["sub"] == "smoke-service", "Incorrect issuer or subject")
    require("s2s" in claims["scope"].split(), "Missing service scope")


def fresh():
    migrate("--apply", overrides={"Encryption__Key": ""}, success=False, contains="32-byte")
    migrate("--apply", overrides={"Encryption__Key": "", "ENCRYPTION_KEY": KEY})
    start(IMAGE)
    request("/api/health")
    require(b"<html" in request("/"), "SPA is missing")
    _, api_key, _ = seed()
    proxy(api_key, "airelay")
    stop()


def create_service(admin):
    if VERSION.startswith("tls-"):
        # 2.0 的机器客户端由独立目录管理，浏览器应用不能申请客户端凭据授权。
        service = request("/api/v1/open-applications/service-clients", {
            "clientId": "smoke-service", "displayName": "Smoke service", "kind": "internal",
            "clientCredentials": True, "scopes": ["s2s"], "tokenExchange": False, "exchangeTargets": []}, admin)
    else:
        service = request("/api/v1/open-applications", {
            "clientId": "smoke-service", "displayName": "Smoke service",
            "applicationType": "web", "clientType": "confidential", "consentType": "implicit",
            "permissions": ["ept:token", "gt:client_credentials", "scp:s2s"]}, admin)
    secret = service["clientSecret"]
    service_token(secret)
    return secret


def issue_refresh_token(admin, client_secret=None):
    redirect = "https://client.example.test/callback"
    if client_secret is None:
        application = request("/api/v1/open-applications", {
            "clientId": "smoke-web", "displayName": "Smoke web", "applicationType": "web",
            "clientType": "confidential", "redirectUris": [redirect],
            **({"sessionBound": True} if VERSION.startswith("tls-") else {"consentType": "implicit"}),
            "permissions": ["ept:authorization", "ept:token", "gt:authorization_code", "gt:refresh_token",
                            "rst:code", "scp:openid", "scp:offline_access", "scp:profile"]}, admin)
        client_secret = application["clientSecret"]
    verifier = secrets.token_hex(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    query = urllib.parse.urlencode({
        "client_id": "smoke-web", "redirect_uri": redirect, "response_type": "code",
        "scope": "openid offline_access profile", "code_challenge": challenge, "code_challenge_method": "S256"})
    location = request("/connect/authorize?" + query, cookie=admin, expected=(302,))
    # 新模板在原端点缓存授权请求，按同源 request_uri 回跳后才签发授权码。
    cached = urllib.parse.urlsplit(urllib.parse.urljoin(URL, location))
    print("Authorization path", cached.path, flush=True)
    if cached.path == "/connect/authorize" and "request_uri" in urllib.parse.parse_qs(cached.query):
        require(cached.scheme == "https" and cached.netloc == urllib.parse.urlsplit(URL).netloc,
                "Unexpected authorization origin")
        location = request(cached.path + "?" + cached.query, cookie=admin, expected=(302,))
        print("Authorization path", urllib.parse.urlsplit(location).path, flush=True)
    require(location and location.startswith(redirect + "?"), "Unexpected authorization redirect")
    code = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)["code"][0]
    result = request("/connect/token", {
        "grant_type": "authorization_code", "client_id": "smoke-web", "client_secret": client_secret,
        "code": code, "redirect_uri": redirect, "code_verifier": verifier}, form=True)
    return client_secret, result["refresh_token"]


def schema_signature(database):
    return sql("""
        SELECT t.relname || ':column:' || a.attname || ':' || format_type(a.atttypid, a.atttypmod)
            || ':' || a.attnotnull || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
        FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid
        LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
        WHERE t.relnamespace = 'airelay'::regnamespace AND t.relkind='r' AND a.attnum > 0 AND NOT a.attisdropped
        UNION ALL SELECT tablename || ':index:' || indexname || ':' || indexdef FROM pg_indexes WHERE schemaname='airelay'
        UNION ALL SELECT t.relname || ':constraint:' || c.conname || ':' || pg_get_constraintdef(c.oid)
          FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE t.relnamespace = 'airelay'::regnamespace
        ORDER BY 1
    """, database).splitlines()


def legacy():
    global DATABASE
    if VERSION == "v1.11.0":
        # 该版本已有 OpenIddict 表但没有创建客户端的 HTTP 接口。
        # 在单独数据库由 1.13.2 生成合成客户端，仅导入这一行，源库始终仅由原版启动。
        docker("pull", CLIENT_IMAGE)
        sql("CREATE DATABASE clients", "postgres")
        DATABASE = "clients"
        start(CLIENT_IMAGE)
        secret = create_service(login())
        stop()
        client_data = docker("exec", "relay-db", "pg_dump", "-U", "postgres", "--data-only",
                             "-t", 'public."OpenIddictApplications"', DATABASE).stdout
        DATABASE = "fresh"
    start(OLD)
    admin, api_key, group_id = seed()
    # 沿用原镜像生成的密码哈希，两版的管理端认证方式不同。
    sql("""
        INSERT INTO public."Users" ("Id", "Username", "Email", "EmailConfirmed", "PasswordHash",
          "PhoneNumberConfirmed", "IsActive", "IsLocked", "AccessFailedCount", "CreationTime", "IsDeleted")
        SELECT gen_random_uuid(), 'member', 'member@example.test', true, "PasswordHash", false, true, false, 0, now(), false
        FROM public."Users" WHERE "Username"='admin';
        INSERT INTO public."UserRoles" ("Id", "UserId", "RoleId", "CreationTime", "IsDeleted")
        SELECT gen_random_uuid(), u."Id", r."Id", now(), false FROM public."Users" u
        CROSS JOIN public."Roles" r WHERE u."Username"='member' AND r."Name"='Member';
    """)
    login("member")
    if VERSION != "v1.11.0":
        secret = create_service(admin)
        web_secret, old_refresh = issue_refresh_token(admin)
    proxy(api_key, "public")
    stop()
    if VERSION == "v1.11.0":
        docker("exec", "-i", "relay-db", "psql", "-Xq", "-v", "ON_ERROR_STOP=1",
               "-U", "postgres", "-d", DATABASE, stdin=client_data)
    before_compose = snapshot()
    compose_guard()
    require(before_compose == snapshot(), "Compose startup modified the original database")
    sql("CREATE DATABASE original TEMPLATE fresh", "postgres")
    # 同一个旧库的第二条订阅由旧镜像按原回退方式签发。
    start(OLD, {"Encryption__Key": ""})
    fallback = request("/api/v1/api-keys/default/default-models", cookie=login("member"))["apiKey"]["secret"]
    proxy(fallback, "public")
    stop()

    sql("CREATE DATABASE fallback TEMPLATE fresh", "postgres")
    sql("""DELETE FROM public."UsageRecords";
           DELETE FROM public."ApiKeyProviderGroupBindings" WHERE "ApiKeyId" IN
             (SELECT "Id" FROM public."ApiKeys" WHERE "Name"='smoke-key');
           DELETE FROM public."ApiKeys" WHERE "Name"='smoke-key'""", "fallback")
    target = secrets.token_hex(32)
    source_failures = []
    for database, token, extra in (("original", api_key, {"Encryption__PreviousKey": KEY}),
                                   ("fallback", fallback, {"Encryption__IncludeFallbackKey": "true"})):
        DATABASE = database
        print("Verifying " + database + " key source", flush=True)
        settings = {"Encryption__Key": target, **extra}
        try:
            before = snapshot()
            migrate("--upgrade-v1", overrides=settings)
            require(before == snapshot(), "Source preview modified data")
            migrate("--upgrade-v1", *APPLY, overrides=settings)
            start(IMAGE, {"Encryption__Key": target})
            proxy(token, "airelay")
            stop()
        except RuntimeError as error:
            # 三个数据库相互独立。保留每个来源的失败，并继续检查混合库。
            print("Source " + database + " failed: " + str(error), flush=True)
            source_failures.append(database)
            docker("rm", "-f", "relay-app", check=False)
    DATABASE = "fresh"
    # 外部身份由本地合成的唯一标识代表，无需连接第三方站点。
    sql(f"""
        INSERT INTO public."ExternalLoginConnections"
          ("Id", "UserId", "Provider", "ProviderUserId", "ProviderUsername", "CreationTime", "IsDeleted")
        SELECT gen_random_uuid(), "Id", 'GitHub', 'integration-member', 'integration', now(), false
        FROM public."Users" WHERE "Username" = 'member';
        UPDATE public."AccountTokens" SET "RefreshToken" = '{REFRESH}', "ExpiresAt" = now() + interval '1 day'
          WHERE "Name" = 'smoke-account';
        UPDATE public."UsageRecordDetails" SET "DownRequestHeaders" =
          E'X-API-Key: synthetic\\nX-Goog-Api-Key: synthetic\\nAuthorization: synthetic\\nKeep: safe';
        UPDATE public."UsageRecordAttemptDetails" SET "UpRequestHeaders" =
          E'api-key: synthetic\\nApi_Key: synthetic\\nx-api-key: synthetic\\nKeep: safe';
    """)
    start(OLD, {"Encryption__Key": KEY})
    request("/api/v1/account-tokens", {"name": "limits", "provider": "OpenAICompatible", "authMethod": "ApiKey",
            "credential": "x" * 2048, "baseUrl": "http://127.0.0.1:18087", "modelWhites": ["limits"]}, login())
    stop()
    sql("""UPDATE public."AccountTokens" SET "AccessToken" = repeat('x', 4096), "RefreshToken" = repeat('r', 2048),
            "ExpiresAt" = now() + interval '1 day' WHERE "Name" = 'limits'""")
    oid = sql("""SELECT 'public."UsageRecords"'::regclass::oid""")
    total = sql('SELECT count(*) FROM public."UsageRecords"')
    backup = docker("exec", "relay-db", "pg_dump", "-U", "postgres", "-Fc", DATABASE).stdout
    print("Checking version, preflight, key sources and backup confirmation", flush=True)
    options = {"Encryption__Key": target, "ENCRYPTION_KEY": KEY, "Encryption__IncludeFallbackKey": "true"}
    upgrade = "--upgrade-v1"
    baseline = snapshot()
    migrate(success=False, contains="--upgrade-v1")
    migrate("--apply", success=False, contains="--upgrade-v1")
    require(baseline == snapshot(), "Ordinary migrations modified an existing source")
    migrate(upgrade, success=False, overrides={**options, "OAuth__Issuer": ""}, contains="OAuth:Issuer")
    migrate(upgrade, "--apply", success=False, contains="backup-confirmed", overrides=options)
    migrate(upgrade, success=False, contains="original key",
            overrides={"Encryption__Key": target, "Encryption__IncludeFallbackKey": "true"})
    migrate(upgrade, success=False, contains="IncludeFallbackKey", overrides={**options, "Encryption__IncludeFallbackKey": "false"})
    if VERSION == "v1.11.0":
        migrate(upgrade, success=False, contains="DefaultAdmin:Username", overrides={**options, "DefaultAdmin__Username": "absent"})
    migrate(upgrade, contains="previous=1 fallback=1 unavailable=0", overrides=options)
    require(baseline == snapshot(), "Preview modified the database")

    sql("""INSERT INTO public."__EFMigrationsHistory" VALUES ('20990101000000_Unknown', '10.0.0')""")
    unknown = snapshot()
    migrate(upgrade, *APPLY, success=False, contains="complete 1.x history", overrides=options)
    require(snapshot() == unknown, "Unexpected schema was modified")
    sql("""DELETE FROM public."__EFMigrationsHistory" WHERE "MigrationId" = '20990101000000_Unknown'""")

    docker("exec", "-d", "relay-db", "psql", "-U", "postgres", "-d", DATABASE, "-c",
           """BEGIN; UPDATE public."ApiKeys" SET "Name"="Name"; SELECT pg_sleep(8); COMMIT;""")
    for _ in range(60):
        if sql("""SELECT count(*) FROM pg_locks WHERE relation = 'public."ApiKeys"'::regclass
                   AND mode='RowExclusiveLock' AND granted""") != "0":
            break
        time.sleep(.1)
    migrate(upgrade, *APPLY, success=False, contains="Stop writers", overrides=options)
    for _ in range(100):
        if sql("""SELECT count(*) FROM pg_locks WHERE relation = 'public."ApiKeys"'::regclass AND granted""") == "0":
            break
        time.sleep(.1)
    # 轮换已完成、上游凭据将要写入时强制出错，验证包含 DDL 的整个事务。
    sql("""
        CREATE FUNCTION public.reject_upgrade() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'rollback test'; END $$;
        CREATE TRIGGER reject_upgrade BEFORE UPDATE ON public."AccountTokens"
        FOR EACH ROW EXECUTE FUNCTION public.reject_upgrade();
    """)
    failed = snapshot()
    migrate(upgrade, *APPLY, success=False, contains="P0001", overrides=options)
    require(snapshot() == failed, "Failed upgrade was not atomic")
    sql("""DROP TRIGGER reject_upgrade ON public."AccountTokens"; DROP FUNCTION public.reject_upgrade();""")

    print("Applying migration and verifying data", flush=True)
    migrate(upgrade, *APPLY, contains="Rotated API keys: 2", overrides=options)
    SETTINGS["Encryption__Key"] = target
    require(sql("""SELECT 'airelay."UsageRecords"'::regclass::oid""") == oid, "Usage table was replaced")
    require(sql('SELECT count(*) FROM airelay."UsageRecords"') == total, "Usage count changed")
    require(sql(f"""SELECT count(*) FROM airelay."AccountTokens" WHERE "Name" = 'smoke-account'
               AND "AccessToken" <> '{UPSTREAM}' AND "RefreshToken" <> '{REFRESH}'""") == "1",
            "Account protection missing")
    require(sql("""SELECT count(*) FROM airelay."AccountTokens" WHERE "Name"='limits' AND
        length("AccessToken")>4096 AND length("RefreshToken")>2048""") == "1", "Lost maximum length credentials")
    require(sql("""SELECT count(*) FROM airelay."Users" WHERE "Username"='admin' AND "IsSuperAdmin" """) == "1",
            "Administrator not identified")
    require(sql("""SELECT count(*) FROM airelay."PermissionGrantRecords" p
               JOIN airelay."Roles" r ON p."ProviderKey"=r."Id"::text
               WHERE r."Name" <> 'Admin'""") == "0", "Unexpected role permissions")
    require(sql("""SELECT bool_and(a."ClientSecret" = b."ClientSecret") FROM public."OpenIddictApplications" a
               JOIN airelay."OpenIddictApplications" b USING ("Id") WHERE a."ClientId"='smoke-service'""") == "t",
            "Client hash was not retained")
    migrate("--clean-usage-headers", *APPLY)
    for table, field in (("UsageRecordDetails", "DownRequestHeaders"), ("UsageRecordAttemptDetails", "UpRequestHeaders")):
        require(sql(f"""SELECT bool_and("{field}" = 'Keep: safe') FROM airelay."{table}" """) == "t",
                "Header cleanup failed")
    migrate("--clean-usage-headers", *APPLY, contains="cleaned: 0")
    sql("CREATE DATABASE reference", "postgres")
    migrate("--apply", overrides={"ConnectionStrings__Default": "Host=127.0.0.1;Port=15432;Database=reference;Username=postgres"})
    diff = set(schema_signature("reference")) ^ set(schema_signature(DATABASE))
    for item in sorted(diff, key=lambda entry: (":column:" in entry, entry))[:100]:
        print("Schema difference", item[:240], flush=True)
    if diff:
        source_failures.append("schema")
    rotated = secrets.token_hex(32)
    migrate("--rotate-api-keys", *APPLY, overrides={"Encryption__Key": rotated, "Encryption__PreviousKey": target})
    SETTINGS["Encryption__Key"] = rotated
    start(IMAGE)
    admin = login()
    member = login("member")
    for path in ("account-tokens", "provider-groups", "api-keys", "usage-records", "users", "roles"):
        request("/api/v1/" + path, cookie=admin)
        request("/api/v1/" + path, cookie=member, expected=(403,))
    links = request("/api/v1/auth/external/links", cookie=member)
    require(any(p["provider"].lower() == "github" and p.get("link") for p in links["providers"]), "Missing external link")
    require(sql("""SELECT bool_and(p."PasswordHash" <> a."PasswordHash")
                FROM public."Users" p JOIN airelay."Users" a USING ("Id") WHERE p."Username" IN ('admin','member')""") == "t",
            "Passwords were not rehashed at sign-in")
    service_token(secret)
    if VERSION == "v1.13.2":
        stale = request("/connect/token", {
            "grant_type": "refresh_token", "client_id": "smoke-web", "client_secret": web_secret,
            "refresh_token": old_refresh}, form=True, expected=(400,))
        require(json.loads(stale)["error"] == "invalid_grant", "Unexpected old refresh response")
        _, new_refresh = issue_refresh_token(admin, web_secret)
        require(new_refresh and new_refresh != old_refresh, "Reauthorization failed")
    require(sql("""SELECT "IsActive" AND "Status" <> 'Error' AND "ExpiresAt" > now() AND
                   "RefreshToken" LIKE 'v1.%' AND "AccessToken" LIKE 'v1.%'
                   FROM airelay."AccountTokens" WHERE "Name"='smoke-account'""") == "t",
            "Original account unavailable after rotation")
    proxy(api_key, "airelay")
    proxy(fallback, "airelay")
    stop()

    print("Restoring backup into an empty database and starting the original image", flush=True)
    sql("CREATE DATABASE restored", "postgres")
    docker("exec", "-i", "relay-db", "pg_restore", "-U", "postgres", "-d", "restored", "--exit-on-error", stdin=backup)
    SETTINGS["Encryption__Key"] = KEY
    SETTINGS["ConnectionStrings__Default"] = "Host=127.0.0.1;Port=15432;Database=restored;Username=postgres"
    start(OLD, {"ConnectionStrings__Default": SETTINGS["ConnectionStrings__Default"]})
    login()
    proxy(api_key, "public", "restored")
    stop()
    require(not source_failures, "Failed source databases: " + ", ".join(source_failures))


def compose_guard():
    """用原项目的 PG15 卷运行普通 compose，确认它明确拒绝升级前的数据库。"""
    env = {**os.environ, "BACKEND_IMAGE": IMAGE, "LEGACY_PGDATA_VOLUME": "relaylegacy_pgdata",
           "DEFAULT_ADMIN_PASSWORD": PASSWORD, "ENCRYPTION_KEY": KEY, "OAUTH_ISSUER": URL + "/",
           "MIGRATOR_DB_PASSWORD": secrets.token_hex(18), "APP_DB_PASSWORD": secrets.token_hex(18),
           "APP_DB_USER": "relay_app", "SMTP_HOST": "localhost", "SMTP_PORT": "2525",
           "SMTP_FROM_ADDRESS": "admin@example.test", "VERIFICATION_CODES_KEY": SETTINGS["Leistd__Security__VerificationCodes__Key"]}
    for purpose in ("SIGNING", "ENCRYPTION"):
        env["OAUTH_" + purpose + "_CERTIFICATE_FILE"] = "/dev/null"
        env["OAUTH_" + purpose + "_CERTIFICATE_PASSWORD"] = secrets.token_hex(18)
    base = ["compose", "-p", "relaylegacy", "-f", "deploy/docker-compose.yml"]
    docker(*base, "-f", "deploy/docker-compose.pg18.yml", "config", "--quiet", env=env)
    upgrade = [*base, "-f", "deploy/docker-compose.upgrade.yml"]
    docker(*upgrade, "config", "--quiet", env=env)
    docker("stop", "relay-db")
    try:
        docker(*base, "up", "-d", "--wait", "db", env=env)
        volume = docker("inspect", "--format={{range .Mounts}}{{.Name}}{{end}}", "ai-relay-db")
        require(b"relaylegacy_pgdata" in volume.stdout, "Compose selected a different volume")
        result = docker(*base, "run", "--pull", "never", "--no-deps", "--rm", "-e",
                        "ConnectionStrings__Default=Host=db;Database=fresh;Username=postgres",
                        "db-migrator", env=env, check=False)
        require(result.returncode != 0 and b"--upgrade-v1" in result.stderr + result.stdout,
                "Default compose did not guard the original volume")
        # 在原版 Compose 服务中使用待发布的本地镜像，只覆盖测试库连接。
        if VERSION == "v1.13.2":
            docker("tag", IMAGE, "ghcr.io/zengqinglei/ai-relay:latest")
            result = docker("compose", "-p", "relaylegacy", "-f", ".legacy/deploy/docker-compose.yml",
                            "run", "--pull", "never", "--no-deps", "--rm",
                            "-e", "ConnectionStrings__Default=Host=db;Database=fresh;Username=postgres",
                            "backend", check=False)
            output = result.stdout + result.stderr
            require(result.returncode != 0 and b"--upgrade-v1" in output and b"runbooks/relay-v2.md" in output,
                    "Old compose must exit and link to the upgrade instructions")
            print("Official 1.13.2 compose refused direct image replacement", flush=True)
        missing = docker(*upgrade, "up", "-d", "--no-recreate", "db",
                         env={**env, "LEGACY_PGDATA_VOLUME": "missing-backup"}, check=False)
        require(missing.returncode != 0, "Missing external volume accepted")
    finally:
        docker(*base, "down", env=env, check=False)
        docker("start", "relay-db")
        wait_database()


def wait_database():
    for _ in range(60):
        if docker("exec", "relay-db", "pg_isready", "-U", "postgres", "-h", "127.0.0.1", check=False).returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError("PostgreSQL unavailable")


def certificate(directory, purpose):
    key = str(directory / (purpose + ".key"))
    cert = str(directory / (purpose + ".crt"))
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                    "-keyout", key, "-out", cert], check=True, capture_output=True)
    return key, cert


def start_proxy(directory, target):
    global TLS
    _, cert = certificate(directory, "edge")
    TLS = ssl.create_default_context(cafile=cert)
    on_bridge = VERSION == "tls-network"
    listener = "18080" if on_bridge else "127.0.0.1:18080"
    config = f"""
        events {{}}
        http {{
            access_log off;
            error_log /dev/null;
            server {{
                listen {listener} ssl;
                server_name localhost;
                ssl_certificate /run/test/edge.crt;
                ssl_certificate_key /run/test/edge.key;
                location / {{
                    proxy_pass http://{target};
                    proxy_http_version 1.1;
                    proxy_set_header Host $http_host;
                    proxy_set_header X-Forwarded-Host $http_host;
                    proxy_set_header X-Forwarded-Proto $scheme;
                    proxy_set_header X-Forwarded-For $remote_addr;
                    proxy_buffering off;
                    proxy_cache off;
                    add_header X-Smoke-Client $remote_addr always;
                }}
            }}
        }}
    """
    (directory / "nginx.conf").write_text(config)
    network = (["--network", BRIDGE, "--ip", "172.30.241.254", "-p", "127.0.0.1:18080:18080"]
               if on_bridge else ["--network", "host"])
    docker("run", "-d", "--name", "relay-edge", *network, "-v", str(directory) + ":/run/test:ro",
           "nginx:1.28-alpine", "nginx", "-c", "/run/test/nginx.conf", "-g", "daemon off;")


def verify_proxy(directory):
    """完整生产 Compose，两个独立 OIDC 证书，可信上一跳与同网段的非可信直接访问。"""
    env = {**os.environ, "BACKEND_IMAGE": IMAGE, "DEFAULT_ADMIN_PASSWORD": PASSWORD,
           "OAUTH_ISSUER": URL + "/", "PASSKEY_RP_ID": "localhost", "PASSKEY_ORIGIN": URL,
           "ENCRYPTION_KEY": KEY, "MIGRATOR_DB_PASSWORD": secrets.token_hex(24),
           "APP_DB_USER": "relay_app", "APP_DB_PASSWORD": secrets.token_hex(24),
           "SMTP_HOST": "localhost", "SMTP_PORT": "2525", "SMTP_FROM_ADDRESS": "admin@example.test",
           "VERIFICATION_CODES_KEY": SETTINGS["Leistd__Security__VerificationCodes__Key"]}
    if VERSION == "tls-network":
        env.update(RELAY_SUBNET="172.30.241.0/24", RELAY_GATEWAY="172.30.241.1", TRUSTED_PROXY="172.30.241.254")
    for purpose in ("SIGNING", "ENCRYPTION"):
        key, cert = certificate(directory, purpose)
        path = directory / (purpose + ".pfx")
        password = secrets.token_hex(24)
        subprocess.run(["openssl", "pkcs12", "-export", "-inkey", key, "-in", cert, "-out", str(path),
                        "-passout", "env:EXPORT_PASSWORD"], check=True, capture_output=True,
                       env={**os.environ, "EXPORT_PASSWORD": password})
        path.chmod(0o644)
        env["OAUTH_" + purpose + "_CERTIFICATE_FILE"] = str(path)
        env["OAUTH_" + purpose + "_CERTIFICATE_PASSWORD"] = password
    try:
        result = docker(*COMPOSE, "up", "-d", "--no-build", "--pull", "missing", "--wait",
                        "--wait-timeout", "145", "backend", env=env, check=False)
        if result.returncode:
            logs = docker(*COMPOSE, "logs", "--tail", "100", env=env, check=False)
            kinds = set(re.findall(rb"\b[A-Za-z.]{1,90}Exception\b", logs.stdout + logs.stderr))
            states = docker(*COMPOSE, "ps", "-a", "--format", "{{.Service}} {{.State}} {{.Health}}",
                            env=env, check=False)
            print("Compose service states", states.stdout.decode(), sorted(kinds), flush=True)
            raise RuntimeError("Production Compose failed to start")
        start_proxy(directory, "backend:8080" if VERSION == "tls-network" else "127.0.0.1:8080")
        for _ in range(30):
            try:
                request("/healthz/ready")
                break
            except (OSError, RuntimeError, http.client.HTTPException):
                time.sleep(1)
        metadata = request("/.well-known/openid-configuration")
        require(metadata["issuer"] == URL + "/" and metadata["authorization_endpoint"] == URL + "/connect/authorize"
                and metadata["token_endpoint"] == URL + "/connect/token", "Invalid discovery origin")
        admin = login()
        last = docker("exec", "-i", "ai-relay-db", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                      "-U", "postgres", "-d", "AiRelay",
                      stdin=b"""SELECT "LastLogin_Ip" FROM airelay."Users" WHERE "Username"='admin'""")
        require(EDGE_CLIENT and EDGE_CLIENT != "192.0.2.42" and last.stdout.decode().strip() == EDGE_CLIENT,
                "Forwarded login IP must match the TLS peer observed by Nginx")
        create_service(admin)
        issue_refresh_token(admin)
        print("HTTPS session, client IP, issuer, authorization code, callback and token exchange passed", flush=True)

        # 不经受信代理的同网段请求即使伪造三种转发头，也不能将明文请求升级为 HTTPS。
        direct = docker("run", "--rm", "--network", BRIDGE, "--entrypoint", "bash", IMAGE, "-ec",
                        r"""exec 3<>/dev/tcp/backend/8080
printf 'GET /.well-known/openid-configuration HTTP/1.1\r\nHost: localhost:18080\r\nX-Forwarded-For: 192.0.2.42\r\nX-Forwarded-Proto: https\r\nX-Forwarded-Host: forged.invalid\r\nConnection: close\r\n\r\n' >&3
cat <&3""")
        require(direct.stdout.startswith(b"HTTP/1.1 400"), "Untrusted HTTP discovery request was accepted")
        logs = docker("logs", "--tail", "200", "ai-relay")
        require(b"Ignored forwarded headers from untrusted peer" in logs.stdout + logs.stderr,
                "Missing untrusted proxy diagnostic")
        print("Untrusted forwarding rejected and logged for " + VERSION, flush=True)
    finally:
        docker("rm", "-f", "relay-edge", check=False)
        docker(*COMPOSE, "down", "-v", env=env, check=False)


def main():
    require(os.getenv("GITHUB_ACTIONS") == "true", "Requires an isolated Actions runner")
    require(VERSION in ("fresh", "v1.11.0", "v1.13.2", "tls-host", "tls-network", "scale"), "Unknown source")
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        if VERSION.startswith("tls-"):
            verify_proxy(directory)
        else:
            SETTINGS["ASPNETCORE_URLS"] = "http://127.0.0.1:18081"
            start_proxy(directory, "127.0.0.1:18081")
            run_database_scenario()


def scale_upgrade():
    """用真实 1.13.2 的一次合成请求作为起点，填充 50 万条用量和逐一对应的尝试及详情。"""
    start(OLD)
    _, api_key, _ = seed()
    proxy(api_key, "public")
    stop()
    cpu = next(line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
               if line.startswith("model name"))
    memory = int(Path("/proc/meminfo").read_text().splitlines()[0].split()[1]) / 1024 ** 2
    disk = os.statvfs("/")
    print(f"Scale runner: {os.getenv('ImageOS')} {os.getenv('ImageVersion')}, "
          f"{len(os.sched_getaffinity(0))} vCPU {cpu}, {memory:.2f} GiB RAM, "
          f"{disk.f_blocks * disk.f_frsize / 1024 ** 3:.2f} GiB root filesystem, "
          f"PostgreSQL {sql('SHOW server_version')}", flush=True)
    tables = ("UsageRecords", "UsageRecordAttempts", "UsageRecordDetails", "UsageRecordAttemptDetails")

    def check_rows(schema, count):
        for table in tables:
            require(int(sql(f'SELECT count(*) FROM {schema}."{table}"')) == count, "Row count mismatch: " + table)

    check_rows("public", 1)
    sql(r"""
        UPDATE public."UsageRecordDetails" SET "DownRequestHeaders" =
            E'X-API-Key: synthetic\nX-Goog-Api-Key: synthetic\nAuthorization: synthetic\nKeep: safe';
        UPDATE public."UsageRecordAttemptDetails" SET "UpRequestHeaders" =
            E'api-key: synthetic\nApi_Key: synthetic\nx-api-key: synthetic\nKeep: safe';
        CREATE TEMP TABLE copies AS
            SELECT gen_random_uuid() AS record, gen_random_uuid() AS attempt FROM generate_series(2, 500000);
        INSERT INTO public."UsageRecords"
            SELECT x.* FROM public."UsageRecords" AS seed CROSS JOIN copies AS c
            CROSS JOIN LATERAL jsonb_populate_record(seed, jsonb_build_object(
                'Id', c.record, 'CorrelationId', replace(c.record::text, '-', ''))) AS x;
        INSERT INTO public."UsageRecordAttempts"
            SELECT x.* FROM public."UsageRecordAttempts" AS seed CROSS JOIN copies AS c
            CROSS JOIN LATERAL jsonb_populate_record(seed, jsonb_build_object(
                'Id', c.attempt, 'UsageRecordId', c.record)) AS x;
        INSERT INTO public."UsageRecordDetails"
            SELECT x.* FROM public."UsageRecordDetails" AS seed CROSS JOIN copies AS c
            CROSS JOIN LATERAL jsonb_populate_record(seed, jsonb_build_object(
                'Id', gen_random_uuid(), 'UsageRecordId', c.record)) AS x;
        INSERT INTO public."UsageRecordAttemptDetails"
            SELECT x.* FROM public."UsageRecordAttemptDetails" AS seed CROSS JOIN copies AS c
            CROSS JOIN LATERAL jsonb_populate_record(seed, jsonb_build_object(
                'Id', gen_random_uuid(), 'UsageRecordAttemptId', c.attempt)) AS x;
        ANALYZE;
        CHECKPOINT;
    """)
    check_rows("public", 500000)
    nodes = [sql(f"""SELECT pg_relation_filenode('public."{table}"'::regclass)""") for table in tables]

    def measure(phase, *command):
        size = "SELECT pg_database_size(current_database())"
        before = int(sql(size))
        lsn = sql("SELECT pg_current_wal_insert_lsn()")
        started = time.monotonic()
        migrate(*command)
        seconds = time.monotonic() - started
        after = int(sql(size))
        wal = int(sql(f"SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '{lsn}')"))
        print(f"Scale {phase}: seconds={seconds:.3f} before_bytes={before} after_bytes={after} "
              f"growth_bytes={after - before} wal_bytes={wal}", flush=True)

    measure("preview", "--upgrade-v1")
    measure("upgrade", "--upgrade-v1", *APPLY)
    check_rows("airelay", 500000)
    for table, node in zip(tables, nodes):
        require(sql(f"""SELECT pg_relation_filenode('airelay."{table}"'::regclass)""") == node,
                "Large table rewritten: " + table)
    measure("cleanup", "--clean-usage-headers", *APPLY)
    for table, field in (("UsageRecordDetails", "DownRequestHeaders"), ("UsageRecordAttemptDetails", "UpRequestHeaders")):
        require(sql(f"""SELECT count(*) FROM airelay."{table}" WHERE "{field}" = 'Keep: safe'""") == "500000",
                "Incomplete cleanup: " + table)
    print("Scale passed: 500000 usage records, 500000 attempts and 1000000 cleaned details", flush=True)


def run_database_scenario():
    uid = docker("image", "inspect", "--format={{.Config.User}}", IMAGE).stdout.strip()
    require(uid not in (b"", b"root", b"0"), "Image user must be non-root")
    if VERSION != "fresh":
        docker("pull", OLD)
        docker("run", "-d", "--name", "relay-redis", "-p", "127.0.0.1:16379:6379", "redis:7-alpine")
    volume = [] if VERSION == "fresh" else ["-v", "relaylegacy_pgdata:/var/lib/postgresql/data"]
    docker("run", "-d", "--name", "relay-db", "-p", "127.0.0.1:15432:5432", *volume,
           "-e", "POSTGRES_HOST_AUTH_METHOD=trust", f"postgres:{PG}-alpine")
    wait_database()
    sql("CREATE ROLE relay_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE; CREATE DATABASE " + DATABASE, "postgres")
    upstream = ThreadingHTTPServer(("127.0.0.1", 18087), Upstream)
    threading.Thread(target=upstream.serve_forever, daemon=True).start()
    if VERSION == "fresh":
        fresh()
    elif VERSION == "scale":
        scale_upgrade()
    else:
        legacy()
    print("Smoke passed for " + VERSION, flush=True)


if __name__ == "__main__" and os.getenv("GITHUB_ACTIONS") == "true":
    try:
        main()
    finally:
        docker("rm", "-f", "relay-edge", "relay-app", "relay-db", "relay-redis", check=False)
        docker("volume", "rm", "relaylegacy_pgdata", "relaylegacy_relay-data", check=False)
        for name in ("original", "fallback", "fresh", "clients"):
            docker("volume", "rm", "relay-" + name, check=False)
