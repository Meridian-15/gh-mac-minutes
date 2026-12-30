'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const VERSION = '1.0.0';
const PRICING_CHECKED_DATE = '2026-12-29';

// GitHub Actions macOS per-minute list prices (USD)
// Source: https://docs.github.com/en/billing/reference/actions-runner-pricing (checked 2026-12-29)
// Runner labels: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
//                https://docs.github.com/en/actions/reference/runners/larger-runners
const GITHUB_MACOS_PRICING = {
  checkedDate: PRICING_CHECKED_DATE,
  source: 'https://docs.github.com/en/billing/reference/actions-runner-pricing',
  tiers: {
    standard_arm64: {
      sku: 'actions_macos',
      label: 'standard (Apple silicon)',
      ratePerMin: 0.062,
      freeOnPublic: true,
    },
    standard_intel: {
      sku: 'actions_macos',
      label: 'standard (Intel)',
      ratePerMin: 0.062,
      freeOnPublic: true,
    },
    large: {
      sku: 'macos_l',
      label: 'large (12-core Intel)',
      ratePerMin: 0.077,
      freeOnPublic: false,
    },
    xlarge: {
      sku: 'macos_xl',
      label: 'xlarge (5-core M2 Pro)',
      ratePerMin: 0.102,
      freeOnPublic: false,
    },
  },
  // Monthly included compute credits (USD), shared across Linux, Windows, and macOS.
  // Source: https://docs.github.com/en/billing/reference/product-usage-included (checked 2026-12-29)
  includedCredits: {
    free: 12,
    pro: 18,
    team: 18,
    enterpriseCloud: 300,
    source: 'https://docs.github.com/en/billing/reference/product-usage-included',
  },
};

// Own Mac mini M6 assumptions (checked 2026-12-29)
// Hardware price: https://www.apple.com/newsroom/2026/09/the-new-mac-mini-and-mac-studio-are-available-today/
// Power draw: https://support.apple.com/en-us/103253 (Mac mini M6: 4 W idle, 70 W max)
const OWN_MAC_ASSUMPTIONS = {
  checkedDate: PRICING_CHECKED_DATE,
  model: 'Mac mini M6, 16 GB, 256 GB',
  purchasePriceUsd: 899,
  amortizeMonths: 24,
  idleWatts: 4,
  loadWatts: 70,
  electricityUsdPerKwh: 0.17,
  hoursPerMonth: 720,
  priceSource: 'https://www.apple.com/newsroom/2026/09/the-new-mac-mini-and-mac-studio-are-available-today/',
  powerSource: 'https://support.apple.com/en-us/103253',
};

// Rented dedicated Mac mini monthly prices (USD), sorted lowest to highest.
// Every price read from the host's own pricing page on 2026-12-29.
const RENTED_MAC_HOSTS = [
  {
    name: 'MacMiniForRent',
    spec: 'M6, 16 GB',
    monthUsd: 79.51,
    checkedDate: PRICING_CHECKED_DATE,
    source: 'https://macminiforrent.com/pricing',
    note: 'Istanbul; non-refundable',
  },
  {
    name: 'My Remote Mac',
    spec: 'M4, 16 GB',
    monthUsd: 85.0,
    checkedDate: PRICING_CHECKED_DATE,
    source: 'https://myremotemac.com/pricing',
    note: 'France; M6 is $149/mo',
  },
  {
    name: 'Macyou',
    spec: 'M6, 16 GB',
    monthUsd: 118.0,
    checkedDate: PRICING_CHECKED_DATE,
    source: 'https://macyou.co/pricing',
    note: 'Europe/US; billed monthly',
  },
  {
    name: 'Roomier',
    spec: 'M6, 16 GB',
    monthUsd: 139.0,
    checkedDate: PRICING_CHECKED_DATE,
    source: 'https://roomier.dev/v1/macs',
    note: 'Calgary; leave any day, private repos only',
  },
  {
    name: 'MacinCloud',
    spec: 'M4, 8/16 GB',
    monthUsd: 165.0,
    checkedDate: PRICING_CHECKED_DATE,
    source: 'https://www.macincloud.com/pages/dedicated.html',
    note: 'Dedicated server plan',
  },
];

const DEFAULT_DAYS = 30;
const DEFAULT_MAX_RUNS = 200;
const DEFAULT_MAX_REPOS = 25;
const API_CONCURRENCY = 6;
const GH_TIMEOUT_MS = 30000;
const GH_MAX_RETRIES = 3;
const GITHUB_RUNS_WINDOW_CAP = 1000;

function parseArgs(argv) {
  const opts = {
    repo: null,
    org: null,
    days: DEFAULT_DAYS,
    maxRuns: DEFAULT_MAX_RUNS,
    maxRepos: DEFAULT_MAX_REPOS,
    asIfPrivate: false,
    json: false,
    fixtures: null,
    now: null,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--as-if-private') {
      opts.asIfPrivate = true;
    } else if (arg === '-R' || arg === '--repo') {
      opts.repo = requireValue(argv, ++i, arg);
    } else if (arg.startsWith('--repo=')) {
      opts.repo = requireInlineValue(arg, '--repo=');
    } else if (arg === '--org') {
      opts.org = requireValue(argv, ++i, arg);
    } else if (arg.startsWith('--org=')) {
      opts.org = requireInlineValue(arg, '--org=');
    } else if (arg === '--days') {
      opts.days = parsePositiveInt(requireValue(argv, ++i, arg), '--days', 1, 90);
    } else if (arg.startsWith('--days=')) {
      opts.days = parsePositiveInt(requireInlineValue(arg, '--days='), '--days', 1, 90);
    } else if (arg === '--max-runs') {
      opts.maxRuns = parsePositiveInt(requireValue(argv, ++i, arg), '--max-runs', 1, 5000);
    } else if (arg.startsWith('--max-runs=')) {
      opts.maxRuns = parsePositiveInt(requireInlineValue(arg, '--max-runs='), '--max-runs', 1, 5000);
    } else if (arg === '--max-repos') {
      opts.maxRepos = parsePositiveInt(requireValue(argv, ++i, arg), '--max-repos', 1, 500);
    } else if (arg.startsWith('--max-repos=')) {
      opts.maxRepos = parsePositiveInt(requireInlineValue(arg, '--max-repos='), '--max-repos', 1, 500);
    } else if (arg === '--fixtures') {
      opts.fixtures = requireValue(argv, ++i, arg);
    } else if (arg.startsWith('--fixtures=')) {
      opts.fixtures = requireInlineValue(arg, '--fixtures=');
    } else if (arg === '--now') {
      opts.now = requireValue(argv, ++i, arg);
    } else if (arg.startsWith('--now=')) {
      opts.now = requireInlineValue(arg, '--now=');
    } else if (arg.startsWith('-')) {
      throw new CliError(`Unknown option: ${arg}. Run with --help for usage.`, 2);
    } else if (!opts.repo && !opts.org && arg.includes('/')) {
      opts.repo = arg;
    } else {
      throw new CliError(`Unexpected argument: ${arg}. Pass owner/repo or --org name.`, 2);
    }
  }

  if (opts.repo && opts.org) {
    throw new CliError('Use either a repository (--repo owner/name) or --org name, not both.', 2);
  }
  if (opts.repo && !/^[^/\s]+\/[^/\s]+$/.test(opts.repo)) {
    throw new CliError(`Invalid repository "${opts.repo}". Expected owner/name.`, 2);
  }
  if (opts.org && /\s|\//.test(opts.org)) {
    throw new CliError(`Invalid organization "${opts.org}".`, 2);
  }
  if (opts.now) {
    const validIso = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))$/.test(opts.now)
      || /^\d{4}-\d{2}-\d{2}$/.test(opts.now);
    if (!validIso || Number.isNaN(Date.parse(opts.now))) {
      throw new CliError(`Invalid --now timestamp "${opts.now}". Use ISO-8601 UTC (for example 2026-12-30T00:00:00Z).`, 2);
    }
  }
  return opts;
}

