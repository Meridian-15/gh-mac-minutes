# What do GitHub's macOS runner minutes cost me, and is my own Mac cheaper?

In a public repository, standard GitHub-hosted macOS runners are free, so stay there. In a private repository, GitHub bills standard macOS runners at US$0.062 a minute (US$0.077 for 12-core Intel `large`, US$0.102 for 5-core M2 Pro `xlarge`), rounded up per job, after your plan's monthly compute credit (US$12 Free, US$18 Pro or Team, US$300 Enterprise Cloud). For most small private repositories, GitHub stays cheaper. Above roughly 2,000 to 2,500 billed Mac minutes a month on one Mac, buying a Mac mini (US$899, amortized over 24 months) or renting a dedicated Mac month-to-month (or a monthly Mac you can leave any day and pay only for the days you had it) costs less.

`gh mac-minutes` is a zero-dependency GitHub CLI extension that reads your last 30 days of workflow runs through your own `gh` login, counts your real billed macOS minutes, wait times, and concurrency, and compares GitHub's list price against buying or renting the number of Macs you would need so nobody waits longer than today. Nothing is sent anywhere.

## Two commands

```sh
gh extension install Meridian-15/gh-mac-minutes
gh mac-minutes
```

Check another repository, an organization, or emit JSON for scripts and coding agents:

```sh
gh mac-minutes owner/repo
gh mac-minutes --org your-org
gh mac-minutes --json
gh mac-minutes owner/public-repo --as-if-private
```

