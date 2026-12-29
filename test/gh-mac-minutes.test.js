'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BIN = path.join(__dirname, '..', 'gh-mac-minutes');
const FIXTURE = path.join(__dirname, 'fixtures', 'sample-repo.json');
const lib = require(BIN);

test('classifyMacJob maps standard, Intel, large, xlarge, self-hosted, and non-Mac labels', () => {
  assert.equal(lib.classifyMacJob(['ubuntu-latest']), null);
  assert.equal(lib.classifyMacJob(['windows-2025']), null);
  assert.equal(lib.classifyMacJob(['self-hosted', 'linux']), null);

  const std = lib.classifyMacJob(['macos-latest']);
  assert.equal(std.sku, 'actions_macos');
  assert.equal(std.ratePerMin, 0.062);
  assert.equal(std.freeOnPublic, true);

  const mixedCase = lib.classifyMacJob(['macOS-26']);
  assert.equal(mixedCase.label, 'macos-26');
  assert.equal(mixedCase.sku, 'actions_macos');

  const xcode = lib.classifyMacJob(['xcode-27']);
  assert.equal(xcode.sku, 'actions_macos');
  assert.equal(xcode.ratePerMin, 0.062);

  const intel = lib.classifyMacJob(['macos-26-intel']);
  assert.equal(intel.tierKey, 'standard_intel');
  assert.equal(intel.ratePerMin, 0.062);
  assert.equal(intel.freeOnPublic, true);

  const large = lib.classifyMacJob(['macos-26-large']);
  assert.equal(large.sku, 'macos_l');
  assert.equal(large.ratePerMin, 0.077);
  assert.equal(large.freeOnPublic, false);

  const xlarge = lib.classifyMacJob(['xcode-27-xlarge']);
  assert.equal(xlarge.sku, 'macos_xl');
  assert.equal(xlarge.ratePerMin, 0.102);
  assert.equal(xlarge.freeOnPublic, false);

  const selfHosted = lib.classifyMacJob(['self-hosted', 'macOS', 'ARM64']);
  assert.equal(selfHosted.githubHosted, false);
  assert.equal(selfHosted.ratePerMin, 0);
});

test('billedMinutesForDurationMs rounds partial minutes up like GitHub', () => {
  assert.equal(lib.billedMinutesForDurationMs(0), 0);
  assert.equal(lib.billedMinutesForDurationMs(1000), 1);
  assert.equal(lib.billedMinutesForDurationMs(60000), 1);
  assert.equal(lib.billedMinutesForDurationMs(60001), 2);
  // Cross-midnight 13m 15s = 795,000 ms -> 14 billed minutes
  assert.equal(lib.billedMinutesForDurationMs(795000), 14);
});

test('sample fixture handles reruns, job over midnight, job that never got a Mac, self-hosted, and overlap', () => {
  const dataset = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const res = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });

  // Executed GitHub-hosted Mac jobs:
  // 2001 (attempt 1, 4m12s -> 5 min @ $0.062 = $0.31)
  // 2002 (attempt 2 rerun, 6m01s -> 7 min @ $0.062 = $0.434)
  // 2004 (over midnight, 13m15s -> 14 min @ $0.062 = $0.868)
  // 2007 (macos-26-large, 9m50s -> 10 min @ $0.077 = $0.77)
  // 2008 (xcode-27-xlarge, 5m00s -> 5 min @ $0.102 = $0.51)
  assert.equal(res.counts.githubMacJobs, 5);
  assert.equal(res.counts.neverGotMacJobs, 1);
  assert.equal(res.counts.skippedMacJobs, 1);
  assert.equal(res.counts.selfHostedMacJobs, 1);
  assert.equal(res.counts.selfHostedBilledMinutes, 8);
  assert.equal(res.counts.nonMacJobs, 1);
  assert.equal(res.counts.rerunMacJobs, 1);
  assert.equal(res.counts.rerunBilledMinutes, 7);

  assert.equal(res.usage.billedMinutes, 5 + 7 + 14 + 10 + 5);
  assert.equal(res.usage.billableUsd, 2.89);

  // Wait times: [10, 15, 30, 60, 130] -> median 30s, p90 (ceil(4.5)-1 = idx 4) = 130s
  assert.equal(res.wait.medianSeconds, 30);
  assert.equal(res.wait.p90Seconds, 130);
  assert.equal(res.wait.maxSeconds, 130);

  // Jobs 2007 (14:00:10-14:10:00) and 2008 (14:00:15-14:05:15) overlap for 5.0 min
  assert.equal(res.concurrency.peak, 2);
  assert.equal(res.concurrency.overlapMinutes, 5);
  // Both 2007 and 2008 arrived at 14:00:00 with <= 15s wait; 1 Mac would queue 2008 for 9m50s, so needs 2 Macs
  assert.equal(res.concurrency.macsNeededNoLongerWait, 2);

  // Small repo -> GitHub is cheaper
  assert.equal(res.verdict.code, 'github_cheaper');

  // Rented hosts list includes Roomier and does not place it first
  const hostNames = res.comparison.rentedHosts.map((h) => h.name);
  assert.ok(hostNames.includes('Roomier'));
  assert.notEqual(hostNames[0], 'Roomier');
  assert.equal(res.verdict.summary.includes('Roomier'), false);
});

