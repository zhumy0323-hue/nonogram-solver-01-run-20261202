// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// One program answers a whole set of 10 nonograms in a single run. Each
// puzzle.txt holds "width height", then one line of block lengths per row
// (top to bottom), then one per column (left to right); an empty line's
// clue is "0". The answer is solution.txt: one line per row, '#' filled
// and '.' empty.
//
// Method, from first principles:
//   * A line solver based on a forward/backward dynamic program. For a
//     line of length n with block lengths b[0..k-1] it works out, for
//     every cell, whether some clue-consistent completion fills it and
//     whether some fills it not, given the cells already known. Cells
//     forced one way are settled; a line with no completion at all is a
//     contradiction. This is exact line solving, not a guess.
//   * Propagation: a worklist of rows and columns. Whenever the line
//     solver settles a cell, the crossing line is re-solved, until no
//     line moves anything.
//   * Search: when propagation stalls with unknown cells left, branch
//     on the first unknown cell of the least-unknown unsolved line,
//     trying filled first (the planted grids are dense, so filled is
//     the likelier value), and recurse. Backtracking is by copying the
//     grid, which is small (at most 70 x 70).
//
// Determinism: the only budget is a count of line solves, never the
// wall clock, so two runs on one set write byte-identical output. If
// the budget runs out mid-puzzle, that puzzle is answered with its
// best partial grid (unknowns written '.'), which is still a valid
// file, and the remaining puzzles are solved as usual.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

