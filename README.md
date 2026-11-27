# Faster makefun-diff — diff-speed-01-run-20261126

[![Diff two texts faster](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/shusay12/makefun-diff-speed-01-run-20261126/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/shusay12/makefun-diff-speed-01-run-20261126/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns exactly what makefun-diff returns for every `{old, new}` input, at about 2.2x the speed of the house baseline on the practice set. It keeps only the furthest `x` per `(d, k)` in one flat `Int32Array` V-history (the choice at each step depends only on those values, with the same deletion-wins-ties rule) and backtracks the winning path afterwards, with lines interned to integers.

Built for the [Diff two texts faster bounty](https://make.fun/bounty/diff-speed-01-run-20261126) on [make.fun](https://make.fun/c/diff-speed-01-run-20261126).

## Layout

- `solve.js` — the fast diff (dependency-free ES module, `run(input)` returns the patch as one JSON string)
- `main.ts` — the house driver: reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json`

## Verification

Grade-local on the practice set: 4/4 cases passed. Exact string equality vs makefun-diff 1.0.0 also verified on 12 fresh generated cases, 3,000 randomized small cases and 29 targeted edge cases (empty texts, CRLF, bare endings, 5,000-line texts) with 0 mismatches.