test('public repository with standard Mac runners says free, stay there', () => {
  const dataset = {
    scope: 'repo',
    target: 'open/project',
    reposTotal: 1,
    reposCapped: false,
    repos: [
      {
        nameWithOwner: 'open/project',
        isPrivate: false,
        runsTotalCount: 1,
        runsScanned: 1,
        runsCapped: false,
        runs: [
          {
            id: 1,
            name: 'CI',
            run_attempt: 1,
            jobs: [
              {
                id: 11,
                workflow_name: 'CI',
                status: 'completed',
                conclusion: 'success',
                created_at: '2026-12-20T12:00:00Z',
                started_at: '2026-12-20T12:01:00Z',
                completed_at: '2026-12-20T12:21:00Z',
                labels: ['macos-26'],
                runner_id: 1,
                runner_name: 'GitHub Actions 1',
              },
            ],
          },
        ],
      },
    ],
  };

  const pub = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });
  assert.equal(pub.usage.billableUsd, 0);
  assert.equal(pub.verdict.code, 'public_free');
  assert.match(pub.verdict.summary, /free on github, stay there/i);

  const asPriv = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: true });
  assert.equal(asPriv.usage.billableUsd, 1.24);
  assert.equal(asPriv.verdict.code, 'github_cheaper');
});

test('heavy private workload recommends own or rented Mac without naming Roomier in verdict', () => {
  const jobs = [];
  // 200 sequential 20-minute jobs = 4,000 billed min = $248/mo on 1 Mac
  const base = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < 200; i += 1) {
    const start = base + i * 3 * 3600 * 1000;
    jobs.push({
      id: 9000 + i,
      workflow_name: 'iOS CI',
      status: 'completed',
      conclusion: 'success',
      created_at: new Date(start - 20000).toISOString(),
      started_at: new Date(start).toISOString(),
      completed_at: new Date(start + 20 * 60000).toISOString(),
      labels: ['xcode-27'],
      runner_id: 700 + i,
      runner_name: `GitHub Actions ${700 + i}`,
    });
  }
  const dataset = {
    scope: 'repo',
    target: 'acme/heavy-ios',
    reposTotal: 1,
    reposCapped: false,
    repos: [
      {
        nameWithOwner: 'acme/heavy-ios',
        isPrivate: true,
        runsTotalCount: 200,
        runsScanned: 200,
        runsCapped: false,
        runs: [{ id: 1, name: 'iOS CI', run_attempt: 1, jobs }],
      },
    ],
  };

  const res = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });
  assert.equal(res.usage.billedMinutes, 4000);
  assert.equal(res.usage.monthlyGithubUsd, 248);
  assert.equal(res.concurrency.peak, 1);
  assert.equal(res.concurrency.macsNeededNoLongerWait, 1);
  assert.equal(res.verdict.code, 'own_or_rent_cheaper');
  assert.equal(res.verdict.summary.includes('Roomier'), false);
});

test('mapGhError gives plain guidance on auth, permissions, rate limit, and 404', () => {
  assert.match(lib.mapGhError('HTTP 401: Bad credentials').message, /gh auth login/);
  assert.match(lib.mapGhError('HTTP 403: Resource not accessible by integration').message, /permission/);
  assert.match(lib.mapGhError('HTTP 403: API rate limit exceeded').message, /rate limit/i);
  assert.match(lib.mapGhError('HTTP 404: Not Found').message, /not found/i);
});

test('CLI runs end-to-end against fixture in text and --json modes', () => {
  const textOut = execFileSync(process.execPath, [BIN, '--fixtures', FIXTURE], { encoding: 'utf8' });
  assert.match(textOut, /gh mac-minutes: acme\/ios-app \(private\)/);
  assert.match(textOut, /41 billed min/);
  assert.match(textOut, /1 Mac job never got a runner/);
  assert.match(textOut, /GitHub is cheaper/);

  const jsonOut = execFileSync(process.execPath, [BIN, '--fixtures', FIXTURE, '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.usage.billedMinutes, 41);
  assert.equal(parsed.counts.neverGotMacJobs, 1);
  assert.equal(parsed.pricingCheckedDate, '2026-12-29');
});