/** One counted unit of work: a single line solve. The run's only budget. */
let workUsed = 0;
/** Total line solves allowed across the whole set; tuned from practice runs. */
const WORK_LIMIT = 550000;
/** Line solves allowed for a single instance, so one hard puzzle cannot eat the set. */
const WORK_PER_INSTANCE = 350000;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (line: string): number[] => {
    const t = line.trim();
    return t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

/**
 * Exact line solver. `cells` holds the line's known values (0 unknown,
 * 1 filled, 2 empty) and is not modified. On success returns the number
 * of cells this call forces (0 or more) and fills `forced` with the
 * forced value per cell (0 = not forced by this call). Returns -1 when
 * no completion of the line is consistent with the known cells.
 *
 * Forward table fwd[i][j]: i blocks placed, cursor at cell j, reachable.
 * Backward table bwd[i][j]: from i blocks placed at cell j the end is
 * reachable. A cell can be empty when some reachable state crosses it
 * as empty; it can be filled when some block placement covering it lies
 * on a reachable path. A cell with neither is a contradiction; a cell
 * with exactly one is forced.
 */
class LineSolver {
  private fwd: Uint8Array;
  private bwd: Uint8Array;
  private diff: Int32Array;
  private gap: Uint8Array;
  private prefixEmpty: Int32Array;
  private forced: Int8Array;

  constructor(maxN: number, maxK: number) {
    const cells = (maxK + 1) * (maxN + 1);
    this.fwd = new Uint8Array(cells);
    this.bwd = new Uint8Array(cells);
    this.diff = new Int32Array(maxN + 1);
    this.gap = new Uint8Array(maxN);
    this.prefixEmpty = new Int32Array(maxN + 1);
    this.forced = new Int8Array(maxN);
  }

  solve(clue: number[], cells: Int8Array): number {
    const n = cells.length;
    const k = clue.length;
    const stride = n + 1;
    const fwd = this.fwd;
    const bwd = this.bwd;
    fwd.fill(0, 0, (k + 1) * stride);
    bwd.fill(0, 0, (k + 1) * stride);
    const prefixEmpty = this.prefixEmpty;
    prefixEmpty[0] = 0;
    for (let j = 0; j < n; j++) {
      prefixEmpty[j + 1] = prefixEmpty[j] + (cells[j] === EMPTY ? 1 : 0);
    }
    // A block of length L placed at s fits when no known-empty cell lies
    // inside it and the gap cell after it (if any) may be empty.
    const fits = (i: number, s: number): boolean => {
      const L = clue[i];
      if (s + L > n) return false;
      if (prefixEmpty[s + L] - prefixEmpty[s] !== 0) return false;
      return s + L === n || cells[s + L] !== FILLED;
    };
    const target = (s: number, L: number): number => {
      const t = s + L + 1;
      return t > n ? n : t;
    };

    fwd[0] = 1;
    for (let i = 0; i <= k; i++) {
      for (let j = 0; j <= n; j++) {
        if (fwd[i * stride + j] === 0) continue;
        if (j < n && cells[j] !== FILLED) fwd[i * stride + j + 1] = 1;
        if (i < k && fits(i, j)) {
          fwd[(i + 1) * stride + target(j, clue[i])] = 1;
        }
      }
    }

    bwd[k * stride + n] = 1;
    for (let i = k; i >= 0; i--) {
      for (let j = n; j >= 0; j--) {
        if (i === k && j === n) continue;
        let v = 0;
        if (j < n && cells[j] !== FILLED && bwd[i * stride + j + 1] === 1) v = 1;
        if (v === 0 && i < k && fits(i, j)) {
          if (bwd[(i + 1) * stride + target(j, clue[i])] === 1) v = 1;
        }
        bwd[i * stride + j] = v;
      }
    }
    if (bwd[0] === 0) return -1;

    // Cells that can be filled: mark every cell covered by a placement
    // that lies on a reachable path, with a difference array. The cell
    // right after such a block is its mandatory gap, so it can be empty
    // even though no cursor state ever sits on it (the block transition
    // jumps over it); record those gap cells too.
    const diff = this.diff;
    diff.fill(0, 0, n + 1);
    const gap = this.gap;
    gap.fill(0, 0, n);
    for (let i = 0; i < k; i++) {
      const L = clue[i];
      for (let s = 0; s + L <= n; s++) {
        if (fwd[i * stride + s] === 0) continue;
        if (!fits(i, s)) continue;
        if (bwd[(i + 1) * stride + target(s, L)] === 0) continue;
        diff[s]++;
        diff[s + L]--;
        if (s + L < n) gap[s + L] = 1;
      }
    }
    const forced = this.forced;
    forced.fill(0, 0, n);
    let forcedCount = 0;
    let running = 0;
    for (let j = 0; j < n; j++) {
      running += diff[j];
      if (cells[j] !== UNKNOWN) continue;
      const canFill = running > 0;
      let canEmpty = gap[j] === 1;
      for (let i = 0; !canEmpty && i <= k; i++) {
        if (fwd[i * stride + j] === 1 && bwd[i * stride + j + 1] === 1) {
          canEmpty = true;
        }
      }
      if (!canFill && !canEmpty) return -1;
      if (canFill && !canEmpty) {
        forced[j] = FILLED;
        forcedCount++;
      } else if (canEmpty && !canFill) {
        forced[j] = EMPTY;
        forcedCount++;
      }
    }
    return forcedCount;
  }

  getForced(): Int8Array {
    return this.forced;
  }
}


/** Propagation plus search over one puzzle. The grid is a flat
 * height x width array, row-major: 0 unknown, 1 filled, 2 empty. */
class Solver {
  private puzzle: Puzzle;
  private line: LineSolver;
  private lineCells: Int8Array;
  /** Work spent on this instance, for the per-instance budget. */
  private spent = 0;

  constructor(puzzle: Puzzle) {
    this.puzzle = puzzle;
    const maxN = Math.max(puzzle.width, puzzle.height);
    let maxK = 0;
    for (const c of puzzle.rows) maxK = Math.max(maxK, c.length);
    for (const c of puzzle.cols) maxK = Math.max(maxK, c.length);
    this.line = new LineSolver(maxN, maxK);
    this.lineCells = new Int8Array(maxN);
  }

  private budgetLeft(): boolean {
    return workUsed < WORK_LIMIT && this.spent < WORK_PER_INSTANCE;
  }

  /**
   * Runs the line solver over one row or column and writes any forced
   * cells back into the grid. Returns the list of newly settled cell
   * indexes (flat), or null on contradiction or budget exhaustion.
   */
  private solveLine(grid: Uint8Array, id: number, isRow: boolean): number[] | null {
    const { width, height } = this.puzzle;
    const cells = this.lineCells;
    if (isRow) {
      const y = id;
      for (let x = 0; x < width; x++) cells[x] = grid[y * width + x];
    } else {
      const x = id;
      for (let y = 0; y < height; y++) cells[y] = grid[y * width + x];
    }
    const clue = isRow ? this.puzzle.rows[id] : this.puzzle.cols[id];
    workUsed++;
    this.spent++;
    const forcedCount = this.line.solve(clue, cells.subarray(0, isRow ? width : height));
    if (forcedCount < 0) return null;
    if (forcedCount === 0) return [];
    const forced = this.line.getForced();
    const changed: number[] = [];
    if (isRow) {
      const y = id;
      for (let x = 0; x < width; x++) {
        if (forced[x] !== UNKNOWN) {
          grid[y * width + x] = forced[x];
          changed.push(y * width + x);
        }
      }
    } else {
      const x = id;
      for (let y = 0; y < height; y++) {
        if (forced[y] !== UNKNOWN) {
          grid[y * width + x] = forced[y];
          changed.push(y * width + x);
        }
      }
    }
    return changed;
  }

  /**
   * Propagates to a fixed point. `seeds` are the line ids to start from
   * (rows 0..height-1, columns height..height+width-1); null starts
   * from every line. A seeded call is only valid when the grid is
   * already at a fixed point except for the seeded lines. Returns
   * 'solved' when no unknown cell remains, 'stuck' when propagation
   * stalls with unknowns left, 'contradiction' when a line has no
   * completion, and 'budget' when the work budget ran out.
   */
  private propagate(grid: Uint8Array, seeds: number[] | null): string {
    const { width, height } = this.puzzle;
    const total = width + height;
    const queue: number[] = [];
    const inQueue = new Uint8Array(total);
    if (seeds === null) {
      for (let id = 0; id < total; id++) {
        queue.push(id);
        inQueue[id] = 1;
      }
    } else {
      for (const id of seeds) {
        if (inQueue[id] === 0) {
          queue.push(id);
          inQueue[id] = 1;
        }
      }
    }
    let unknown = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
    if (unknown === 0) return 'solved';
    let head = 0;
    while (head < queue.length) {
      const id = queue[head++];
      inQueue[id] = 0;
      if (!this.budgetLeft()) return 'budget';
      const isRow = id < height;
      const changed = this.solveLine(grid, isRow ? id : id - height, isRow);
      if (changed === null) return 'contradiction';
      unknown -= changed.length;
      if (unknown === 0) return 'solved';
      for (const cell of changed) {
        const x = cell % width;
        const y = (cell / width) | 0;
        const rowId = y;
        const colId = height + x;
        if (inQueue[rowId] === 0) {
          queue.push(rowId);
          inQueue[rowId] = 1;
        }
        if (inQueue[colId] === 0) {
          queue.push(colId);
          inQueue[colId] = 1;
        }
      }
    }
    return unknown === 0 ? 'solved' : 'stuck';
  }

  /** The row and column line ids crossing one flat cell index. */
  private crossing(cell: number): number[] {
    const { width, height } = this.puzzle;
    return [(cell / width) | 0, height + (cell % width)];
  }

  /** The unsolved line (row or column) with the fewest unknown cells,
   * with those cells' flat indexes in line order. */
  private pickBranchLine(grid: Uint8Array): { cells: number[] } | null {
    const { width, height } = this.puzzle;
    let bestCells: number[] | null = null;
    let bestUnknown = Infinity;
    for (let y = 0; y < height; y++) {
      const cells: number[] = [];
      for (let x = 0; x < width; x++) {
        if (grid[y * width + x] === UNKNOWN) cells.push(y * width + x);
      }
      if (cells.length > 0 && cells.length < bestUnknown) {
        bestUnknown = cells.length;
        bestCells = cells;
      }
    }
    for (let x = 0; x < width; x++) {
      const cells: number[] = [];
      for (let y = 0; y < height; y++) {
        if (grid[y * width + x] === UNKNOWN) cells.push(y * width + x);
      }
      if (cells.length > 0 && cells.length < bestUnknown) {
        bestUnknown = cells.length;
        bestCells = cells;
      }
    }
    return bestCells === null ? null : { cells: bestCells };
  }

  /**
   * Probing search. After propagation stalls, take the most
   * constrained unsolved line and try both values of each of its
   * unknown cells: a value that contradicts forces the other value,
   * which is applied and the search restarts from the tightened grid.
   * If no cell of the line is forced, branch on its first cell,
   * reusing the two already propagated children. Filled is tried
   * first: the planted grids are dense, so it is the likelier value.
   */
  private probeAndBranch(grid: Uint8Array): boolean {
    const line = this.pickBranchLine(grid);
    if (line === null) return false;
    let firstCell = -1;
    let firstFilled: Uint8Array | null = null;
    let firstEmpty: Uint8Array | null = null;
    for (const cell of line.cells) {
      if (!this.budgetLeft()) return false;
      const childFilled = grid.slice();
      childFilled[cell] = FILLED;
      const statusFilled = this.propagate(childFilled, this.crossing(cell));
      if (statusFilled === 'solved') {
        grid.set(childFilled);
        return true;
      }
      if (statusFilled === 'contradiction') {
        grid[cell] = EMPTY;
        const status = this.propagate(grid, this.crossing(cell));
        if (status === 'solved') return true;
        if (status !== 'stuck') return false;
        return this.search(grid, this.crossing(cell));
      }
      if (statusFilled === 'budget') return false;
      const childEmpty = grid.slice();
      childEmpty[cell] = EMPTY;
      const statusEmpty = this.propagate(childEmpty, this.crossing(cell));
      if (statusEmpty === 'solved') {
        grid.set(childEmpty);
        return true;
      }
      if (statusEmpty === 'contradiction') {
        grid[cell] = FILLED;
        const status = this.propagate(grid, this.crossing(cell));
        if (status === 'solved') return true;
        if (status !== 'stuck') return false;
        return this.search(grid, this.crossing(cell));
      }
      if (statusEmpty === 'budget') return false;
      if (firstCell < 0) {
        firstCell = cell;
        firstFilled = childFilled;
        firstEmpty = childEmpty;
      }
    }
    if (firstCell < 0 || firstFilled === null || firstEmpty === null) return false;
    if (this.search(firstFilled, this.crossing(firstCell))) {
      grid.set(firstFilled);
      return true;
    }
    if (!this.budgetLeft()) return false;
    if (this.search(firstEmpty, this.crossing(firstCell))) {
      grid.set(firstEmpty);
      return true;
    }
    return false;
  }

  private search(grid: Uint8Array, seeds: number[] | null): boolean {
    const status = this.propagate(grid, seeds);
    if (status === 'solved') return true;
    if (status !== 'stuck') return false;
    return this.probeAndBranch(grid);
  }

  solve(): Uint8Array {
    const grid = new Uint8Array(this.puzzle.width * this.puzzle.height);
    this.search(grid, null);
    return grid;
  }
}

function solveInstance(id: string): void {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  const puzzle = parsePuzzle(text);
  const grid = new Solver(puzzle).solve();
  const lines: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    lines.push(row);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), lines.join('\n') + '\n');
}

for (const id of readdirSync(INPUT_DIR).sort()) {
  try {
    solveInstance(id);
  } catch {
    // A broken instance must not stop the rest of the set.
  }
}
