// The bundle URL carries the only cache-bust nginx honours: *.js is served
// `max-age=31536000, immutable`, so a changed app.js behind an unchanged ?v=
// is invisible to every returning browser. This suite makes that drift a red
// test: change app/app.js and you must bump the pin and this manifest together.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const root = new URL("../", import.meta.url);
const read = p => fs.readFileSync(new URL(p, root), "utf8");

const manifest = JSON.parse(read("app/asset-version.json"));
const html = read("app/index.html");
const pin = html.match(/app\.min\.js\?v=([^"']+)/);

assert.ok(pin, "index.html must reference app.min.js with a ?v= cache-bust pin");
assert.equal(pin[1], manifest.version, "index.html pin and app/asset-version.json version diverged");
assert.equal(manifest.asset, "app.min.js", "manifest must describe the script bundle");

const digest = crypto.createHash("sha256").update(read("app/app.js")).digest("hex");
assert.equal(
    manifest.sha256,
    digest,
    "app/app.js changed: bump index.html ?v= and app/asset-version.json (version + sha256) in the same commit",
);

process.stdout.write(`Asset pin ${manifest.version} matches app/app.js sha256 ${digest.slice(0, 12)}.\n`);
