import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loadlens-release-'));
const log = path.join(temp, 'aws.jsonl');
const mock = path.join(temp, 'mock-aws.mjs');
fs.writeFileSync(mock, `
import fs from 'node:fs'; import path from 'node:path';
const a=process.argv.slice(2); fs.appendFileSync(process.env.AWS_MOCK_LOG, JSON.stringify(a)+'\\n');
if(a[0]==='s3'&&a[1]==='sync'&&a[2].startsWith('s3://')){fs.mkdirSync(a[3],{recursive:true});fs.writeFileSync(path.join(a[3],'index.html'),'old staging copy');}
if(a[0]==='cloudfront'&&a[1]==='create-invalidation')console.log('I123');
`);

function serve(status) {
  const server = http.createServer((req, res) => {
    if (status !== 200) { res.writeHead(status).end('mock failure'); return; }
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1);
    const file = path.join(root, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': name.endsWith('.html') ? 'text/html' : 'text/javascript' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

function run(url, bucket = 'loadlens-stage-fixture') {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(root, 'tools/release-staging.mjs')], {
      env: { ...process.env, AWS_CLI: process.execPath, AWS_CLI_PREFIX: mock, AWS_MOCK_LOG: log,
        SITE_BUCKET: bucket, STAGING_URL: url, DISTRIBUTION_ID: 'E-STAGE', AWS_REGION: 'ap-south-1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', x => stdout += x); child.stderr.on('data', x => stderr += x);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

try {
  let instance = await serve(200);
  let result = await run(instance.url);
  instance.server.close();
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  let calls = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(calls[0][1], 'sync', 'snapshot runs before any upload');
  assert.ok(calls.some(args => args[1] === 'cp' && args[3] === 's3://loadlens-stage-fixture/app.html'));
  assert.ok(calls.some(args => args[1] === 'cp' && args[3] === 's3://loadlens-stage-fixture/tests/samples/sample-plan.pdf'));
  assert.ok(calls.some(args => args[1] === 'cp' && args[3] === 's3://loadlens-stage-fixture/samples/level-11-floor-plan.pdf'));
  assert.ok(calls.some(args => args[0] === 'cloudfront' && args.includes('E-STAGE')));
  assert.ok(calls.some(args => args[0] === 'cloudfront' && args[1] === 'wait'), 'smoke starts after invalidation finishes');

  fs.writeFileSync(log, '');
  instance = await serve(503);
  result = await run(instance.url);
  instance.server.close();
  assert.notEqual(result.status, 0, 'failed smoke must fail the release');
  calls = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.ok(calls.some(args => args[0] === 's3' && args[1] === 'rm' && args[2].startsWith('s3://loadlens-stage-fixture/')), 'failed smoke removes only a new candidate key');
  assert.ok(calls.some(args => args[1] === 'cp' && args[3] === 's3://loadlens-stage-fixture/index.html'), 'failed smoke restores snapshot bytes');
  assert.ok(calls.filter(args => args[0] === 'cloudfront').length >= 1, 'rollback refreshes the edge');

  fs.writeFileSync(log, '');
  result = await run('https://stage.invalid/', 'loadlens-site-production');
  assert.notEqual(result.status, 0, 'production bucket must be rejected');
  assert.equal(fs.readFileSync(log, 'utf8'), '', 'unsafe target must not call AWS');
  console.log('PASS mocked staging success, failed-smoke rollback, and target guard');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