function requireValue(argv, idx, flag) {
  if (idx >= argv.length || !argv[idx]) {
    throw new CliError(`Option ${flag} requires a value.`, 2);
  }
  return argv[idx];
}

function requireInlineValue(arg, prefix) {
  const val = arg.slice(prefix.length);
  if (!val) {
    throw new CliError(`Option ${prefix.slice(0, -1)} requires a value.`, 2);
  }
  return val;
}

function parsePositiveInt(raw, flag, min, max) {
  if (!/^\d+$/.test(raw)) {
    throw new CliError(`Option ${flag} must be an integer between ${min} and ${max}.`, 2);
  }
  const n = Number(raw);
  if (n < min || n > max) {
    throw new CliError(`Option ${flag} must be between ${min} and ${max}.`, 2);
  }
  return n;
}

class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function usageText() {
  return [
    'gh mac-minutes - Measure GitHub Actions macOS runner minutes, wait times, and cost',
    '',
    'Usage:',
    '  gh mac-minutes [owner/repo] [flags]',
    '  gh mac-minutes --org <org> [flags]',
    '',
    'Flags:',
    '  -R, --repo <owner/name>   Repository to inspect (default: current git checkout)',
    '      --org <name>          Inspect repositories across a GitHub organization',
    `      --days <n>            Lookback window in days, 1-90 (default: ${DEFAULT_DAYS})`,
    `      --max-runs <n>        Max workflow runs per repository, 1-5000 (default: ${DEFAULT_MAX_RUNS})`,
    `      --max-repos <n>       Max repositories for --org, 1-500 (default: ${DEFAULT_MAX_REPOS})`,
    '      --as-if-private       Price public repo standard Mac minutes as if private',
    '      --json                Output machine-readable JSON',
    '      --fixtures <file>     Read saved API fixture JSON instead of calling gh api',
    '      --now <iso-utc>       Pin end of lookback window in ISO-8601 UTC',
    '  -v, --version             Print version',
    '  -h, --help                Show this help',
    '',
    'Read-only: calls only GitHub\'s API through your existing gh CLI login. Sends nothing anywhere else.',
  ].join('\n');
}

function classifyMacJob(labels) {
  if (!Array.isArray(labels) || labels.length === 0) {
    return null;
  }
  const cleaned = labels.map((l) => String(l).trim()).filter(Boolean);
  const lower = cleaned.map((l) => l.toLowerCase());

  if (lower.includes('self-hosted')) {
    const looksMac = lower.some((l) => l === 'macos' || l === 'osx' || l === 'mac' || l === 'darwin' || /^macos[-_]/.test(l) || /^xcode[-_]/.test(l));
    if (!looksMac) return null;
    const displayLabel = cleaned.find((l) => l.toLowerCase() !== 'self-hosted') || 'self-hosted';
    return {
      isMac: true,
      githubHosted: false,
      label: `self-hosted (${displayLabel})`,
      tierKey: 'self_hosted',
      tierLabel: 'self-hosted',
      sku: 'self_hosted',
      ratePerMin: 0,
      freeOnPublic: true,
    };
  }

  // Match GitHub-hosted macOS runner labels (macos-*, xcode-*)
  const macIdx = lower.findIndex((l) => /^(macos|xcode)-/.test(l) || l === 'macos');
  if (macIdx === -1) {
    return null;
  }

  const low = lower[macIdx];

  let tierKey = 'standard_arm64';
  if (/-(xlarge|xl)$/.test(low)) {
    tierKey = 'xlarge';
  } else if (/-(large|l)$/.test(low)) {
    tierKey = 'large';
  } else if (/-intel$/.test(low)) {
    tierKey = 'standard_intel';
  }

  const tier = GITHUB_MACOS_PRICING.tiers[tierKey];
  return {
    isMac: true,
    githubHosted: true,
    label: low,
    tierKey,
    tierLabel: tier.label,
    sku: tier.sku,
    ratePerMin: tier.ratePerMin,
    freeOnPublic: tier.freeOnPublic,
  };
}

function billedMinutesForDurationMs(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.ceil(durationMs / 60000);
}

function median(sorted) {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentileNearestRank(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function computeConcurrency(intervals) {
  if (intervals.length === 0) {
    return {
      peak: 0,
      activeMinutes: 0,
      overlapMinutes: 0,
      overlapPercentOfActive: 0,
    };
  }
  const events = [];
  for (const iv of intervals) {
    if (iv.endMs <= iv.startMs) continue;
    events.push({ t: iv.startMs, delta: 1 });
    events.push({ t: iv.endMs, delta: -1 });
  }
  if (events.length === 0) {
    return {
      peak: 0,
      activeMinutes: 0,
      overlapMinutes: 0,
      overlapPercentOfActive: 0,
    };
  }
  // End events before start events at identical timestamps so back-to-back handoffs don't inflate peak.
  events.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));

  let cur = 0;
  let peak = 0;
  let activeMs = 0;
  let overlapMs = 0;
  let prevT = events[0].t;

  for (const ev of events) {
    const dt = ev.t - prevT;
    if (dt > 0) {
      if (cur >= 1) activeMs += dt;
      if (cur >= 2) overlapMs += dt;
    }
    cur += ev.delta;
    if (cur > peak) peak = cur;
    prevT = ev.t;
  }

  const activeMinutes = activeMs / 60000;
  const overlapMinutes = overlapMs / 60000;
  const overlapPercentOfActive = activeMs > 0 ? (overlapMs / activeMs) * 100 : 0;

  return {
    peak,
    activeMinutes: round2(activeMinutes),
    overlapMinutes: round2(overlapMinutes),
    overlapPercentOfActive: round1(overlapPercentOfActive),
  };
}