Requires [GitHub CLI (`gh`)](https://cli.github.com/) signed in (`gh auth login`) and Node.js 18+.

## Real output

Measured on December 29, 2026 against `Alamofire/Alamofire` (a public repository, priced with `--as-if-private` to show what the same workload would cost in a private repo; without `--as-if-private`, the tool prints `Free on GitHub, stay there.`):

```text
$ gh mac-minutes Alamofire/Alamofire --as-if-private
gh mac-minutes: Alamofire/Alamofire (public, priced as if private) - last 30 days
Scanned 29 of 29 workflow runs (4,350 jobs).

Mac minutes (GitHub-hosted): 8,693 billed min across 2,111 jobs (7,640.5 actual min) -> $538.97 list price
Notes: includes 5,418 min from 1,321 rerun jobs.
Queue wait (queued to started): median 10m 3s, worst tenth (p90) 20m 13s, max 28m 51s (31 Mac jobs never got a runner)
Concurrency: 1,603.5 of 1,763.0 active min (91%) ran 2+ jobs at once (peak 5). Own runner needs 5 Macs so no job waits longer than today.

By workflow:
Workflow       Jobs  Billed min  Cost (USD)
------------  -----  ----------  ----------
Alamofire CI  2,111       8,693     $538.97

By runner label (GitHub prices checked 2026-12-29):
Label     Tier                      Rate/min   Jobs  Billed min  Cost (USD)
--------  ------------------------  --------  -----  ----------  ----------
macos-26  standard (Apple silicon)    $0.062  1,685       7,127     $441.87
xcode-27  standard (Apple silicon)    $0.062    426       1,566      $97.09

Monthly comparison (30 days, prices checked 2026-12-29):
Option                                Macs  Monthly  Notes
----------------------------------  ------  -------  ----------------------------------------------------------------------------------------
GitHub Actions (list)               hosted  $538.97  Before plan credits ($12 Free, $18 Pro/Team, $300 Enterprise, shared with Linux/Windows)
Own Mac mini M6 (16 GB)                  5  $191.17  $899/24 mo ($37.46) + $0.78 power (4.6 kWh at $0.17/kWh, 4 W idle / 70 W load)
Rented: MacMiniForRent (M6, 16 GB)       5  $397.55  $79.51/Mac; Istanbul; no early-cancel refund
Rented: My Remote Mac (M4, 16 GB)        5  $425.00  $85.00/Mac; France; M6 is $149/mo
Rented: Macyou (M6, 16 GB)               5  $590.00  $118.00/Mac; Prague/Dallas; billed monthly
Rented: Roomier (M6, 16 GB)              5  $695.00  $139.00/Mac; Calgary; leave any day, private repos only
Rented: MacinCloud (M4, 16 GB)           5  $825.00  $165.00/Mac; Dedicated server plan

If your team can accept queueing on 1 Mac (simulated p50 22h 35m, p90 51h 36m), 1 own Mac mini is $39.38/mo and 1 rented Mac starts at $79.51/mo.

Verdict: An own or rented Mac costs less than GitHub's $538.97/mo list price for 5 Macs: buying is $191.17/mo over 24 mo (+ power), and renting runs $397.55 to $825.00/mo. On Enterprise Cloud with an unused $300 credit, GitHub drops to $238.97/mo.
```

## How it counts

- **API calls:** reads only via `gh api` (`GET /repos/{owner}/{repo}/actions/runs` and `GET .../jobs?filter=all`), paginated with explicit caps (`--max-runs 200` per repo, `--max-repos 25` for `--org`). When a cap is hit, the output says so out loud.
- **Rounding and reruns:** each completed GitHub-hosted Mac job's `completed_at - started_at` is rounded up to the next whole minute (`Math.ceil`), matching [GitHub's billing rule](https://docs.github.com/en/billing/reference/actions-runner-pricing). Because it passes `filter=all`, every attempt of a rerun job counts. Jobs that never got a runner (`runner_id: null`) count as 0 minutes and are tallied separately. Self-hosted Mac jobs are excluded from GitHub spend.
- **Rates (checked December 29, 2026):** `macos-latest`, `macos-26`, `macos-15`, `xcode-27`, and `macos-*-intel` at US$0.062/min (`actions_macos`); `macos-*-large` at US$0.077/min (`macos_l`, billed even on public repos); `macos-*-xlarge` and `xcode-27-xlarge` at US$0.102/min (`macos_xl`, billed even on public repos).
- **Concurrency and Mac count:** sweeps all executed Mac job intervals to measure overlap and peak concurrency, then replays your actual job arrivals and durations on 1, 2, ..., N dedicated Macs to find the smallest pool where no job waits longer than it did on GitHub.
- **Own Mac mini assumption:** Apple's Mac mini M6 (16 GB, 256 GB) at [US$899](https://www.apple.com/newsroom/2026/09/the-new-mac-mini-and-mac-studio-are-available-today/) divided by 24 months (US$37.46/mo per Mac), plus electricity estimated from [Apple's published 4 W idle and 70 W max](https://support.apple.com/en-us/103253) weighted by your build hours at US$0.17/kWh.
- **Rented Macs:** five dedicated Mac mini hosts' published monthly prices read from each host's pricing page on December 29, 2026, sorted lowest to highest.

## What it can't know

- **How much of your GitHub monthly credit is left:** Free (US$12), Pro and Team (US$18), and Enterprise Cloud (US$300) share one compute credit pool across Linux, Windows, macOS, and cloud sandboxes. The tool shows GitHub's list price before credits and notes the credit sizes beside it.
- **Custom larger runner names:** if your organization created a larger macOS runner with a custom label that doesn't start with `macos-` or `xcode-`, the job API won't identify its SKU.
- **Speed difference between chips:** the replay assumes equal job duration on GitHub's 3-core M1 (7 GB RAM) and a newer 12-core M6 (16 GB RAM) with warm caches. Time one real workflow on both before counting on a speedup.
- **Self-hosted runner handoff delay and upkeep:** GitHub waits up to 60 seconds before re-offering a queued job to a self-hosted runner, and self-hosted Macs require you to manage Xcode updates, disk cleanup, and restarts.
- **Tax, setup fees, and resale value:** all prices are pre-tax list prices; buying a Mac mini has resale value after 24 months, while home/office hosting carries internet and power reliability risk.

## Who made this

We're [Roomier](https://roomier.dev/mac/order?for=month), and we rent out Macs (Meridian 15 Ltd., Calgary, hello@roomier.dev). Our monthly Mac mini M6 is US$139/month with Xcode 27.3 and the iPhone simulator already on it, and you can leave any day and pay only for the days you had it (US$15/day, capped at US$59/week and US$139/month). As a GitHub Actions runner, our Mac takes private repositories only ([how runner setup works](https://roomier.dev/docs/runner)). This extension never recommends us in its output, never calls our servers, and works with any Mac you own or rent anywhere.

---

[MIT License](LICENSE). Not affiliated with GitHub or Apple.
