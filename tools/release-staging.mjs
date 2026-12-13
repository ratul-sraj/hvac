#!/usr/bin/env node
// Manual, isolated staging release with a temporary snapshot and automatic rollback.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bucket = process.env.SITE_BUCKET || '';
const region = process.env.AWS_REGION || 'ap-south-1';
const distribution = process.env.DISTRIBUTION_ID || '';
const url = process.env.STAGING_URL || '';
const awsCli = process.env.AWS_CLI || 'aws';
const awsPrefix = process.env.AWS_CLI_PREFIX ? [process.env.AWS_CLI_PREFIX] : [];

function checkConfig() {
  if (!/^loadlens-stage-[a-z0-9-]+$/.test(bucket)) throw new Error('SITE_BUCKET must name a dedicated loadlens-stage-* bucket');
  if (!url || (!/^https:\/\//.test(url) && !/^http:\/\/127\.0\.0\.1(?::\d+)?\//.test(url))) throw new Error('STAGING_URL must be an https URL (localhost is allowed for tests)');
}

function aws(args) {
  const result = spawnSync(awsCli, [...awsPrefix, ...args, '--region', region, '--no-cli-pager'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`AWS CLI failed (${result.status}): ${args.slice(0, 3).join(' ')}`);
  return result.stdout.trim();
}

function collectFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.') || ['node_modules', 'tests', 'infra'].includes(entry.name)) return [];
    const rel = path.posix.join(prefix, entry.name);
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectFiles(abs, rel);
    return [rel];
  });
}

function siteFiles(dir) {
  const allowDirs = new Set(['css', 'js', 'vendor', 'img', 'samples']);
  const rootFiles = new Set(['favicon.svg', 'robots.txt', 'sitemap.xml', 'llms.txt', 'openapi.json', 'a538267c22d3d06f0d9dda2d2e87746e.txt']);
  const files = collectFiles(dir).filter(file => {
    const first = file.split('/')[0];
    return (file.endsWith('.html') && !file.includes('/')) || rootFiles.has(file) || allowDirs.has(first);
  });
  if (fs.existsSync(path.join(dir, 'tests/samples/sample-plan.pdf'))) files.push('tests/samples/sample-plan.pdf');
  return files;
}

function metadata(key) {
  if (key.endsWith('.html')) return ['text/html; charset=utf-8', 'no-cache'];
  if (key === 'favicon.svg') return ['image/svg+xml', 'public, max-age=86400'];
  if (key === 'sitemap.xml') return ['application/xml', 'no-cache'];
  if (key === 'openapi.json') return ['application/json', 'no-cache'];
  if (['robots.txt', 'llms.txt'].includes(key) || key.endsWith('.txt')) return ['text/plain; charset=utf-8', 'no-cache'];
  if (key.startsWith('css/')) return ['text/css; charset=utf-8', 'public, max-age=0, must-revalidate'];
  if (key.startsWith('js/')) return ['text/javascript; charset=utf-8', 'public, max-age=0, must-revalidate'];
  if (key.startsWith('vendor/') && /\.(mjs|js)$/.test(key)) return ['text/javascript; charset=utf-8', 'public, max-age=0, must-revalidate'];
  if (key.startsWith('vendor/') && key.endsWith('.gz')) return ['application/gzip', 'public, max-age=0, must-revalidate'];
  if (key.startsWith('img/') && key.endsWith('.png')) return ['image/png', 'public, max-age=86400'];
  if (key.startsWith('img/') && key.endsWith('.svg')) return ['image/svg+xml', 'public, max-age=86400'];
  if (key.endsWith('.pdf')) return ['application/pdf', 'public, max-age=86400'];
  return [undefined, key.startsWith('img/') ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate'];
}

function uploadTree(dir, files, attempted = []) {
  for (const key of files) {
    const [contentType, cacheControl] = metadata(key);
    const args = ['s3', 'cp', path.join(dir, ...key.split('/')), `s3://${bucket}/${key}`];
    if (contentType) args.push('--content-type', contentType);
    args.push('--cache-control', cacheControl);
    attempted.push(key);
    aws(args);
  }
}

function invalidate() {
  if (!distribution) return;
  const id = aws(['cloudfront', 'create-invalidation', '--distribution-id', distribution, '--paths', '/*', '--query', 'Invalidation.Id', '--output', 'text']);
  if (!id) throw new Error('CloudFront did not return an invalidation id');
  aws(['cloudfront', 'wait', 'invalidation-completed', '--distribution-id', distribution, '--id', id]);
}

async function smoke() {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'tools/smoke-studio.mjs'), url], { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`Staging smoke check failed (${code})`)));
  });
}

async function main() {
  checkConfig();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loadlens-staging-'));
  const snapshot = path.join(temp, 'snapshot');
  const publish = path.join(temp, 'publish');
  fs.mkdirSync(snapshot);
  fs.mkdirSync(publish);
  let captured = false;
  const attempted = [];
  try {
    aws(['s3', 'sync', `s3://${bucket}/`, snapshot]);
    captured = true;
    const files = siteFiles(root);
    for (const key of files) {
      const destination = path.join(publish, ...key.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(root, ...key.split('/')), destination);
    }
    uploadTree(publish, files, attempted);
    invalidate();
    await smoke();
    console.log(`Staging smoke passed: ${url}`);
  } catch (error) {
    if (captured) {
      console.error(`Staging release failed; restoring s3://${bucket}/ from the pre-release snapshot.`);
      try {
        const oldFiles = new Set(collectFiles(snapshot));
        for (const key of [...new Set(attempted)].reverse()) {
          if (oldFiles.has(key)) {
            uploadTree(snapshot, [key]);
          } else {
            aws(['s3', 'rm', `s3://${bucket}/${key}`]);
          }
        }
        invalidate();
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Staging release and automatic rollback both failed');
      }
    }
    throw error;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message || error);
  process.exitCode = 1;
});