function replayOwnMacs(executedJobs, peakConcurrency) {
  if (executedJobs.length === 0) {
    return {
      macsNeededNoLongerWait: 0,
      macsNeededMatchP90: 0,
      replayByMacCount: [],
    };
  }

  const ordered = executedJobs
    .map((j) => ({
      arrivalMs: Number.isFinite(j.createMs) ? Math.min(j.createMs, j.startMs) : j.startMs,
      startMs: j.startMs,
      durationMs: j.durationMs,
      actualWaitSec: Number.isFinite(j.waitSeconds) ? j.waitSeconds : 0,
    }))
    .sort((a, b) => (a.arrivalMs - b.arrivalMs) || (a.startMs - b.startMs));

  const actualWaits = ordered.map((j) => j.actualWaitSec).sort((a, b) => a - b);
  const actualP90 = percentileNearestRank(actualWaits, 90);
  const maxK = Math.max(1, Math.min(peakConcurrency, 64));

  const replayByMacCount = [];
  let macsNeededNoLongerWait = null;
  let macsNeededMatchP90 = null;

  for (let k = 1; k <= maxK; k += 1) {
    const freeAt = new Array(k).fill(0);
    const simWaits = [];
    let allNoLonger = true;

    for (const job of ordered) {
      let minIdx = 0;
      for (let i = 1; i < k; i += 1) {
        if (freeAt[i] < freeAt[minIdx]) minIdx = i;
      }
      const simStart = Math.max(job.arrivalMs, freeAt[minIdx]);
      const simWaitSec = (simStart - job.arrivalMs) / 1000;
      freeAt[minIdx] = simStart + job.durationMs;
      simWaits.push(simWaitSec);
      if (simWaitSec > job.actualWaitSec + 1) {
        allNoLonger = false;
      }
    }

    simWaits.sort((a, b) => a - b);
    const simP50 = round1(median(simWaits));
    const simP90 = round1(percentileNearestRank(simWaits, 90));
    const simMax = round1(simWaits[simWaits.length - 1]);

    replayByMacCount.push({
      macs: k,
      p50WaitSeconds: simP50,
      p90WaitSeconds: simP90,
      maxWaitSeconds: simMax,
      allNoLongerThanToday: allNoLonger,
    });

    if (macsNeededNoLongerWait === null && allNoLonger) {
      macsNeededNoLongerWait = k;
    }
    if (macsNeededMatchP90 === null && simP90 <= actualP90 + 1) {
      macsNeededMatchP90 = k;
    }

    if (macsNeededNoLongerWait !== null && k >= Math.min(maxK, Math.max(macsNeededNoLongerWait, 3))) {
      break;
    }
  }

  return {
    macsNeededNoLongerWait: macsNeededNoLongerWait || maxK,
    macsNeededMatchP90: macsNeededMatchP90 || maxK,
    replayByMacCount,
  };
}

function computeOwnMacMonthly(macCount, totalExecMinutesPerMonth) {
  if (macCount <= 0) {
    return {
      macs: 0,
      hardwarePerMacUsd: round2(OWN_MAC_ASSUMPTIONS.purchasePriceUsd / OWN_MAC_ASSUMPTIONS.amortizeMonths),
      powerPerMacUsd: 0,
      totalPerMacUsd: 0,
      totalMonthlyUsd: 0,
      kwhPerMac: 0,
    };
  }
  const hwPerMac = OWN_MAC_ASSUMPTIONS.purchasePriceUsd / OWN_MAC_ASSUMPTIONS.amortizeMonths;
  const totalBusyHours = totalExecMinutesPerMonth / 60;
  const busyHoursPerMac = Math.min(OWN_MAC_ASSUMPTIONS.hoursPerMonth, totalBusyHours / macCount);
  const idleHoursPerMac = OWN_MAC_ASSUMPTIONS.hoursPerMonth - busyHoursPerMac;
  const kwhPerMac =
    (idleHoursPerMac * OWN_MAC_ASSUMPTIONS.idleWatts + busyHoursPerMac * OWN_MAC_ASSUMPTIONS.loadWatts) / 1000;
  const powerPerMac = kwhPerMac * OWN_MAC_ASSUMPTIONS.electricityUsdPerKwh;
  const totalPerMac = hwPerMac + powerPerMac;

  return {
    macs: macCount,
    hardwarePerMacUsd: round2(hwPerMac),
    powerPerMacUsd: round2(powerPerMac),
    totalPerMacUsd: round2(totalPerMac),
    totalMonthlyUsd: round2(totalPerMac * macCount),
    kwhPerMac: round1(kwhPerMac),
  };
}

