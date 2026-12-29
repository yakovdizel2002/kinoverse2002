import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
const exec = promisify(execFile);
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "wc-audit-test-"));
try {
  const mock = path.join(temp, "mock.mjs");
  await fs.writeFile(mock, `globalThis.fetch=async input=>{
    const u=String(input);
    if (/\\.(mp4|m3u8)(?:$|[?#])/.test(u)) throw Error('Media requested');
    if (u.includes('/api/hdrezka')) return Response.json({url:'https://cdn.example/secret.m3u8?token=PRIVATE'});
    if (u.includes('/api/title') || u.includes('/health')) return Response.json({kind:'movie',ok:true});
    return new Response('hls: "https://cdn.example/secret.m3u8?token=PRIVATE"');
  };`);
  const args = ["--import", mock, "deployment/audit-playback.mjs", "--output", path.join(temp, "report"), "--limit", "1"];
  const first = await exec(process.execPath, args);
  assert.match(first.stdout, /1\/4513/);
  const second = await exec(process.execPath, args);
  assert.match(second.stdout, /2\/4513/);
  const summary = JSON.parse(await fs.readFile(path.join(temp, "report/summary.json")));
  assert.equal(summary.checked, 2); assert.equal(summary.remaining, 4511);
  assert.equal(summary.metadataResolved, 2);
  assert.equal(summary.sources.hdrezka.checked, 2);
  assert.equal(summary.sources.hdrezka.resolved, 2);
  assert.equal(summary.sources.kinogo.checked, 2);
  assert.equal(summary.sources.kodik.checked, 2);
  const results = await fs.readFile(path.join(temp, "report/results.jsonl"), "utf8");
  assert.doesNotMatch(results, /PRIVATE|cdn.example|secret/);
  assert.match(results, /resolved_metadata/);
  for (const line of results.trim().split("\n")) {
    const row = JSON.parse(line);
    assert.ok(row.attempts.some(a => a.source === "kodik"), "Must continue after the first successful source");
  }
  assert.match(await fs.readFile(path.join(temp, "report/source-errors.csv"), "utf8"), /kodik/);
  console.log("Audit manifest, bounded run, resume, private URL stripping and incomplete counts passed");
} finally { await fs.rm(temp, { recursive: true, force: true }); }
