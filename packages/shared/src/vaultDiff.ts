/**
 * Line comparison of two versions of a note, for reviewing a save conflict
 * side by side. Bounded: past a size the middle of the files is shown as
 * replaced wholesale instead of being aligned line by line.
 */

export interface VaultDiffRow {
  readonly kind: "same" | "changed" | "removed" | "added";
  /** One-based line and its text on each side; null where the side has no line. */
  readonly leftLine: number | null;
  readonly left: string | null;
  readonly rightLine: number | null;
  readonly right: string | null;
}

export interface VaultDiff {
  readonly rows: ReadonlyArray<VaultDiffRow>;
  /** False when the files were too large to align and the middle is shown as replaced. */
  readonly aligned: boolean;
}

export const VAULT_DIFF_LIMITS = {
  /** Cells of the alignment table: lines on one side times lines on the other. */
  maximumCells: 4_000_000,
} as const;

/** Which lines of `left` and `right` pair up, as index pairs in order. */
function commonLines(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): ReadonlyArray<readonly [number, number]> {
  const width = right.length + 1;
  // Longest common subsequence lengths of the suffixes starting at each pair.
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      lengths[row * width + column] =
        left[row] === right[column]
          ? (lengths[(row + 1) * width + column + 1] ?? 0) + 1
          : Math.max(
              lengths[(row + 1) * width + column] ?? 0,
              lengths[row * width + column + 1] ?? 0,
            );
    }
  }
  const pairs: Array<readonly [number, number]> = [];
  let row = 0;
  let column = 0;
  while (row < left.length && column < right.length) {
    if (left[row] === right[column]) {
      pairs.push([row, column]);
      row += 1;
      column += 1;
    } else if (
      (lengths[(row + 1) * width + column] ?? 0) >= (lengths[row * width + column + 1] ?? 0)
    ) {
      row += 1;
    } else {
      column += 1;
    }
  }
  return pairs;
}

export function diffVaultText(leftText: string, rightText: string): VaultDiff {
  const left = leftText.split("\n");
  const right = rightText.split("\n");
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const leftMiddle = left.slice(prefix, left.length - suffix);
  const rightMiddle = right.slice(prefix, right.length - suffix);
  const aligned = leftMiddle.length * rightMiddle.length <= VAULT_DIFF_LIMITS.maximumCells;
  const pairs = aligned ? commonLines(leftMiddle, rightMiddle) : [];

  const rows: Array<VaultDiffRow> = [];
  const same = (leftIndex: number, rightIndex: number) => {
    const text = left[leftIndex] ?? "";
    rows.push({
      kind: "same",
      leftLine: leftIndex + 1,
      left: text,
      rightLine: rightIndex + 1,
      right: text,
    });
  };
  // Lines between two matches sit side by side: replaced where both sides have one.
  const between = (leftFrom: number, leftTo: number, rightFrom: number, rightTo: number) => {
    const count = Math.max(leftTo - leftFrom, rightTo - rightFrom);
    for (let offset = 0; offset < count; offset += 1) {
      const leftIndex = leftFrom + offset < leftTo ? leftFrom + offset : null;
      const rightIndex = rightFrom + offset < rightTo ? rightFrom + offset : null;
      rows.push({
        kind: leftIndex === null ? "added" : rightIndex === null ? "removed" : "changed",
        leftLine: leftIndex === null ? null : leftIndex + 1,
        left: leftIndex === null ? null : (left[leftIndex] ?? ""),
        rightLine: rightIndex === null ? null : rightIndex + 1,
        right: rightIndex === null ? null : (right[rightIndex] ?? ""),
      });
    }
  };

  for (let index = 0; index < prefix; index += 1) same(index, index);
  let leftAt = prefix;
  let rightAt = prefix;
  for (const [leftOffset, rightOffset] of pairs) {
    between(leftAt, prefix + leftOffset, rightAt, prefix + rightOffset);
    same(prefix + leftOffset, prefix + rightOffset);
    leftAt = prefix + leftOffset + 1;
    rightAt = prefix + rightOffset + 1;
  }
  between(leftAt, left.length - suffix, rightAt, right.length - suffix);
  for (let index = suffix; index > 0; index -= 1) same(left.length - index, right.length - index);
  return { rows, aligned };
}

export type VaultDiffSection =
  | { readonly kind: "rows"; readonly rows: ReadonlyArray<VaultDiffRow> }
  | {
      readonly kind: "unchanged";
      readonly count: number;
      /** One-based line on the left where the folded run starts. */
      readonly leftLine: number;
    };

/**
 * The differing rows with `context` unchanged rows around each, and a count
 * in place of every longer unchanged run. At most `maximumRows` rows are kept;
 * `truncated` says when differences were left out.
 */
export function collapseVaultDiff(
  diff: VaultDiff,
  context: number,
  maximumRows: number,
): { readonly sections: ReadonlyArray<VaultDiffSection>; readonly truncated: boolean } {
  const { rows } = diff;
  const keep = new Uint8Array(rows.length);
  rows.forEach((row, index) => {
    if (row.kind === "same") return;
    const from = Math.max(0, index - context);
    const to = Math.min(rows.length - 1, index + context);
    for (let near = from; near <= to; near += 1) keep[near] = 1;
  });
  const sections: Array<VaultDiffSection> = [];
  let kept = 0;
  let index = 0;
  while (index < rows.length) {
    let end = index;
    const visible = keep[index] === 1;
    while (end < rows.length && (keep[end] === 1) === visible) end += 1;
    if (!visible) {
      sections.push({
        kind: "unchanged",
        count: end - index,
        leftLine: rows[index]?.leftLine ?? 0,
      });
    } else {
      const room = maximumRows - kept;
      if (room <= 0) return { sections, truncated: true };
      const slice = rows.slice(index, Math.min(end, index + room));
      sections.push({ kind: "rows", rows: slice });
      kept += slice.length;
      if (slice.length < end - index) return { sections, truncated: true };
    }
    index = end;
  }
  return { sections, truncated: false };
}