function analyzeDataset(dataset, opts) {
  const days = opts.days;
  const monthScale = 30 / days;
  const asIfPrivate = Boolean(opts.asIfPrivate);

  const byWorkflow = new Map();
  const byLabel = new Map();
  const byRepo = new Map();
  const seenJobIds = new Set();

  let totalJobsInspected = 0;
  let nonMacJobs = 0;
  let skippedMacJobs = 0;
  let inProgressMacJobs = 0;
  let neverGotMacJobs = 0;
  let selfHostedMacJobs = 0;
  let selfHostedBilledMinutes = 0;
  let rerunMacJobs = 0;
  let rerunBilledMinutes = 0;
  let cancelledMacJobs = 0;
  let cancelledBilledMinutes = 0;

  let githubMacJobs = 0;
  let githubBilledMinutes = 0;
  let githubExecMs = 0;
  let githubBillableUsd = 0;
  let githubAsIfPrivateUsd = 0;
  let hasPublicStandardMinutes = false;
  let hasPublicLargerMinutes = false;

  const executedGithubJobs = [];
  const waitSecondsList = [];

  for (const repoData of dataset.repos) {
    const repoKey = repoData.nameWithOwner;
    const isPrivate = Boolean(repoData.isPrivate);
    if (!byRepo.has(repoKey)) {
      byRepo.set(repoKey, {
        nameWithOwner: repoKey,
        isPrivate,
        runsFound: repoData.runsTotalCount,
        runsScanned: repoData.runsScanned,
        runsCapped: Boolean(repoData.runsCapped),
        slicedPast1000: Boolean(repoData.slicedPast1000),
        macJobs: 0,
        billedMinutes: 0,
        costUsd: 0,
      });
    }
    const repoRow = byRepo.get(repoKey);

    for (const run of repoData.runs) {
      const jobs = run.jobs || [];
      for (const job of jobs) {
        if (job.id != null) {
          const dedupeKey = `${repoKey}:${job.id}`;
          if (seenJobIds.has(dedupeKey)) continue;
          seenJobIds.add(dedupeKey);
        }
        totalJobsInspected += 1;

        const cls = classifyMacJob(job.labels);
        if (!cls) {
          nonMacJobs += 1;
          continue;
        }

        if (job.conclusion === 'skipped') {
          skippedMacJobs += 1;
          continue;
        }
        if (job.status && job.status !== 'completed') {
          inProgressMacJobs += 1;
          continue;
        }

        const hasRunner = Boolean(job.runner_id || job.runner_name) && Boolean(job.started_at) && Boolean(job.completed_at);
        if (!hasRunner) {
          neverGotMacJobs += 1;
          continue;
        }

        const startMs = Date.parse(job.started_at);
        const endMs = Date.parse(job.completed_at);
        const createMs = job.created_at ? Date.parse(job.created_at) : NaN;
        if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
          neverGotMacJobs += 1;
          continue;
        }

        const durationMs = Math.max(0, endMs - startMs);
        const billedMin = billedMinutesForDurationMs(durationMs);

        if (!cls.githubHosted) {
          selfHostedMacJobs += 1;
          selfHostedBilledMinutes += billedMin;
          continue;
        }

        githubMacJobs += 1;
        githubBilledMinutes += billedMin;
        githubExecMs += durationMs;

        const attempt = Number(job.run_attempt || 1);
        if (attempt > 1) {
          rerunMacJobs += 1;
          rerunBilledMinutes += billedMin;
        }
        if (job.conclusion === 'cancelled') {
          cancelledMacJobs += 1;
          cancelledBilledMinutes += billedMin;
        }

        const listUsd = billedMin * cls.ratePerMin;
        githubAsIfPrivateUsd += listUsd;

        let effectiveUsd = listUsd;
        if (!isPrivate && !asIfPrivate && cls.freeOnPublic) {
          effectiveUsd = 0;
          if (billedMin > 0) hasPublicStandardMinutes = true;
        } else if (!isPrivate && !cls.freeOnPublic && billedMin > 0) {
          hasPublicLargerMinutes = true;
        }
        githubBillableUsd += effectiveUsd;

        const waitSeconds = Number.isFinite(createMs) ? Math.max(0, (startMs - createMs) / 1000) : null;
        if (waitSeconds !== null) {
          waitSecondsList.push(waitSeconds);
        }

        executedGithubJobs.push({
          createMs,
          startMs,
          endMs,
          durationMs,
          waitSeconds,
        });

        repoRow.macJobs += 1;
        repoRow.billedMinutes += billedMin;
        repoRow.costUsd += effectiveUsd;

        const wfName = job.workflow_name || run.name || 'Unknown workflow';
        const wfKey = dataset.scope === 'org' ? `${repoKey} / ${wfName}` : wfName;
        if (!byWorkflow.has(wfKey)) {
          byWorkflow.set(wfKey, { workflow: wfKey, jobs: 0, billedMinutes: 0, costUsd: 0 });
        }
        const wfRow = byWorkflow.get(wfKey);
        wfRow.jobs += 1;
        wfRow.billedMinutes += billedMin;
        wfRow.costUsd += effectiveUsd;

        if (!byLabel.has(cls.label)) {
          byLabel.set(cls.label, {
            label: cls.label,
            tier: cls.tierLabel,
            sku: cls.sku,
            ratePerMin: cls.ratePerMin,
            freeOnPublic: cls.freeOnPublic,
            jobs: 0,
            billedMinutes: 0,
            costUsd: 0,
          });
        }
        const lblRow = byLabel.get(cls.label);
        lblRow.jobs += 1;
        lblRow.billedMinutes += billedMin;
        lblRow.costUsd += effectiveUsd;
      }
    }
  }

  waitSecondsList.sort((a, b) => a - b);
  const waitStats = {
    samples: waitSecondsList.length,
    medianSeconds: waitSecondsList.length ? round1(median(waitSecondsList)) : null,
    p90Seconds: waitSecondsList.length ? round1(percentileNearestRank(waitSecondsList, 90)) : null,
    maxSeconds: waitSecondsList.length ? round1(waitSecondsList[waitSecondsList.length - 1]) : null,
    neverGotMacJobs,
  };

  const concurrency = computeConcurrency(executedGithubJobs);
  const sizing = replayOwnMacs(executedGithubJobs, concurrency.peak);

  const workflows = Array.from(byWorkflow.values())
    .map((r) => ({ ...r, costUsd: round2(r.costUsd) }))
    .sort((a, b) => (b.billedMinutes - a.billedMinutes) || a.workflow.localeCompare(b.workflow));

  const labels = Array.from(byLabel.values())
    .map((r) => ({ ...r, costUsd: round2(r.costUsd) }))
    .sort((a, b) => (b.billedMinutes - a.billedMinutes) || a.label.localeCompare(b.label));

  const reposSummary = Array.from(byRepo.values())
    .map((r) => ({ ...r, costUsd: round2(r.costUsd) }))
    .sort((a, b) => (b.billedMinutes - a.billedMinutes) || a.nameWithOwner.localeCompare(b.nameWithOwner));

  const allPublic = dataset.repos.length > 0 && dataset.repos.every((r) => !r.isPrivate);
  const isFreePublic = allPublic && !asIfPrivate && !hasPublicLargerMinutes;

  const monthlyBilledMinutes = Math.round(githubBilledMinutes * monthScale);
  const monthlyExecMinutes = (githubExecMs / 60000) * monthScale;
  const monthlyGithubUsd = round2(githubBillableUsd * monthScale);
  const monthlyAsIfPrivateUsd = round2(githubAsIfPrivateUsd * monthScale);

  const macsNeeded = sizing.macsNeededNoLongerWait;
  const compareMacCount = Math.max(1, macsNeeded);
  const ownMac = computeOwnMacMonthly(compareMacCount, monthlyExecMinutes);
  const ownMacSingle = computeOwnMacMonthly(1, monthlyExecMinutes);

  const rentedHosts = RENTED_MAC_HOSTS.map((h) => ({
    name: h.name,
    spec: h.spec,
    perMacMonthUsd: h.monthUsd,
    macs: compareMacCount,
    totalMonthlyUsd: round2(h.monthUsd * compareMacCount),
    checkedDate: h.checkedDate,
    source: h.source,
    note: h.note,
  }));

  const githubAfterCredit = {
    free: round2(Math.max(0, monthlyGithubUsd - GITHUB_MACOS_PRICING.includedCredits.free)),
    teamOrPro: round2(Math.max(0, monthlyGithubUsd - GITHUB_MACOS_PRICING.includedCredits.team)),
    enterpriseCloud: round2(Math.max(0, monthlyGithubUsd - GITHUB_MACOS_PRICING.includedCredits.enterpriseCloud)),
  };

  const verdict = buildVerdict({
    isFreePublic,
    allPublic,
    asIfPrivate,
    hasPublicStandardMinutes,
    hasPublicLargerMinutes,
    githubMacJobs,
    monthlyGithubUsd,
    githubAfterCredit,
    ownMac,
    rentedHosts,
    macsNeeded,
  });

  const anyRunsCapped = dataset.repos.some((r) => r.runsCapped);
  const anySlicedPast1000 = dataset.repos.some((r) => r.slicedPast1000);
  const skippedRepos = Array.isArray(dataset.skippedRepos) ? dataset.skippedRepos : [];

  return {
    version: VERSION,
    pricingCheckedDate: PRICING_CHECKED_DATE,
    scope: dataset.scope,
    target: dataset.target,
    days,
    windowUtc: dataset.windowUtc || null,
    scaledTo30Days: days !== 30,
    asIfPrivate,
    allPublic,
    limits: {
      maxRunsPerRepo: opts.maxRuns,
      maxRepos: dataset.scope === 'org' ? opts.maxRepos : 1,
      reposTotal: dataset.reposTotal,
      reposTotalExact: dataset.reposTotalExact !== false,
      reposScanned: dataset.repos.length,
      reposCapped: Boolean(dataset.reposCapped),
      skippedRepos,
      runsScanned: dataset.repos.reduce((s, r) => s + r.runsScanned, 0),
      runsFound: dataset.repos.reduce((s, r) => s + r.runsTotalCount, 0),
      anyRunsCapped,
      anySlicedPast1000,
    },
    counts: {
      totalJobsInspected,
      githubMacJobs,
      selfHostedMacJobs,
      selfHostedBilledMinutes,
      nonMacJobs,
      skippedMacJobs,
      inProgressMacJobs,
      neverGotMacJobs,
      rerunMacJobs,
      rerunBilledMinutes,
      cancelledMacJobs,
      cancelledBilledMinutes,
    },
    usage: {
      billedMinutes: githubBilledMinutes,
      actualExecutionMinutes: round1(githubExecMs / 60000),
      billableUsd: round2(githubBillableUsd),
      asIfPrivateUsd: round2(githubAsIfPrivateUsd),
      monthlyBilledMinutes,
      monthlyGithubUsd,
      monthlyAsIfPrivateUsd,
    },
    wait: waitStats,
    concurrency: {
      ...concurrency,
      macsNeededNoLongerWait: sizing.macsNeededNoLongerWait,
      macsNeededMatchP90: sizing.macsNeededMatchP90,
      replayByMacCount: sizing.replayByMacCount,
    },
    byWorkflow: workflows,
    byLabel: labels,
    byRepo: reposSummary,
    comparison: {
      macsCompared: macsNeeded > 0 ? macsNeeded : 0,
      github: {
        listMonthlyUsd: monthlyGithubUsd,
        afterCredit: githubAfterCredit,
        pricingSource: GITHUB_MACOS_PRICING.source,
        creditsSource: GITHUB_MACOS_PRICING.includedCredits.source,
      },
      ownMac: {
        ...ownMac,
        singleMacMonthlyUsd: ownMacSingle.totalMonthlyUsd,
        assumptions: OWN_MAC_ASSUMPTIONS,
      },
      rentedHosts,
    },
    verdict,
  };
}

