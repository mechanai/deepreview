import parseDiff from "parse-diff";

export type Category = "generated" | "test" | "mechanical" | "data-config" | "logic";

export interface FileBreakdown {
  path: string;
  category: Category;
  changedLines: number;
  weightedLines: number;
}

export const CATEGORY_WEIGHTS: Record<Category, number> = {
  generated: 0,
  mechanical: 0,
  "data-config": 0.25,
  test: 0.5,
  logic: 1.0,
};

const GENERATED_MARKER = /@generated|Code generated .* DO NOT EDIT/u;

const GENERATED_FILENAME =
  /(\.pb\.(go|ts|js)|_grpc\.pb\.go|\.connect\.go|_pb2\.py|_pb2_grpc\.py|\.twirp\.go)$/u;

const LOCKFILE =
  /(^|\/)(go\.sum|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|stencil\.lock|jsonnetfile\.lock\.json)$|\.lock$/u;

const TEST_PATH =
  /(_test\.go$|\.spec\.[^/]+$|\.test\.[^/]+$|(^|\/)__tests__\/|(^|\/)test\/|(^|\/)spec\/|(^|\/)__snapshots__\/|\.snap$|\.golden$|(^|\/)testdata\/)/u;

const DATA_CONFIG = /\.(json|ya?ml|toml|tf|jsonnet)$/u;

const IMPORT_LINE = /^\s*(import|from|use|require|#include)\b/u;

/** True only if every non-blank changed line is an import/use/require line. */
function isImportOnly(added: string[], removed: string[]): boolean {
  const changed = [...added, ...removed].filter((l) => l.trim() !== "");
  if (changed.length === 0) return false;
  return changed.every((l) => IMPORT_LINE.test(l));
}

export function categorizeFile(
  path: string,
  addedLines: string[],
  removedLines: string[],
  contextLines: string[],
): Category {
  const allText = [...addedLines, ...contextLines];
  if (GENERATED_FILENAME.test(path) || LOCKFILE.test(path)) return "generated";
  if (allText.some((l) => GENERATED_MARKER.test(l))) return "generated";
  if (TEST_PATH.test(path)) return "test";
  if (isImportOnly(addedLines, removedLines)) return "mechanical";
  if (DATA_CONFIG.test(path)) return "data-config";
  return "logic";
}

export function computeBreakdown(diffText: string): FileBreakdown[] {
  const parsed = parseDiff(diffText);
  const result: FileBreakdown[] = [];
  for (const file of parsed) {
    const path = file.to === "/dev/null" ? file.from : file.to;
    if (path === undefined || path === "") continue;

    const added: string[] = [];
    const removed: string[] = [];
    const context: string[] = [];
    for (const chunk of file.chunks) {
      for (const change of chunk.changes) {
        if (change.type === "add") added.push(change.content.slice(1));
        else if (change.type === "del") removed.push(change.content.slice(1));
        else context.push(change.content.slice(1));
      }
    }
    const category = categorizeFile(path, added, removed, context);
    const changedLines = added.length + removed.length;
    result.push({
      path,
      category,
      changedLines,
      weightedLines: changedLines * CATEGORY_WEIGHTS[category],
    });
  }
  return result;
}

export interface StakesHit {
  path: string;
  reasons: string[];
}

const STAKES_SIGNALS: { reason: string; path?: RegExp; line?: RegExp }[] = [
  {
    reason: "auth",
    path: /(auth|credential|token|secret|password|oauth|crypto|signing)/iu,
    line: /(auth|credential|token|secret|password|oauth|scram|\bTLS\b|\bIAM\b|crypto|encrypt|decrypt|signing)/u,
  },
  {
    reason: "migration",
    path: /((^|\/)migrations\/|\.sql$)/u,
    line: /(CREATE INDEX|ALTER TABLE|DROP\b|invalidateCache|cache\.Invalidate)/u,
  },
  {
    reason: "concurrency",
    line: /(go func|sync\.|<-|Mutex|WaitGroup|atomic\.)/u,
  },
  {
    reason: "public-contract",
    path: /\.proto$/u,
  },
];

export function detectStakes(diffText: string): StakesHit[] {
  const breakdown = computeBreakdown(diffText);
  const eligible = new Set(
    breakdown
      .filter((f) => f.category === "logic" || f.category === "data-config")
      .map((f) => f.path),
  );
  const parsed = parseDiff(diffText);
  const hits: StakesHit[] = [];

  for (const file of parsed) {
    const path = file.to === "/dev/null" ? file.from : file.to;
    if (path === undefined || path === "" || !eligible.has(path)) continue;

    const addedText = file.chunks
      .flatMap((c) => c.changes)
      .filter((ch) => ch.type === "add")
      .map((ch) => ch.content.slice(1))
      .join("\n");

    const reasons: string[] = [];
    for (const sig of STAKES_SIGNALS) {
      const pathHit = sig.path?.test(path) ?? false;
      const lineHit = sig.line?.test(addedText) ?? false;
      if (pathHit || lineHit) reasons.push(sig.reason);
    }
    if (reasons.length > 0) hits.push({ path, reasons });
  }
  return hits;
}
