[![competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/zhumy0323-hue/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/zhumy0323-hue/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

# nonogram-solver-01-run-20261202

A fast, deterministic nonogram solver for [nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202): one program answers all 10 instances of a set in a single run, within the 60-second wall budget.

## How it works

- **Exact line solver**: a forward/backward dynamic program over each row and column works out, for every cell, whether some clue-consistent completion fills it and whether some leaves it empty. Cells forced one way are settled; a line with no completion is a contradiction.
- **Propagation**: a worklist of rows and columns re-solves a line whenever a cell on it is settled, until no line moves anything.
- **Search**: when propagation stalls, the solver branches on the first unknown cell of the least-unknown unsolved line (filled first, since the planted grids are dense), with backtracking by copying the grid.
- **Determinism**: the only budget is a count of line solves, never the wall clock, so two runs on one set write byte-identical output. If the budget runs out mid-puzzle, that puzzle is answered with its best partial grid and the rest of the set is still solved.

## Run

```sh
MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

`main.ts` is plain TypeScript with erasable syntax only (Node 22 type stripping, no build step, no dependencies). It reads `<input>/<id>/puzzle.txt` for every instance and writes `<output>/<id>/solution.txt` (`#` filled, `.` empty, one line per row).

## License

MIT — see [LICENSE](LICENSE).