function buildVerdict(ctx) {
  if (ctx.githubMacJobs === 0) {
    if (ctx.allPublic && !ctx.asIfPrivate) {
      return {
        code: 'public_free',
        summary: 'Public repository: standard GitHub macOS runners are free, stay there. (No GitHub-hosted Mac jobs ran in this window.)',
      };
    }
    return {
      code: 'no_mac_jobs',
      summary: 'No GitHub-hosted macOS jobs ran in this window, so GitHub costs $0/mo.',
    };
  }

  if (ctx.isFreePublic) {
    return {
      code: 'public_free',
      summary: 'Free on GitHub, stay there. Standard GitHub-hosted macOS runners cost $0 on public repositories (run with --as-if-private to model private billing).',
    };
  }

  const lowestRent = ctx.rentedHosts[0].totalMonthlyUsd;
  const highestRent = ctx.rentedHosts[ctx.rentedHosts.length - 1].totalMonthlyUsd;
  const ownCost = ctx.ownMac.totalMonthlyUsd;
  const ghCost = ctx.monthlyGithubUsd;
  const macLabel = ctx.macsNeeded === 1 ? '1 Mac' : `${ctx.macsNeeded} Macs`;

  if (ghCost <= ownCost) {
    let summary = `GitHub is cheaper at ${fmtUsd(ghCost)}/mo (before plan credits) than buying (${fmtUsd(ownCost)}/mo over 24 mo) or renting (${fmtUsd(lowestRent)} to ${fmtUsd(highestRent)}/mo) ${macLabel}.`;
    if (ctx.allPublic && !ctx.asIfPrivate && ctx.hasPublicLargerMinutes) {
      summary += ' Standard macOS runners stay free on public repos, while larger macOS runners are billed.';
    }
    return { code: 'github_cheaper', summary };
  }

  if (ghCost < lowestRent) {
    let summary = `Buying a Mac mini (${fmtUsd(ownCost)}/mo over 24 mo + power for ${macLabel}) beats GitHub (${fmtUsd(ghCost)}/mo list price), while renting starts at ${fmtUsd(lowestRent)}/mo.`;
    if (ctx.githubAfterCredit.free <= ownCost) {
      summary += ` Note: an unused $12 Free credit drops GitHub to ${fmtUsd(ctx.githubAfterCredit.free)}/mo ($18 Pro/Team drops it to ${fmtUsd(ctx.githubAfterCredit.teamOrPro)}/mo).`;
    } else if (ctx.githubAfterCredit.teamOrPro <= ownCost) {
      summary += ` Note: an unused $18 Pro/Team credit drops GitHub to ${fmtUsd(ctx.githubAfterCredit.teamOrPro)}/mo.`;
    } else if (ctx.githubAfterCredit.enterpriseCloud <= ownCost) {
      summary += ` Note: on Enterprise Cloud with an unused $300 credit, GitHub drops to ${fmtUsd(ctx.githubAfterCredit.enterpriseCloud)}/mo.`;
    }
    return { code: 'own_cheaper_rent_more', summary };
  }

  let summary;
  if (ghCost >= highestRent) {
    summary = `An own or rented Mac costs less than GitHub's ${fmtUsd(ghCost)}/mo list price for ${macLabel}: buying is ${fmtUsd(ownCost)}/mo over 24 mo (+ power), and renting runs ${fmtUsd(lowestRent)} to ${fmtUsd(highestRent)}/mo.`;
  } else {
    summary = `Buying (${fmtUsd(ownCost)}/mo over 24 mo + power) and the lower-priced rented Macs (from ${fmtUsd(lowestRent)}/mo; full range ${fmtUsd(lowestRent)} to ${fmtUsd(highestRent)}/mo) cost less than GitHub's ${fmtUsd(ghCost)}/mo list price for ${macLabel}.`;
  }
  if (ctx.githubAfterCredit.teamOrPro < lowestRent) {
    summary += ` With an unused $18 Pro/Team credit, GitHub drops to ${fmtUsd(ctx.githubAfterCredit.teamOrPro)}/mo.`;
  } else if (ctx.githubAfterCredit.enterpriseCloud < lowestRent) {
    summary += ` On Enterprise Cloud with an unused $300 credit, GitHub drops to ${fmtUsd(ctx.githubAfterCredit.enterpriseCloud)}/mo.`;
  }
  if (ctx.allPublic && !ctx.asIfPrivate && ctx.hasPublicLargerMinutes) {
    summary += ' Standard macOS runners stay free on public repos, while larger macOS runners are billed.';
  }
  return { code: 'own_or_rent_cheaper', summary };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function fmtUsd(n) {
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtInt(n) {
  return Number(n).toLocaleString('en-US');
}

function fmtDec1(n) {
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function plural(n, singular, pluralWord = `${singular}s`) {
  return n === 1 ? singular : pluralWord;
}

function fmtSeconds(sec) {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return 'n/a';
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function formatTable(headers, rows, rightAlignCols = new Set()) {
  const widths = headers.map((h, i) => {
    let w = h.length;
    for (const r of rows) {
      const cell = String(r[i] ?? '');
      if (cell.length > w) w = cell.length;
    }
    return w;
  });

  const padCell = (val, i) => {
    const s = String(val ?? '');
    return rightAlignCols.has(i) ? s.padStart(widths[i]) : s.padEnd(widths[i]);
  };

  const lines = [];
  lines.push(headers.map((h, i) => padCell(h, i)).join('  '));
  lines.push(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) {
    lines.push(r.map((c, i) => padCell(c, i)).join('  '));
  }
  return lines.join('\n');
}

function renderReport(res) {
  const out = [];
  const scopeLabel = res.scope === 'org' ? `org ${res.target}` : res.target;
  let visNote = res.allPublic ? 'public' : 'private';
  if (res.scope === 'org' && !res.allPublic && res.byRepo.some((r) => !r.isPrivate)) {
    visNote = 'mixed public/private';
  }
  if (res.allPublic && res.asIfPrivate) {
    visNote = 'public, priced as if private';
  }

  out.push(`gh mac-minutes: ${scopeLabel} (${visNote}) - last ${res.days} days`);
  let scanLine;
  if (res.scope === 'org') {
    const repoTotalStr = res.limits.reposTotalExact
      ? fmtInt(res.limits.reposTotal)
      : `at least ${fmtInt(res.limits.reposTotal)}`;
    scanLine = `Scanned ${fmtInt(res.limits.reposScanned)} of ${repoTotalStr} repos, ${fmtInt(res.limits.runsScanned)} of ${fmtInt(res.limits.runsFound)} runs, ${fmtInt(res.counts.totalJobsInspected)} jobs.`;
  } else {
    scanLine = `Scanned ${fmtInt(res.limits.runsScanned)} of ${fmtInt(res.limits.runsFound)} workflow runs (${fmtInt(res.counts.totalJobsInspected)} jobs).`;
  }
  out.push(scanLine);

  if (res.limits.reposCapped) {
    out.push(`Limit hit: capped at ${res.limits.maxRepos} most recently pushed repos (raise with --max-repos).`);
  }
  if (res.limits.anyRunsCapped) {
    out.push(`Limit hit: capped at ${res.limits.maxRunsPerRepo} runs per repo (raise with --max-runs, up to 5000). Totals cover only scanned runs.`);
  }
  if (res.limits.skippedRepos && res.limits.skippedRepos.length > 0) {
    out.push(`Skipped ${fmtInt(res.limits.skippedRepos.length)} ${plural(res.limits.skippedRepos.length, 'repo')} without Actions read access: ${res.limits.skippedRepos.map((r) => r.nameWithOwner).join(', ')}.`);
  }

  out.push('');

  if (res.counts.githubMacJobs === 0) {
    out.push(`GitHub-hosted macOS jobs: 0 (non-Mac jobs: ${fmtInt(res.counts.nonMacJobs)}, self-hosted Mac jobs: ${fmtInt(res.counts.selfHostedMacJobs)}, never got a Mac: ${fmtInt(res.counts.neverGotMacJobs)})`);
    out.push('');
    out.push(`Verdict: ${res.verdict.summary}`);
    return out.join('\n');
  }

  const periodCostStr = res.allPublic && !res.asIfPrivate && res.usage.billableUsd === 0
    ? '$0.00 (free on public repo)'
    : `${fmtUsd(res.usage.billableUsd)} list price`;

  out.push(`Mac minutes (GitHub-hosted): ${fmtInt(res.usage.billedMinutes)} billed min across ${fmtInt(res.counts.githubMacJobs)} ${plural(res.counts.githubMacJobs, 'job')} (${fmtDec1(res.usage.actualExecutionMinutes)} actual min) -> ${periodCostStr}`);

  const extras = [];
  if (res.counts.rerunMacJobs > 0) {
    extras.push(`includes ${fmtInt(res.counts.rerunBilledMinutes)} min from ${fmtInt(res.counts.rerunMacJobs)} rerun ${plural(res.counts.rerunMacJobs, 'job')}`);
  }
  if (res.counts.cancelledMacJobs > 0) {
    extras.push(`includes ${fmtInt(res.counts.cancelledBilledMinutes)} min from ${fmtInt(res.counts.cancelledMacJobs)} cancelled ${plural(res.counts.cancelledMacJobs, 'job')} that started`);
  }
  if (res.counts.selfHostedMacJobs > 0) {
    extras.push(`${fmtInt(res.counts.selfHostedMacJobs)} self-hosted Mac ${plural(res.counts.selfHostedMacJobs, 'job')} (${fmtInt(res.counts.selfHostedBilledMinutes)} min, $0) excluded`);
  }
  if (res.counts.inProgressMacJobs > 0) {
    extras.push(`${fmtInt(res.counts.inProgressMacJobs)} still running`);
  }
  if (extras.length > 0) {
    out.push(`Notes: ${extras.join('; ')}.`);
  }

  let waitLine = `Queue wait (queued to started): median ${fmtSeconds(res.wait.medianSeconds)}, worst tenth (p90) ${fmtSeconds(res.wait.p90Seconds)}, max ${fmtSeconds(res.wait.maxSeconds)}`;
  if (res.wait.neverGotMacJobs > 0) {
    waitLine += ` (${fmtInt(res.wait.neverGotMacJobs)} Mac ${plural(res.wait.neverGotMacJobs, 'job')} never got a runner)`;
  }
  out.push(waitLine);

  const macWord = res.concurrency.macsNeededNoLongerWait === 1 ? 'Mac' : 'Macs';
  let concLine = `Concurrency: ${fmtDec1(res.concurrency.overlapMinutes)} of ${fmtDec1(res.concurrency.activeMinutes)} active min (${res.concurrency.overlapPercentOfActive}%) ran 2+ jobs at once (peak ${res.concurrency.peak}). Own runner needs ${res.concurrency.macsNeededNoLongerWait} ${macWord} so no job waits longer than today`;
  if (res.concurrency.macsNeededMatchP90 < res.concurrency.macsNeededNoLongerWait) {
    const p90Word = res.concurrency.macsNeededMatchP90 === 1 ? 'Mac matches' : 'Macs match';
    concLine += ` (${res.concurrency.macsNeededMatchP90} ${p90Word} today's p90 wait)`;
  }
  concLine += '.';
  out.push(concLine);

  out.push('');
  out.push('By workflow:');
  out.push(
    formatTable(
      ['Workflow', 'Jobs', 'Billed min', 'Cost (USD)'],
      res.byWorkflow.map((r) => [r.workflow, fmtInt(r.jobs), fmtInt(r.billedMinutes), fmtUsd(r.costUsd)]),
      new Set([1, 2, 3]),
    ),
  );

  out.push('');
  out.push(`By runner label (GitHub prices checked ${res.pricingCheckedDate}):`);
  out.push(
    formatTable(
      ['Label', 'Tier', 'Rate/min', 'Jobs', 'Billed min', 'Cost (USD)'],
      res.byLabel.map((r) => [
        r.label,
        r.tier,
        `$${r.ratePerMin.toFixed(3)}`,
        fmtInt(r.jobs),
        fmtInt(r.billedMinutes),
        fmtUsd(r.costUsd),
      ]),
      new Set([2, 3, 4, 5]),
    ),
  );

  if (res.verdict.code === 'public_free') {
    out.push('');
    out.push(`Verdict: ${res.verdict.summary}`);
    return out.join('\n');
  }

  out.push('');
  const monthLabel = res.scaledTo30Days ? `Monthly comparison (scaled from ${res.days} days to 30 days, prices checked ${res.pricingCheckedDate}):` : `Monthly comparison (30 days, prices checked ${res.pricingCheckedDate}):`;
  out.push(monthLabel);

  const macsN = res.comparison.macsCompared;
  const ghNote = 'Before plan credits ($12 Free, $18 Pro/Team, $300 Enterprise, shared with Linux/Windows)';
  const ownNote = `$899/24 mo (${fmtUsd(res.comparison.ownMac.hardwarePerMacUsd)}) + ${fmtUsd(res.comparison.ownMac.powerPerMacUsd)} power (${res.comparison.ownMac.kwhPerMac} kWh at $0.17/kWh, 4 W idle / 70 W load)`;

  const compRows = [
    ['GitHub Actions (list)', 'hosted', fmtUsd(res.comparison.github.listMonthlyUsd), ghNote],
    ['Own Mac mini M6 (16 GB)', String(macsN), fmtUsd(res.comparison.ownMac.totalMonthlyUsd), ownNote],
  ];
  for (const h of res.comparison.rentedHosts) {
    const perMacTag = macsN > 1 ? `${fmtUsd(h.perMacMonthUsd)}/Mac; ` : '';
    compRows.push([
      `Rented: ${h.name} (${h.spec})`,
      String(macsN),
      fmtUsd(h.totalMonthlyUsd),
      `${perMacTag}${h.note}`,
    ]);
  }

  out.push(formatTable(['Option', 'Macs', 'Monthly', 'Notes'], compRows, new Set([1, 2])));

  if (macsN > 1 && res.concurrency.replayByMacCount.length > 0) {
    const oneMac = res.concurrency.replayByMacCount[0];
    out.push('');
    out.push(
      `If your team can accept queueing on 1 Mac (simulated p50 ${fmtSeconds(oneMac.p50WaitSeconds)}, p90 ${fmtSeconds(oneMac.p90WaitSeconds)}), 1 own Mac mini is ${fmtUsd(res.comparison.ownMac.singleMacMonthlyUsd)}/mo and 1 rented Mac starts at ${fmtUsd(RENTED_MAC_HOSTS[0].monthUsd)}/mo.`,
    );
  }

  out.push('');
  out.push(`Verdict: ${res.verdict.summary}`);
  return out.join('\n');
}

// --- GitHub CLI API client (read-only, via gh api -X GET) ---

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableGhError(err, stderr) {
  if (err && err.killed && err.signal === 'SIGTERM') return true;
  const low = stderr.toLowerCase();
  if (low.includes('secondary rate limit') || low.includes('http 429') || low.includes('abuse detection')) return true;
  if (low.includes('http 502') || low.includes('http 503') || low.includes('http 504') || low.includes('http 500')) return true;
  if (low.includes('connection reset') || low.includes('eof') || low.includes('i/o timeout') || low.includes('tls handshake timeout')) return true;
  return false;
}

async function runGh(args) {
  let lastErr = null;
  for (let attempt = 1; attempt <= GH_MAX_RETRIES; attempt += 1) {
    try {
      const { stdout } = await execFileAsync('gh', args, {
        maxBuffer: 50 * 1024 * 1024,
        timeout: GH_TIMEOUT_MS,
        env: process.env,
      });
      return stdout;
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new CliError('GitHub CLI (gh) was not found on PATH. Install it from https://cli.github.com and run `gh auth login`.');
      }
      const stderr = String(err.stderr || err.message || '').trim();
      lastErr = { err, stderr };
      if (attempt < GH_MAX_RETRIES && isRetryableGhError(err, stderr)) {
        await sleep(attempt * 2000);
        continue;
      }
      throw mapGhError(stderr, err);
    }
  }
  throw mapGhError(lastErr.stderr, lastErr.err);
}

function mapGhError(stderr, err) {
  if (err && err.killed && err.signal === 'SIGTERM') {
    return new CliError(`GitHub API request timed out after ${Math.round(GH_TIMEOUT_MS / 1000)}s. Check your network connection or lower --max-runs.`);
  }
  const low = String(stderr || '').toLowerCase();
  if (low.includes('not logged into any github hosts') || low.includes('gh auth login') || low.includes('http 401')) {
    return new CliError('Not signed in to GitHub CLI, or your token expired. Run `gh auth login` and try again.');
  }
  if (low.includes('saml') && low.includes('enforcement')) {
    return new CliError('Organization SAML SSO blocked this token. Authorize your gh token for the organization on GitHub (Settings -> Applications) or run `gh auth refresh`.');
  }
  if (low.includes('secondary rate limit') || low.includes('http 429')) {
    return new CliError('GitHub secondary rate limit hit. Wait a minute and try again, or lower --max-runs / --max-repos.');
  }
  if (low.includes('http 403') && low.includes('rate limit')) {
    return new CliError('GitHub API rate limit exceeded. Check `gh api rate_limit`, wait for the reset, or lower --max-runs / --max-repos.');
  }
  if (low.includes('http 403') || low.includes('resource not accessible') || low.includes('must have')) {
    return new CliError(
      'Your gh login does not have permission to read Actions runs here. Check repository access and token scopes (`gh auth refresh -s repo,read:org`, or grant Actions: read on fine-grained tokens).',
    );
  }
  if (low.includes('http 404') || low.includes('could not resolve to a repository')) {
    return new CliError(
      'Repository or organization was not found, or your gh login cannot see it. For private repos or orgs, confirm access and run `gh auth status`.',
    );
  }
  if (low.includes('not a git repository') || low.includes('no git remotes')) {
    return new CliError('Not inside a GitHub repository checkout. Pass owner/name, --repo owner/name, or --org name.');
  }
  if (low.includes('no such host') || low.includes('connection refused') || low.includes('i/o timeout') || low.includes('network is unreachable') || low.includes('tls handshake timeout')) {
    return new CliError(`Could not reach GitHub API (${String(stderr).split('\n')[0]}). Check your network connection and try again.`);
  }
  return new CliError(`GitHub CLI request failed: ${String(stderr).split('\n')[0]}`);
}

async function ghApiJson(endpoint) {
  const raw = await runGh(['api', '-X', 'GET', '-H', 'Accept: application/vnd.github+json', endpoint]);
  return JSON.parse(raw);
}

async function resolveCurrentRepo() {
  const raw = await runGh(['repo', 'view', '--json', 'nameWithOwner,isPrivate']);
  const data = JSON.parse(raw);
  if (!data.nameWithOwner) {
    throw new CliError('Could not determine the current GitHub repository. Pass --repo owner/name.');
  }
  return { nameWithOwner: data.nameWithOwner, isPrivate: Boolean(data.isPrivate) };
}

async function fetchRepoMeta(nameWithOwner, apiGet = ghApiJson) {
  const data = await apiGet(`repos/${nameWithOwner}`);
  return {
    nameWithOwner: data.full_name || nameWithOwner,
    isPrivate: Boolean(data.private),
  };
}

async function fetchOrgRepos(org, maxRepos, apiGet = ghApiJson) {
  const repos = [];
  let page = 1;
  let totalSeen = 0;
  let hasMore = false;
  let exactTotal = true;

  while (repos.length < maxRepos) {
    const batch = await apiGet(`orgs/${org}/repos?per_page=100&sort=pushed&direction=desc&page=${page}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const r of batch) {
      if (r.archived || r.disabled) continue;
      totalSeen += 1;
      if (repos.length < maxRepos) {
        repos.push({ nameWithOwner: r.full_name, isPrivate: Boolean(r.private) });
      } else {
        hasMore = true;
      }
    }
    if (batch.length < 100) break;
    if (repos.length >= maxRepos) {
      hasMore = true;
      exactTotal = false;
      break;
    }
    page += 1;
  }

  return {
    repos,
    totalSeen: hasMore ? totalSeen : repos.length,
    totalExact: exactTotal,
    capped: hasMore,
  };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next;
      next += 1;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

function toIsoSeconds(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function createProgressReporter() {
  const enabled = Boolean(process.stderr && process.stderr.isTTY);
  let lastLen = 0;
  return {
    update(text) {
      if (!enabled) return;
      const pad = lastLen > text.length ? ' '.repeat(lastLen - text.length) : '';
      process.stderr.write(`\r${text}${pad}`);
      lastLen = text.length;
    },
    clear() {
      if (!enabled || lastLen === 0) return;
      process.stderr.write(`\r${' '.repeat(lastLen)}\r`);
      lastLen = 0;
    },
  };
}

async function fetchRepoRunsAndJobs(repoMeta, sinceMs, nowMs, maxRuns, deps = {}) {
  const apiGet = deps.apiGet || ghApiJson;
  const progress = deps.progress || { update() {}, clear() {} };

  const runs = [];
  const seenRunIds = new Set();
  const perPage = Math.min(100, maxRuns);
  const maxPagesPerSlice = Math.floor(GITHUB_RUNS_WINDOW_CAP / perPage);

  let sliceEndMs = nowMs;
  let totalCount = 0;
  let firstSlice = true;
  let slicedPast1000 = false;

  while (runs.length < maxRuns && sliceEndMs >= sinceMs) {
    const createdFilter = `${toIsoSeconds(sinceMs)}..${toIsoSeconds(sliceEndMs)}`;
    let page = 1;
    let sliceTotal = 0;
    let sliceFetched = 0;
    let oldestInSliceMs = null;
    let exhaustedSlice = false;

    while (page <= maxPagesPerSlice && runs.length < maxRuns) {
      progress.update(`Listing runs for ${repoMeta.nameWithOwner}: ${runs.length} fetched...`);
      const data = await apiGet(
        `repos/${repoMeta.nameWithOwner}/actions/runs?per_page=${perPage}&page=${page}&created=${createdFilter}`,
      );
      if (page === 1) {
        sliceTotal = Number(data.total_count || 0);
        if (firstSlice) {
          totalCount = sliceTotal;
          firstSlice = false;
        }
      }
      const batch = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
      if (batch.length === 0) {
        exhaustedSlice = true;
        break;
      }

      sliceFetched += batch.length;
      for (const run of batch) {
        const createdMs = run.created_at ? Date.parse(run.created_at) : NaN;
        if (Number.isFinite(createdMs) && (oldestInSliceMs === null || createdMs < oldestInSliceMs)) {
          oldestInSliceMs = createdMs;
        }
        if (run.id != null) {
          if (seenRunIds.has(run.id)) continue;
          seenRunIds.add(run.id);
        }
        if (runs.length < maxRuns) {
          runs.push(run);
        }
      }

      if (batch.length < perPage || sliceFetched >= sliceTotal) {
        exhaustedSlice = true;
        break;
      }
      page += 1;
    }

    if (runs.length >= maxRuns || exhaustedSlice) {
      break;
    }

    // Hit GitHub's 1,000-result pagination cap for this slice; narrow sliceEndMs to fetch older runs.
    if (sliceTotal > GITHUB_RUNS_WINDOW_CAP && oldestInSliceMs !== null && oldestInSliceMs > sinceMs) {
      slicedPast1000 = true;
      sliceEndMs = oldestInSliceMs < sliceEndMs ? oldestInSliceMs : sliceEndMs - 1000;
    } else {
      break;
    }
  }

  if (runs.length > totalCount) {
    totalCount = runs.length;
  }
  const runsCapped = totalCount > runs.length;

  let doneRuns = 0;
  const enrichedRuns = await mapLimit(runs, API_CONCURRENCY, async (run) => {
    if (run.conclusion === 'action_required' || run.conclusion === 'skipped') {
      doneRuns += 1;
      progress.update(`Scanning ${repoMeta.nameWithOwner}: ${doneRuns}/${runs.length} runs...`);
      return { ...run, jobs: [] };
    }
    const jobs = [];
    let jPage = 1;
    while (true) {
      const jData = await apiGet(
        `repos/${repoMeta.nameWithOwner}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${jPage}`,
      );
      const jBatch = Array.isArray(jData.jobs) ? jData.jobs : [];
      jobs.push(...jBatch);
      if (jBatch.length < 100 || jobs.length >= Number(jData.total_count || jobs.length)) break;
      jPage += 1;
    }
    doneRuns += 1;
    progress.update(`Scanning ${repoMeta.nameWithOwner}: ${doneRuns}/${runs.length} runs...`);
    return { ...run, jobs };
  });

  return {
    nameWithOwner: repoMeta.nameWithOwner,
    isPrivate: repoMeta.isPrivate,
    runsTotalCount: totalCount,
    runsScanned: runs.length,
    runsCapped,
    slicedPast1000,
    runs: enrichedRuns,
  };
}

async function loadDataset(opts, deps = {}) {
  if (opts.fixtures) {
    const raw = fs.readFileSync(opts.fixtures, 'utf8');
    return JSON.parse(raw);
  }

  const apiGet = deps.apiGet || ghApiJson;
  const progress = deps.progress || createProgressReporter();

  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  const sinceMs = nowMs - opts.days * 24 * 60 * 60 * 1000;
  const windowUtc = { start: toIsoSeconds(sinceMs), end: toIsoSeconds(nowMs) };

  try {
    if (opts.org) {
      progress.update(`Listing repositories in org ${opts.org}...`);
      const { repos, totalSeen, totalExact, capped } = await fetchOrgRepos(opts.org, opts.maxRepos, apiGet);
      const repoDatasets = [];
      const skippedRepos = [];
      for (const r of repos) {
        try {
          repoDatasets.push(await fetchRepoRunsAndJobs(r, sinceMs, nowMs, opts.maxRuns, { apiGet, progress }));
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          if (msg.includes('permission') || msg.includes('not found') || msg.includes('SAML')) {
            skippedRepos.push({ nameWithOwner: r.nameWithOwner, reason: msg });
          } else {
            throw err;
          }
        }
      }
      return {
        scope: 'org',
        target: opts.org,
        windowUtc,
        reposTotal: totalSeen,
        reposTotalExact: totalExact,
        reposCapped: capped,
        skippedRepos,
        repos: repoDatasets,
      };
    }

    const repoMeta = opts.repo
      ? await fetchRepoMeta(opts.repo, apiGet)
      : await (deps.resolveCurrentRepo || resolveCurrentRepo)();
    const repoData = await fetchRepoRunsAndJobs(repoMeta, sinceMs, nowMs, opts.maxRuns, { apiGet, progress });
    return {
      scope: 'repo',
      target: repoMeta.nameWithOwner,
      windowUtc,
      reposTotal: 1,
      reposTotalExact: true,
      reposCapped: false,
      skippedRepos: [],
      repos: [repoData],
    };
  } finally {
    progress.clear();
  }
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`gh-mac-minutes ${VERSION}\n`);
    return 0;
  }

  const dataset = await loadDataset(opts);
  const result = analyzeDataset(dataset, opts);

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderReport(result)}\n`);
  }
  return 0;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      const msg = err && err.message ? err.message : String(err);
      process.stderr.write(`Error: ${msg}\n`);
      process.exit(err && Number.isInteger(err.exitCode) ? err.exitCode : 1);
    },
  );
}

module.exports = {
  VERSION,
  PRICING_CHECKED_DATE,
  GITHUB_MACOS_PRICING,
  OWN_MAC_ASSUMPTIONS,
  RENTED_MAC_HOSTS,
  GITHUB_RUNS_WINDOW_CAP,
  parseArgs,
  classifyMacJob,
  billedMinutesForDurationMs,
  computeConcurrency,
  replayOwnMacs,
  computeOwnMacMonthly,
  analyzeDataset,
  renderReport,
  mapGhError,
  toIsoSeconds,
  fetchOrgRepos,
  fetchRepoRunsAndJobs,
  loadDataset,
  main,
};
