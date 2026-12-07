/**
 * Automated Resilience & Stress Test Suite (Offline-Tagflow)
 *
 * Usage: npx tsx scripts/stress-test.ts
 * Non-destructive: cleans up any temporary DB rows and mock servers after running.
 */
import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

for (const l of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([^#=]+)=(.*)$/);
  if (m) process.env[m[1].trim()] = m[2].trim();
}

const BASE_URL = process.env.STRESS_BASE_URL || 'http://127.0.0.1:3000';

async function main() {
  const { default: pool } = await import('../lib/db');
  const { createSessionToken, SESSION_COOKIE_NAME } = await import('../lib/auth');
  const { expireStaleDetectionJobs } = await import('../lib/queue');
  const { checkRateLimit } = await import('../lib/rate-limit');
  const { runVisionTask } = await import('../lib/ai-providers');

  const userRes = await pool.query("SELECT id FROM users WHERE role='SUPERADMIN' ORDER BY created_at ASC LIMIT 1");
  const adminId = userRes.rows[0]?.id as string | undefined;
  assert(adminId, 'Expected at least 1 SUPERADMIN user in DB');
  const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken(adminId)}`;

  // ── 1. Heartbeat & Zombie Recovery Safety Test ──────────────────────────
  console.log('\n[1/5] Running 12-min Heartbeat & Zombie Recovery test...');
  const docRes = await pool.query('SELECT id, project_id FROM documents ORDER BY created_at DESC LIMIT 1');
  const sampleDoc = docRes.rows[0] as { id: string; project_id: string } | undefined;
  assert(sampleDoc, 'Expected at least 1 document in DB');

  const testIds = {
    aliveSlow: uuidv4(),
    deadProc: uuidv4(),
    validQueued: uuidv4(),
    deadQueued: uuidv4(),
    completedOld: uuidv4(),
  };

  try {
    await pool.query(
      `INSERT INTO detection_jobs (id, document_id, project_id, status, started_at, heartbeat_at, created_at)
       VALUES
         ($1, $6, $7, 'PROCESSING', NOW() - INTERVAL '25 minutes', NOW() - INTERVAL '20 seconds', NOW() - INTERVAL '25 minutes'),
         ($2, $6, $7, 'PROCESSING', NOW() - INTERVAL '25 minutes', NOW() - INTERVAL '13 minutes', NOW() - INTERVAL '25 minutes'),
         ($3, $6, $7, 'QUEUED',     NULL,                      NOW() - INTERVAL '10 minutes', NOW() - INTERVAL '10 minutes'),
         ($4, $6, $7, 'QUEUED',     NULL,                      NULL,                          NOW() - INTERVAL '16 minutes'),
         ($5, $6, $7, 'COMPLETED',  NOW() - INTERVAL '2 days',   NOW() - INTERVAL '2 days',     NOW() - INTERVAL '2 days')`,
      [
        testIds.aliveSlow,
        testIds.deadProc,
        testIds.validQueued,
        testIds.deadQueued,
        testIds.completedOld,
        sampleDoc.id,
        sampleDoc.project_id,
      ],
    );

    await expireStaleDetectionJobs();

    const checkRes = await pool.query<{ id: string; status: string }>(
      'SELECT id, status FROM detection_jobs WHERE id = ANY($1::uuid[])',
      [Object.values(testIds)],
    );
    const statusMap = new Map(checkRes.rows.map((r) => [r.id, r.status]));
    assert.strictEqual(statusMap.get(testIds.aliveSlow), 'PROCESSING', 'Active job with fresh 20s heartbeat must NOT fail');
    assert.strictEqual(statusMap.get(testIds.deadProc), 'FAILED', 'Job silent for >12m must be marked FAILED');
    assert.strictEqual(statusMap.get(testIds.validQueued), 'QUEUED', 'Queued job <15m must stay QUEUED');
    assert.strictEqual(statusMap.get(testIds.deadQueued), 'FAILED', 'Queued job >15m must be marked FAILED');
    assert.strictEqual(statusMap.get(testIds.completedOld), 'COMPLETED', 'COMPLETED job must never be touched');
    console.log('  PASS: Heartbeat safety verified across all 5 states');
  } finally {
    await pool.query('DELETE FROM detection_jobs WHERE id = ANY($1::uuid[])', [Object.values(testIds)]);
  }

  // ── 2. Rate-Limiter Memory Cap Stress ───────────────────────────────────
  console.log('\n[2/5] Running Rate-Limiter memory cap stress (15,000 keys)...');
  for (let i = 0; i < 15_000; i++) {
    const res = checkRateLimit(`stress-ip-${i}`, 5, 60_000);
    assert.strictEqual(res.allowed, true);
  }
  const blocked = (() => {
    for (let i = 0; i < 5; i++) checkRateLimit('stress-burst-target', 5, 60_000);
    return checkRateLimit('stress-burst-target', 5, 60_000);
  })();
  assert.strictEqual(blocked.allowed, false);
  console.log('  PASS: 15,000 keys handled & burst accurately throttled');

  // ── 3. Chaos HTTP 429/503 Retry & Truncated JSON Salvage under Concurrency ──
  console.log('\n[3/5] Running Chaos HTTP 429/503 + JSON Salvage under concurrency=6...');
  const attemptCounts = new Map<string, number>();
  const chaosServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const id = req.url || '/';
      const n = (attemptCounts.get(id) || 0) + 1;
      attemptCounts.set(id, n);
      if (n === 1) {
        res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Rate limit hit' }));
        return;
      }
      if (n === 2) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Upstream temporarily unavailable' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Return truncated JSON array on 3rd attempt to prove salvage + retry recovery together
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: {
                content: '{"detections":[{"asset_tag":"V-101","asset_type":"Gate Valve"},{"asset_tag":"CUTOFF',
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => chaosServer.listen(0, '127.0.0.1', () => resolve()));
  const cAddr = chaosServer.address();
  assert(cAddr && typeof cAddr === 'object');
  try {
    const chaosResults = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        runVisionTask({
          agyPrompt: '',
          apiPrompt: `Chaos region ${idx}`,
          aiConfig: {
            provider: 'openai',
            geminiKey: undefined,
            openaiKey: 'chaos-key',
            anthropicKey: undefined,
            deepseekKey: undefined,
            geminiModel: 'gemini-2.5-flash',
            openaiModel: 'gpt-4o',
            openaiBaseUrl: `http://127.0.0.1:${cAddr.port}/worker-${idx}/v1`,
            anthropicModel: 'claude-sonnet-4-20250514',
            deepseekModel: 'deepseek-flash',
          },
          timeoutMs: 15_000,
        }),
      ),
    );
    for (const r of chaosResults) {
      const dets = (r.parsedJson as { detections?: Array<{ asset_tag: string }> } | null)?.detections;
      assert.strictEqual(dets?.length, 1);
      assert.strictEqual(dets?.[0]?.asset_tag, 'V-101');
    }
    console.log('  PASS: 6/6 concurrent chaos calls survived 429 + 503 + truncated JSON');
  } finally {
    chaosServer.close();
  }

  // ── 4. Live Server Check: Stampede PDF Render + 60-Request Flood + Fuzz ───
  let serverAlive = false;
  try {
    const h = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(3000) });
    serverAlive = h.ok;
  } catch {
    serverAlive = false;
  }

  if (!serverAlive) {
    console.log('\n[4-5/5] SKIPPED live HTTP stampede/flood (dev server not listening on ' + BASE_URL + ')');
    await pool.end();
    return;
  }

  console.log('\n[4/5] Running Singleflight PDF A1 Stampede test (12 concurrent uncached requests)...');
  const pdfDocRes = await pool.query(
    "SELECT id FROM documents WHERE file_type='pdf' ORDER BY created_at DESC LIMIT 1",
  );
  const pdfDocId = pdfDocRes.rows[0]?.id as string | undefined;
  assert(pdfDocId, 'Expected PDF doc in DB');
  const cacheFile = path.join(process.cwd(), 'storage', 'pages', `viewer-v2-${pdfDocId}-p1-s4.png`);
  if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile);

  const tStamp0 = Date.now();
  const stampedeResps = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const res = await fetch(`${BASE_URL}/api/documents/${pdfDocId}/pages/1/image?v=2`, {
        headers: { Cookie: cookie },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, len: buf.length, sig: buf.subarray(0, 4).toString('hex') };
    }),
  );
  const stampMs = Date.now() - tStamp0;
  const expectedLen = stampedeResps[0].len;
  for (const r of stampedeResps) {
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sig, '89504e47', 'Expected valid PNG magic header');
    assert.strictEqual(r.len, expectedLen, 'All 12 concurrent responses must be byte-identical');
  }
  console.log(`  PASS: 12/12 concurrent renders returned valid PNG (${expectedLen} bytes) in ${stampMs}ms`);

  console.log('\n[5/5] Running 60-request API flood + malformed input fuzz...');
  const endpoints = [
    `${BASE_URL}/api/health`,
    `${BASE_URL}/api/settings`,
    `${BASE_URL}/api/detection/queue`,
    `${BASE_URL}/api/detections?document_id=${pdfDocId}`,
  ];
  const floodTimes: number[] = [];
  const floodStatuses = await Promise.all(
    Array.from({ length: 60 }, async (_, idx) => {
      const t0 = Date.now();
      const res = await fetch(endpoints[idx % endpoints.length], { headers: { Cookie: cookie } });
      await res.arrayBuffer();
      floodTimes.push(Date.now() - t0);
      return res.status;
    }),
  );
  const badStatus = floodStatuses.filter((s) => s !== 200);
  assert.strictEqual(badStatus.length, 0, `Unexpected non-200 statuses: ${badStatus.join(',')}`);
  floodTimes.sort((a, b) => a - b);
  const p95 = floodTimes[Math.floor(floodTimes.length * 0.95)];

  // Fuzz invalid inputs
  const fuzz1 = await fetch(`${BASE_URL}/api/documents/${pdfDocId}/pages/-1/image`, { headers: { Cookie: cookie } });
  assert.strictEqual(fuzz1.status, 400);
  const fuzz2 = await fetch(`${BASE_URL}/api/documents/00000000-0000-0000-0000-000000000000/pages/1/image`, {
    headers: { Cookie: cookie },
  });
  assert.strictEqual(fuzz2.status, 404);
  const fuzz3 = await fetch(`${BASE_URL}/api/settings/test-provider`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ provider: 'bogus_provider' }),
  });
  assert.strictEqual(fuzz3.status, 400);

  console.log(`  PASS: 60/60 flood requests 200 OK (p95=${p95}ms), fuzz returned clean 400/404`);
  await pool.end();
}

main().catch((err) => {
  console.error('STRESS_TEST_FAILED:', err);
  process.exit(1);
});
