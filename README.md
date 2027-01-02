# What do GitHub's macOS runner minutes cost me, and is my own Mac cheaper?

In a public repository, standard GitHub-hosted macOS runners are free, so stay there. In a private repository, GitHub bills standard macOS runners at US$0.062 a minute (US$0.077 for 12-core Intel `large`, US$0.102 for 5-core M2 Pro `xlarge`), rounded up per job, after your plan's monthly compute credit (US$12 Free, US$18 Pro or Team, US$300 Enterprise Cloud). For most small private repositories, GitHub stays cheaper; above roughly 2,000 to 2,500 billed Mac minutes a month on one Mac, buying or renting a dedicated Mac costs less.

Made by [Roomier](https://roomier.dev/mac/order?for=month) (Meridian 15 Ltd., Calgary). We rent dedicated 16 GB Mac mini M6 machines at US$139/month (leave any day and you only pay for the days you had it; US$15/day, US$59/week; [private repositories only as a GitHub runner](https://roomier.dev/docs/runner)). This extension is read-only, calls only GitHub's API through your own `gh` login, sends nothing anywhere else, never pushes us in its verdict, and works with any Mac you own or rent.

## One command

```sh
gh extension install Meridian-15/gh-mac-minutes && gh mac-minutes
```

Requires [GitHub CLI (`gh`)](https://cli.github.com/) signed in (`gh auth login`), [Node.js](https://nodejs.org/) 18+, and on Windows, Git Bash (`sh`, included with [Git for Windows](https://git-scm.com/download/win), which `gh` uses to run script extensions).

On January 2, 2027, Roomier simulated 100 private macOS jobs over 30 days, assuming that each job takes 33 minutes on either platform and that no plan credit remains. At the rate above, standard GitHub macOS runners cost US$204.60, while a Roomier Mac running one job at a time costs US$139 a month and handles the jobs without delay if they arrive sequentially. In a second simulation, jobs arrive in pairs every six hours, so on one Mac the second job in each pair waits 33 minutes for the first to finish. Two Macs would avoid that wait but would cost US$278 a month, which is more than the GitHub runners in this example.

## Real output

Measured on December 29, 2026 against `Alamofire/Alamofire` (a public repository, priced with `--as-if-private` to model private billing; without `--as-if-private`, the tool prints `Free on GitHub, stay there.`):

```text
$ gh mac-minutes Alamofire/Alamofire --as-if-private
gh mac-minutes: Alamofire/Alamofire (public, priced as if private) - last 30 days
Scanned 28 of 28 workflow runs (4,350 jobs).

Mac minutes (GitHub-hosted): 8,693 billed min across 2,111 jobs (7,640.5 actual min) -> $538.97 list price
Notes: includes 5,418 min from 1,321 rerun jobs; includes 128 min from 13 cancelled jobs that started.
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
Rented: MacMiniForRent (M6, 16 GB)       5  $397.55  $79.51/Mac; Istanbul; non-refundable
Rented: My Remote Mac (M4, 16 GB)        5  $425.00  $85.00/Mac; France; M6 is $149/mo
Rented: Macyou (M6, 16 GB)               5  $590.00  $118.00/Mac; Europe/US; billed monthly
Rented: Roomier (M6, 16 GB)              5  $695.00  $139.00/Mac; Calgary; leave any day, private repos only
Rented: MacinCloud (M4, 8/16 GB)         5  $825.00  $165.00/Mac; Dedicated server plan

If your team can accept queueing on 1 Mac (simulated p50 22h 35m, p90 51h 36m), 1 own Mac mini is $39.38/mo and 1 rented Mac starts at $79.51/mo.

Verdict: Buying ($191.17/mo over 24 mo + power) and the lower-priced rented Macs (from $397.55/mo; full range $397.55 to $825.00/mo) cost less than GitHub's $538.97/mo list price for 5 Macs. On Enterprise Cloud with an unused $300 credit, GitHub drops to $238.97/mo.
```

## More usage

```sh
gh mac-minutes owner/repo
gh mac-minutes --org your-org
gh mac-minutes --days 14 --max-runs 1500
gh mac-minutes --json
gh mac-minutes owner/public-repo --as-if-private
```

Private organizations: your `gh` token needs read access to the org's repositories and Actions (`gh auth refresh -s repo,read:org`, or `Actions: read` on a fine-grained token). If your org enforces SAML SSO, authorize the `gh` token for that org in GitHub Settings -> Applications.

## How it counts

- **Read-only API calls:** uses `gh api -X GET` against `GET /repos/{owner}/{repo}/actions/runs` (exact UTC timestamp window) and `GET .../jobs?filter=all`. Default caps are `--max-runs 200` per repo (up to 5,000, automatically slicing time windows past GitHub's 1,000-result filtered-list cap) and `--max-repos 25` for `--org`. When a cap is hit, the output says so.
- **Rounding, reruns, and cancelled jobs:** each completed GitHub-hosted Mac job's `completed_at - started_at` is rounded up to the next whole minute (`Math.ceil`), matching [GitHub's runner pricing rules](https://docs.github.com/en/billing/reference/actions-runner-pricing). Passing `filter=all` includes every rerun attempt. Jobs cancelled after getting a runner are billed for the minutes they ran; jobs that never got a runner (`runner_id` empty or `0`) count as 0 minutes and are tallied separately. Self-hosted Mac jobs are excluded from GitHub spend.
- **GitHub rates (checked December 29, 2026):** `macos-latest`, `macos-26`, `macos-15`, `xcode-27`, and `macos-*-intel` at US$0.062/min (`actions_macos`, free on public repos); `macos-*-large` at US$0.077/min (`macos_l`, billed even on public repos); `macos-*-xlarge` and `xcode-27-xlarge` at US$0.102/min (`macos_xl`, billed even on public repos). Included monthly compute credits ([US$12 Free, US$18 Pro/Team, US$300 Enterprise Cloud](https://docs.github.com/en/billing/reference/product-usage-included)) are tracked as dollars, not minutes.
- **Concurrency and Mac count:** sweeps all executed Mac job intervals to measure overlap and peak concurrency, then replays your actual job arrivals and durations on 1, 2, ..., N dedicated Macs to find the smallest pool where no job waits longer than it did on GitHub.
- **Own Mac mini assumption:** Apple's Mac mini M6 (16 GB, 256 GB) at [US$899](https://www.apple.com/newsroom/2026/09/the-new-mac-mini-and-mac-studio-are-available-today/) divided by 24 months (US$37.46/mo per Mac), plus electricity from [Apple's published 4 W idle and 70 W max](https://support.apple.com/en-us/103253) weighted by your build hours at US$0.17/kWh.

## Rented Mac hosts in the comparison table (checked December 29, 2026)

Sorted lowest monthly USD list price to highest, read directly from each host's pricing page on December 29, 2026:

| Host | Spec | Monthly (USD) | Notes | Source |
| --- | --- | ---: | --- | --- |
| MacMiniForRent | M6, 16 GB | $79.51 | Istanbul; non-refundable | [Pricing](https://macminiforrent.com/pricing) |
| My Remote Mac | M4, 16 GB | $85.00 | France; M6 is $149/mo | [Pricing](https://myremotemac.com/pricing) |
| Macyou | M6, 16 GB | $118.00 | Europe/US; billed monthly | [Pricing](https://macyou.co/pricing) |
| Roomier | M6, 16 GB | $139.00 | Calgary; leave any day, private repos only | [Pricing](https://roomier.dev/v1/macs) |
| MacinCloud | M4, 8/16 GB | $165.00 | Dedicated server plan | [Pricing](https://www.macincloud.com/pages/dedicated.html) |

## What it can't know

- **How much of your GitHub monthly credit is left:** Free (US$12), Pro and Team (US$18), and Enterprise Cloud (US$300) share one compute credit pool across Linux, Windows, macOS, and cloud sandboxes. The tool shows GitHub's list price before credits and notes the credit sizes beside it.
- **Custom larger runner names:** if your organization created a larger macOS runner with a custom label that doesn't start with `macos-` or `xcode-`, the job API won't identify its SKU.
- **Speed difference between chips:** the replay assumes equal job duration on GitHub's 3-core M1 (7 GB RAM) and a newer 12-core M6 (16 GB RAM) with warm caches, so it counts against a Mac of your own. In our test of three open iOS apps on one night, an M6 was [4 to 13 times faster](https://roomier.dev/mac/mac-mini-m6-vs-github-macos-runner) than GitHub's standard Mac with 3 cores ([every run](https://github.com/Meridian-15/ios-build-times/tree/main/results/2026-12-30)). Time one real workflow of yours on both before you count on it.
- **Self-hosted runner handoff delay and upkeep:** GitHub waits up to 60 seconds before re-offering a queued job to a self-hosted runner, and self-hosted Macs require you to manage Xcode updates, disk cleanup, and restarts.
- **Tax, setup fees, and resale value:** all prices are pre-tax list prices; buying a Mac mini has resale value after 24 months, while home or office hosting carries internet and power reliability risk.

## Related tools

If you need something slightly different, these tools cover adjacent jobs well:

- [`codiform/gh-actions-usage`](https://github.com/codiform/gh-actions-usage): Go `gh` extension for raw elapsed job duration across all OSes in a UTC calendar month (includes self-hosted time; does not round up per minute, apply macOS runner pricing, or compare dedicated Macs).
- [`Stooooooop/gh-macqueue`](https://github.com/Stooooooop/gh-macqueue): diagnoses stuck or cancelled macOS and Xcode jobs across attempts to tell you whether a runner ever started and whether to retry.
- [`Prymera-Consulting-Private-Limited/gh-ci-meter`](https://github.com/Prymera-Consulting-Private-Limited/gh-ci-meter): measures all-OS Actions usage, queue waits, busy hours, and generic self-hosted runner pool sizing.
- [`NoelKhan/gh-minutes`](https://github.com/NoelKhan/gh-minutes): tracks all-OS Actions minutes against a monthly quota and suggests workflow YAML optimizations.
- [`ssulei7/gh-runner-usage`](https://github.com/ssulei7/gh-runner-usage): calculates average workflow duration per runner label across an organization.
- [GitHub Enhanced Billing Usage Report](https://docs.github.com/en/billing/concepts/product-billing/github-actions): official billed totals by repository and SKU (requires org owner or billing-manager permissions; no per-workflow breakdown, queue wait, or Mac sizing).

`gh mac-minutes` focuses specifically on macOS billing (`actions_macos`, `macos_l`, `macos_xl`), queue waits and concurrency sizing, and comparing GitHub list price against buying or renting dedicated Macs.

---

[MIT License](LICENSE). Not affiliated with GitHub or Apple. Contact: hello@roomier.dev.
