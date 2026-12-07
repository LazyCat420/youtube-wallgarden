// Server-side X-Scraper-Key injection wiring checks:
// nginx injects X-Scraper-Key from /etc/nginx/scraper_auth.conf (generated at
// container startup by supervisord from SCRAPER_API_KEY with umask 077), never
// from browser app/app.js.
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

function extractNginxLocationBlock(conf, header) {
  const start = conf.indexOf(header);
  assert.notStrictEqual(start, -1, `nginx.conf must contain '${header}'`);
  const braceStart = conf.indexOf("{", start);
  assert.notStrictEqual(braceStart, -1, `nginx.conf '${header}' must open a block`);
  let depth = 0;
  for (let i = braceStart; i < conf.length; i += 1) {
    if (conf[i] === "{") depth += 1;
    else if (conf[i] === "}") {
      depth -= 1;
      if (depth === 0) return conf.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed nginx block for '${header}'`);
}

// 1. .gitignore ignores root .env so secrets are never committed.
const gitignore = read(".gitignore");
assert.ok(
  gitignore.split(/\r?\n/).some((line) => line.trim() === ".env"),
  ".gitignore must list .env"
);

// 2. docker-compose.yml passes SCRAPER_API_KEY (defaulting to empty).
const compose = read("docker-compose.yml");
assert.match(
  compose,
  /environment:[\s\S]*^\s*-\s*SCRAPER_API_KEY=\$\{SCRAPER_API_KEY:-\}\s*$/m,
  "docker-compose.yml must pass SCRAPER_API_KEY=${SCRAPER_API_KEY:-} under environment:"
);

// 3. nginx.conf includes /etc/nginx/scraper_auth.conf inside location /scraper/
//    and does not hardcode or expose X-Scraper-Key.
const nginx = read("nginx.conf");
const scraperBlock = extractNginxLocationBlock(nginx, "location /scraper/");
assert.ok(
  scraperBlock.includes("proxy_pass http://10.0.0.16:8001;"),
  "location /scraper/ must proxy to scraper-service :8001"
);
assert.match(
  scraperBlock,
  /^\s*include\s+\/etc\/nginx\/scraper_auth\.conf;\s*$/m,
  "location /scraper/ must include /etc/nginx/scraper_auth.conf;"
);
assert.ok(
  !/proxy_set_header\s+X-Scraper-Key/i.test(nginx),
  "nginx.conf must not hardcode proxy_set_header X-Scraper-Key"
);
assert.ok(
  !/Access-Control-Allow-Headers[^\n]*X-Scraper-Key/i.test(scraperBlock),
  "location /scraper/ must not expose X-Scraper-Key in CORS allow-headers"
);

// 4. Browser code must never contain X-Scraper-Key or SCRAPER_API_KEY.
const appJs = read("app/app.js");
assert.ok(!appJs.includes("X-Scraper-Key"), "app/app.js must not reference X-Scraper-Key");
assert.ok(!appJs.includes("SCRAPER_API_KEY"), "app/app.js must not reference SCRAPER_API_KEY");

// 5. supervisord.conf [program:nginx] command syntax + live sh -c execution.
const supervisord = read("supervisord.conf");
const nginxSectionMatch = supervisord.match(/\[program:nginx\]([\s\S]*?)(?:\n\[|$)/);
assert.ok(nginxSectionMatch, "supervisord.conf must define [program:nginx]");
const cmdMatch = nginxSectionMatch[1].match(/^command=(.+)$/m);
assert.ok(cmdMatch, "[program:nginx] must have a command= line");
const rawCommand = cmdMatch[1];

// Supervisord INI rules: every '%' must be escaped as '%%' and inline comments
// start at whitespace + ';'.
assert.strictEqual(
  rawCommand.replace(/%%/g, "").includes("%"),
  false,
  "supervisord.conf command must escape every '%' as '%%'"
);
assert.strictEqual(
  /\s;/.test(rawCommand),
  false,
  "supervisord.conf command must not have whitespace immediately before ';' (INI inline comment)"
);

const unescapedCommand = rawCommand.replace(/%%/g, "%");
const shMatch = unescapedCommand.match(/^sh -c '([^']*)'$/);
assert.ok(
  shMatch,
  "[program:nginx] command must be a single-quoted sh -c '...' invocation without embedded single quotes"
);
const shScript = shMatch[1];

function runSupervisorNginxCommand(envOverrides, preExistingScraperConf = null) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wg-scraper-auth-"));
  const binDir = path.join(tmpDir, "bin");
  const nginxMarker = path.join(tmpDir, "nginx.args");
  const scraperConf = path.join(tmpDir, "scraper_auth.conf");
  const vaultConf = path.join(tmpDir, "vault_auth.conf");
  try {
    fs.mkdirSync(binDir, { mode: 0o700 });
    const fakeNginx = path.join(binDir, "nginx");
    fs.writeFileSync(
      fakeNginx,
      `#!/bin/sh\nprintf '%s\\n' "$*" > "${nginxMarker}"\nexit 0\n`,
      { mode: 0o700 }
    );
    if (preExistingScraperConf !== null) {
      fs.writeFileSync(scraperConf, preExistingScraperConf, { mode: 0o600 });
    }

    const patchedScript = shScript.replaceAll("/etc/nginx/", `${tmpDir}/`);
    const vaultToken = ["vault", "fixture", process.pid].join("-");
    const env = {
      PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
      VAULT_SERVICE_TOKEN: vaultToken,
    };
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v !== undefined) env[k] = v;
    }

    const res = spawnSync("/bin/sh", ["-c", patchedScript], {
      env,
      encoding: "utf8",
    });

    const scraperExists = fs.existsSync(scraperConf);
    const scraperContent = scraperExists ? fs.readFileSync(scraperConf, "utf8") : null;
    const scraperMode = scraperExists ? fs.statSync(scraperConf).mode & 0o777 : null;
    const vaultExists = fs.existsSync(vaultConf);
    const vaultContent = vaultExists ? fs.readFileSync(vaultConf, "utf8") : null;
    const vaultMode = vaultExists ? fs.statSync(vaultConf).mode & 0o777 : null;
    const nginxRan = fs.existsSync(nginxMarker);
    const nginxArgs = nginxRan ? fs.readFileSync(nginxMarker, "utf8").trim() : null;

    return {
      status: res.status,
      stdout: res.stdout,
      stderr: res.stderr,
      scraperExists,
      scraperContent,
      scraperMode,
      vaultExists,
      vaultContent,
      vaultMode,
      nginxRan,
      nginxArgs,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 5a. Valid key (including URL-safe/base64 punctuation and % literal)
{
  const key = ["wg", process.pid, "ABC.123+/=%s"].join("_");
  const expectedVault = ["vault", "fixture", process.pid].join("-");
  const r = runSupervisorNginxCommand({ SCRAPER_API_KEY: key });
  assert.strictEqual(r.status, 0, `expected exit 0, got ${r.status}: ${r.stderr}`);
  assert.strictEqual(r.scraperContent, `proxy_set_header X-Scraper-Key "${key}";\n`);
  assert.strictEqual(r.scraperMode, 0o600, "scraper_auth.conf must be mode 0600");
  assert.strictEqual(r.vaultContent, `proxy_set_header Authorization "Bearer ${expectedVault}";\n`);
  assert.strictEqual(r.vaultMode, 0o600, "vault_auth.conf must be mode 0600");
  assert.strictEqual(r.nginxRan, true, "nginx should be exec'd");
  assert.strictEqual(r.nginxArgs, "-g daemon off;");
}

// 5b. CR/LF stripped (trailing and embedded)
{
  const crlfVal = ["ab", "\r", "cd", "\n", "ef", "\r\n"].join("");
  const r = runSupervisorNginxCommand({ SCRAPER_API_KEY: crlfVal });
  assert.strictEqual(r.status, 0, `expected exit 0, got ${r.status}: ${r.stderr}`);
  assert.strictEqual(r.scraperContent, 'proxy_set_header X-Scraper-Key "abcdef";\n');
  assert.strictEqual(r.scraperMode, 0o600);
  assert.strictEqual(r.nginxRan, true);
}

// 5c. Empty, unset, and CRLF-only produce an empty scraper_auth.conf so include succeeds
for (const [label, val] of [
  ["empty", ""],
  ["unset", undefined],
  ["crlf-only", "\r\n\n\r"],
]) {
  const r = runSupervisorNginxCommand(
    { SCRAPER_API_KEY: val },
    'proxy_set_header X-Scraper-Key "stale";\n'
  );
  assert.strictEqual(r.status, 0, `${label}: expected exit 0, got ${r.status}: ${r.stderr}`);
  assert.strictEqual(r.scraperExists, true, `${label}: scraper_auth.conf must exist`);
  assert.strictEqual(r.scraperContent, "", `${label}: scraper_auth.conf must be empty`);
  assert.strictEqual(r.scraperMode, 0o600, `${label}: scraper_auth.conf must be mode 0600`);
  assert.strictEqual(r.nginxRan, true, `${label}: nginx should be exec'd`);
}

// 5d. Unsafe nginx syntax characters rejected without echoing secret or launching nginx
for (const bad of ['bad"key', "bad;key", "bad\\key", "bad$key"]) {
  const r = runSupervisorNginxCommand(
    { SCRAPER_API_KEY: bad },
    'proxy_set_header X-Scraper-Key "stale";\n'
  );
  assert.notStrictEqual(r.status, 0, `expected non-zero exit for ${JSON.stringify(bad)}`);
  assert.strictEqual(r.nginxRan, false, `nginx must not start for ${JSON.stringify(bad)}`);
  assert.strictEqual(r.scraperExists, false, `stale scraper_auth.conf must be cleared for ${JSON.stringify(bad)}`);
  assert.ok(!r.stdout.includes(bad) && !r.stderr.includes(bad), "error output must never echo the key");
}

// 6. deploy.sh defines EXTRA_SSH_SYNC() before sourcing deploy-kit/lib.sh and
//    idempotently upserts SCRAPER_API_KEY with umask 077 + chmod 600 without echoing.
const deploySh = read("deploy.sh");
const syncIdx = deploySh.indexOf("EXTRA_SSH_SYNC()");
const sourceIdx = deploySh.indexOf('source "${SCRIPT_DIR}/../../../deploy-kit/lib.sh"');
assert.notStrictEqual(syncIdx, -1, "deploy.sh must define EXTRA_SSH_SYNC()");
assert.notStrictEqual(sourceIdx, -1, "deploy.sh must source deploy-kit/lib.sh");
assert.ok(syncIdx < sourceIdx, "EXTRA_SSH_SYNC() must be defined before sourcing deploy-kit/lib.sh");
assert.ok(
  deploySh.includes("${DEPLOY_COMPOSE_ROOT:-/volume1/docker}/scraper-service/scraper-api.key"),
  "EXTRA_SSH_SYNC must read ${DEPLOY_COMPOSE_ROOT:-/volume1/docker}/scraper-service/scraper-api.key"
);

{
  const syntaxCheck = spawnSync("bash", ["-n", path.join(rootDir, "deploy.sh")], { encoding: "utf8" });
  assert.strictEqual(syntaxCheck.status, 0, `bash -n deploy.sh failed: ${syntaxCheck.stderr}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wg-deploy-sync-"));
  try {
    const composeRoot = path.join(tmpDir, "docker");
    const scraperDir = path.join(composeRoot, "scraper-service");
    const appDir = path.join(composeRoot, "youtube-wallgarden");
    const keyFile = path.join(scraperDir, "scraper-api.key");
    const envFile = path.join(appDir, ".env");
    fs.mkdirSync(scraperDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });

    const deployPrefix = deploySh.slice(0, sourceIdx);
    const runExtraSync = () =>
      spawnSync(
        "bash",
        [
          "-euo",
          "pipefail",
          "-c",
          `
          info() { printf 'INFO: %s\\n' "$1"; }
          ok()   { printf 'OK: %s\\n' "$1"; }
          warn() { printf 'WARN: %s\\n' "$1"; }
          ssh()  { local _host="$1"; shift; sh -c "$1"; }
          DEPLOY_SSH_HOST="mock-nas"
          DEPLOY_COMPOSE_ROOT="${composeRoot}"
          DEPLOY_COMPOSE_DIR="${appDir}"
          ${deployPrefix}
          EXTRA_SSH_SYNC
          `,
        ],
        { encoding: "utf8" }
      );

    // 6a. Missing key file -> warns and returns 0, preserves .env
    fs.writeFileSync(envFile, "MONGO_URI=mongodb://x\n", { mode: 0o644 });
    let r = runExtraSync();
    assert.strictEqual(r.status, 0, `missing key failed: ${r.stderr}`);
    assert.strictEqual(fs.readFileSync(envFile, "utf8"), "MONGO_URI=mongodb://x\n");
    assert.match(r.stdout, /WARN:/);

    // 6b. Initial insert (even when .env has no trailing newline) + strips CR/LF + mode 0600 + no echo
    const alphaVal = ["fixture", "alpha", process.pid].join("-");
    const betaVal = ["fixture", "beta", process.pid].join("-");
    fs.writeFileSync(envFile, "MONGO_URI=mongodb://x\nSCRAPER_API_KEY_EXTRA=keep", { mode: 0o644 });
    fs.writeFileSync(keyFile, `${alphaVal}\r\n`, { mode: 0o600 });
    r = runExtraSync();
    assert.strictEqual(r.status, 0, `initial insert failed: ${r.stderr}`);
    assert.strictEqual(
      fs.readFileSync(envFile, "utf8"),
      `MONGO_URI=mongodb://x\nSCRAPER_API_KEY_EXTRA=keep\nSCRAPER_API_KEY=${alphaVal}\n`
    );
    assert.strictEqual(fs.statSync(envFile).mode & 0o777, 0o600);
    assert.ok(!r.stdout.includes(alphaVal) && !r.stderr.includes(alphaVal));

    // 6c. Idempotent upsert replaces prior key without duplicating lines
    fs.writeFileSync(keyFile, `${betaVal}\n`, { mode: 0o600 });
    r = runExtraSync();
    assert.strictEqual(r.status, 0, `upsert failed: ${r.stderr}`);
    assert.strictEqual(
      fs.readFileSync(envFile, "utf8"),
      `MONGO_URI=mongodb://x\nSCRAPER_API_KEY_EXTRA=keep\nSCRAPER_API_KEY=${betaVal}\n`
    );
    assert.strictEqual(fs.statSync(envFile).mode & 0o777, 0o600);
    assert.ok(!r.stdout.includes(betaVal) && !r.stderr.includes(betaVal));

    // 6d. CRLF-only key -> warns, leaves .env untouched
    fs.writeFileSync(keyFile, "\r\n", { mode: 0o600 });
    r = runExtraSync();
    assert.strictEqual(r.status, 0, `crlf-only key failed: ${r.stderr}`);
    assert.strictEqual(
      fs.readFileSync(envFile, "utf8"),
      `MONGO_URI=mongodb://x\nSCRAPER_API_KEY_EXTRA=keep\nSCRAPER_API_KEY=${betaVal}\n`
    );

    // 6e. Invalid key -> fails non-zero, preserves existing .env, does not echo key
    const invalidVal = ["bad", '"', "fixture", process.pid].join("");
    fs.writeFileSync(keyFile, `${invalidVal}\n`, { mode: 0o600 });
    r = runExtraSync();
    assert.notStrictEqual(r.status, 0, "invalid key must fail EXTRA_SSH_SYNC");
    assert.strictEqual(
      fs.readFileSync(envFile, "utf8"),
      `MONGO_URI=mongodb://x\nSCRAPER_API_KEY_EXTRA=keep\nSCRAPER_API_KEY=${betaVal}\n`
    );
    assert.ok(!r.stdout.includes(invalidVal) && !r.stderr.includes(invalidVal));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log("All scraper-auth wiring tests passed.");
