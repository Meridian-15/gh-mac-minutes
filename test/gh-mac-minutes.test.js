'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BIN = path.join(__dirname, '..', 'gh-mac-minutes');
const CLI = path.join(__dirname, '..', 'lib', 'cli.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'sample-repo.json');
const lib = require(CLI);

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
  assert.equal(lib.billedMinutesForDurationMs(-5000), 0);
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
  assert.equal(res.concurrency.macsNeededNoLongerWait, 2);

  // Small repo -> GitHub is cheaper
  assert.equal(res.verdict.code, 'github_cheaper');

  // Rented hosts list includes Roomier in neutral 4th position, never in verdict
  const hostNames = res.comparison.rentedHosts.map((h) => h.name);
  assert.equal(hostNames.indexOf('Roomier'), 3);
  assert.equal(res.verdict.summary.includes('Roomier'), false);
});

test('cancelled jobs with a runner are billed; cancelled jobs without a runner (runner_id 0) are not', () => {
  const dataset = {
    scope: 'repo',
    target: 'acme/cancel-test',
    reposTotal: 1,
    reposCapped: false,
    repos: [
      {
        nameWithOwner: 'acme/cancel-test',
        isPrivate: true,
        runsTotalCount: 1,
        runsScanned: 1,
        runsCapped: false,
        runs: [
          {
            id: 50,
            name: 'CI',
            run_attempt: 2,
            jobs: [
              {
                id: 501,
                run_attempt: 1,
                workflow_name: 'CI',
                status: 'completed',
                conclusion: 'cancelled',
                created_at: '2026-12-01T05:34:05Z',
                started_at: '2026-12-01T05:43:44Z',
                completed_at: '2026-12-01T05:54:02Z', // 10m 18s -> 11 billed min
                labels: ['macos-26'],
                runner_id: 1000014584,
                runner_name: 'GitHub Actions 1000014584',
              },
              {
                id: 502,
                run_attempt: 1,
                workflow_name: 'CI',
                status: 'completed',
                conclusion: 'cancelled',
                created_at: '2026-12-01T05:34:05Z',
                started_at: '2026-12-01T05:34:05Z',
                completed_at: '2026-12-01T05:53:16Z', // never got a runner
                labels: ['macos-26'],
                runner_id: 0,
                runner_name: '',
              },
            ],
          },
        ],
      },
    ],
  };

  const res = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });
  assert.equal(res.counts.githubMacJobs, 1);
  assert.equal(res.counts.neverGotMacJobs, 1);
  assert.equal(res.counts.cancelledMacJobs, 1);
  assert.equal(res.counts.cancelledBilledMinutes, 11);
  // Attempt 1 job on a run with run_attempt=2 must NOT be miscounted as a rerun
  assert.equal(res.counts.rerunMacJobs, 0);
  assert.equal(res.usage.billedMinutes, 11);
  assert.equal(res.usage.billableUsd, 0.68);
  const report = lib.renderReport(res);
  assert.match(report, /11 min from 1 cancelled job that started/);
});

test('public repository: standard Mac runners are free, larger Mac runners are billed', () => {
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
                run_attempt: 1,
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

  // Adding a larger runner on the public repo bills ONLY the larger runner
  dataset.repos[0].runs[0].jobs.push({
    id: 12,
    run_attempt: 1,
    workflow_name: 'CI',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-20T13:00:00Z',
    started_at: '2026-12-20T13:00:10Z',
    completed_at: '2026-12-20T13:10:10Z', // 10 min @ $0.102 = $1.02
    labels: ['xcode-27-xlarge'],
    runner_id: 2,
    runner_name: 'GitHub Actions 2',
  });
  const pubWithLarger = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });
  assert.equal(pubWithLarger.usage.billableUsd, 1.02);
  assert.equal(pubWithLarger.verdict.code, 'github_cheaper');
  assert.match(pubWithLarger.verdict.summary, /larger macOS runners are billed/i);
});

test('heavy private workload recommends own or rented Mac fairly without naming Roomier', () => {
  const jobs = [];
  // 200 sequential 20-minute jobs = 4,000 billed min = $248/mo on 1 Mac (beats all 5 rented hosts)
  const base = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < 200; i += 1) {
    const start = base + i * 3 * 3600 * 1000;
    jobs.push({
      id: 9000 + i,
      run_attempt: 1,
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
  assert.match(res.verdict.summary, /An own or rented Mac costs less/);
});

test('mid-range workload where only cheaper rented hosts beat GitHub says so accurately', () => {
  const jobs = [];
  // 100 sequential 16-minute jobs = 1,600 billed min = $99.20/mo on 1 Mac (cheaper than $118/$139/$165, pricier than $79.51/$85)
  const base = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < 100; i += 1) {
    const start = base + i * 5 * 3600 * 1000;
    jobs.push({
      id: 7000 + i,
      run_attempt: 1,
      workflow_name: 'iOS CI',
      status: 'completed',
      conclusion: 'success',
      created_at: new Date(start - 10000).toISOString(),
      started_at: new Date(start).toISOString(),
      completed_at: new Date(start + 16 * 60000).toISOString(),
      labels: ['macos-26'],
      runner_id: 600 + i,
      runner_name: `GitHub Actions ${600 + i}`,
    });
  }
  const dataset = {
    scope: 'repo',
    target: 'acme/mid-ios',
    reposTotal: 1,
    reposCapped: false,
    repos: [
      {
        nameWithOwner: 'acme/mid-ios',
        isPrivate: true,
        runsTotalCount: 100,
        runsScanned: 100,
        runsCapped: false,
        runs: [{ id: 1, name: 'iOS CI', run_attempt: 1, jobs }],
      },
    ],
  };

  const res = lib.analyzeDataset(dataset, { days: 30, maxRuns: 200, maxRepos: 25, asIfPrivate: false });
  assert.equal(res.usage.monthlyGithubUsd, 99.2);
  assert.equal(res.verdict.code, 'own_or_rent_cheaper');
  assert.match(res.verdict.summary, /lower-priced rented Macs/);
  assert.equal(res.verdict.summary.includes('Roomier'), false);
});

test('fetchRepoRunsAndJobs keeps per_page constant so --max-runs 150 does not repeat runs 51..100', async () => {
  const sinceMs = Date.parse('2026-12-01T00:00:00Z');
  const nowMs = Date.parse('2026-12-31T00:00:00Z');
  const allRuns = [];
  for (let i = 0; i < 200; i += 1) {
    allRuns.push({
      id: 10000 - i,
      name: 'CI',
      conclusion: 'skipped', // avoid job calls in pagination test
      created_at: new Date(nowMs - i * 3600 * 1000).toISOString(),
    });
  }

  const seenPerPages = new Set();
  const apiGet = async (endpoint) => {
    const u = new URL(`https://api.github.com/${endpoint}`);
    const perPage = Number(u.searchParams.get('per_page'));
    const page = Number(u.searchParams.get('page'));
    seenPerPages.add(perPage);
    const start = (page - 1) * perPage;
    return {
      total_count: allRuns.length,
      workflow_runs: allRuns.slice(start, start + perPage),
    };
  };

  const repoData = await lib.fetchRepoRunsAndJobs(
    { nameWithOwner: 'acme/app', isPrivate: true },
    sinceMs,
    nowMs,
    150,
    { apiGet },
  );

  assert.deepEqual(Array.from(seenPerPages), [100]);
  assert.equal(repoData.runsScanned, 150);
  assert.equal(repoData.runsTotalCount, 200);
  assert.equal(repoData.runsCapped, true);
  assert.equal(new Set(repoData.runs.map((r) => r.id)).size, 150);
  assert.equal(repoData.runs[0].id, 10000);
  assert.equal(repoData.runs[149].id, 10000 - 149);
});

test('fetchRepoRunsAndJobs slices past GitHub 1,000-run filtered-list cap', async () => {
  const sinceMs = Date.parse('2026-12-01T00:00:00Z');
  const nowMs = Date.parse('2026-12-31T00:00:00Z');
  const allRuns = [];
  // 1,250 runs spaced 30 minutes apart, newest first
  for (let i = 0; i < 1250; i += 1) {
    allRuns.push({
      id: 50000 - i,
      name: 'CI',
      conclusion: 'skipped',
      created_at: new Date(nowMs - i * 30 * 60 * 1000).toISOString(),
    });
  }

  const queries = [];
  const apiGet = async (endpoint) => {
    const u = new URL(`https://api.github.com/${endpoint}`);
    const perPage = Number(u.searchParams.get('per_page'));
    const page = Number(u.searchParams.get('page'));
    const created = u.searchParams.get('created');
    queries.push({ page, perPage, created });
    const [startStr, endStr] = created.split('..');
    const startMs = Date.parse(startStr);
    const endMs = Date.parse(endStr);
    const matching = allRuns.filter((r) => {
      const t = Date.parse(r.created_at);
      return t >= startMs && t <= endMs;
    });
    // Simulate GitHub API returning empty beyond result 1,000
    const offset = (page - 1) * perPage;
    if (offset >= 1000) {
      return { total_count: 0, workflow_runs: [] };
    }
    return {
      total_count: matching.length,
      workflow_runs: matching.slice(offset, offset + perPage),
    };
  };

  const repoData = await lib.fetchRepoRunsAndJobs(
    { nameWithOwner: 'acme/busy', isPrivate: true },
    sinceMs,
    nowMs,
    1250,
    { apiGet },
  );

  assert.equal(repoData.slicedPast1000, true);
  assert.equal(repoData.runsScanned, 1250);
  assert.equal(repoData.runsTotalCount, 1250);
  assert.equal(repoData.runsCapped, false);
  assert.equal(new Set(repoData.runs.map((r) => r.id)).size, 1250);
  // Never requested page 11
  assert.ok(queries.every((q) => q.page <= 10));
});

test('loadDataset skips inaccessible org repos instead of failing entire org scan', async () => {
  const apiGet = async (endpoint) => {
    if (endpoint.startsWith('orgs/acme/repos')) {
      return [
        { full_name: 'acme/locked', private: true, archived: false, disabled: false },
        { full_name: 'acme/open', private: true, archived: false, disabled: false },
      ];
    }
    if (endpoint.startsWith('repos/acme/locked/actions/runs')) {
      throw lib.mapGhError('HTTP 403: Resource not accessible by personal access token');
    }
    if (endpoint.startsWith('repos/acme/open/actions/runs')) {
      return { total_count: 0, workflow_runs: [] };
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`);
  };

  const opts = lib.parseArgs(['--org', 'acme', '--now', '2026-12-30T00:00:00Z']);
  const ds = await lib.loadDataset(opts, { apiGet });
  assert.equal(ds.repos.length, 1);
  assert.equal(ds.repos[0].nameWithOwner, 'acme/open');
  assert.equal(ds.skippedRepos.length, 1);
  assert.equal(ds.skippedRepos[0].nameWithOwner, 'acme/locked');

  const res = lib.analyzeDataset(ds, opts);
  const report = lib.renderReport(res);
  assert.match(report, /Skipped 1 repo without Actions read access: acme\/locked/);
});

test('parseArgs rejects empty inline flag values and non-UTC --now timestamps', () => {
  assert.throws(() => lib.parseArgs(['--repo=']), /requires a value/);
  assert.throws(() => lib.parseArgs(['--org=']), /requires a value/);
  assert.throws(() => lib.parseArgs(['--now=2026-12-29T12:00:00']), /ISO-8601 UTC/);
  const ok = lib.parseArgs(['--now=2026-12-30T00:00:00Z', 'owner/repo']);
  assert.equal(ok.repo, 'owner/repo');
  assert.equal(ok.now, '2026-12-30T00:00:00Z');
});

test('mapGhError gives plain guidance on auth, SAML SSO, permissions, rate limits, 404, timeout, and network', () => {
  assert.match(lib.mapGhError('HTTP 401: Bad credentials').message, /gh auth login/);
  assert.match(lib.mapGhError('HTTP 403: Resource protected by organization SAML enforcement').message, /SAML SSO/);
  assert.match(lib.mapGhError('HTTP 403: Resource not accessible by integration').message, /permission/);
  assert.match(lib.mapGhError('HTTP 403: API rate limit exceeded').message, /rate limit/i);
  assert.match(lib.mapGhError('HTTP 429: You have exceeded a secondary rate limit').message, /secondary rate limit/i);
  assert.match(lib.mapGhError('HTTP 404: Not Found').message, /not found/i);
  assert.match(lib.mapGhError('', { killed: true, signal: 'SIGTERM' }).message, /timed out/i);
  assert.match(lib.mapGhError('dial tcp: lookup api.github.com: no such host').message, /Could not reach GitHub API/);
});

test('CLI runs end-to-end and shell wrapper handles symlinks plus missing or old node', () => {
  const runner = process.platform === 'win32' ? process.execPath : BIN;
  const prefixArgs = process.platform === 'win32' ? [CLI] : [];

  const textOut = execFileSync(runner, [...prefixArgs, '--fixtures', FIXTURE], { encoding: 'utf8' });
  assert.match(textOut, /gh mac-minutes: acme\/ios-app \(private\)/);
  assert.match(textOut, /41 billed min/);
  assert.match(textOut, /1 Mac job never got a runner/);
  assert.match(textOut, /GitHub is cheaper/);

  const jsonOut = execFileSync(runner, [...prefixArgs, '--fixtures', FIXTURE, '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.usage.billedMinutes, 41);
  assert.equal(parsed.counts.neverGotMacJobs, 1);
  assert.equal(parsed.pricingCheckedDate, '2026-12-29');

  if (process.platform === 'win32') return;

  // Symlink invocation (how `gh extension install .` installs locally)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-mac-minutes-test-'));
  try {
    const linkPath = path.join(tmpDir, 'gh-mac-minutes');
    fs.symlinkSync(BIN, linkPath);
    const verOut = execFileSync(linkPath, ['--version'], { encoding: 'utf8' });
    assert.match(verOut, /^gh-mac-minutes 1\.0\.0/);

    // Missing node on PATH
    const emptyBin = path.join(tmpDir, 'empty-bin');
    fs.mkdirSync(emptyBin);
    let missingErr = '';
    try {
      execFileSync('/bin/sh', [BIN, '--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: emptyBin },
      });
    } catch (e) {
      missingErr = e.stderr;
    }
    assert.match(missingErr, /Node\.js 18 or newer is required.*not found/);

    // Old node (fake node printing 16.20.2)
    const oldBin = path.join(tmpDir, 'old-bin');
    fs.mkdirSync(oldBin);
    const fakeNode = path.join(oldBin, 'node');
    fs.writeFileSync(fakeNode, '#!/bin/sh\necho "16.20.2"\n', { mode: 0o755 });
    let oldErr = '';
    try {
      execFileSync('/bin/sh', [BIN, '--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: oldBin },
      });
    } catch (e) {
      oldErr = e.stderr;
    }
    assert.match(oldErr, /Node\.js 18 or newer is required.*found v16\.20\.2/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
