import type { GuardCounts } from "../types.js";
import type { TsModule } from "./load-ts.js";

export function emptyCounts(): GuardCounts {
  return {
    anyKeyword: 0,
    tsIgnore: 0,
    tsExpectError: 0,
    tsNocheck: 0,
    eslintDisable: 0,
    nosonar: 0,
    doubleCast: 0,
    nonNull: 0,
    definiteAssignment: 0,
    definiteAssignmentDecorated: 0,
    plainCast: 0,
  };
}

export function countGuards(tsm: TsModule, fileName: string, text: string): GuardCounts {
  const sf = tsm.createSourceFile(
    fileName,
    text,
    tsm.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? tsm.ScriptKind.TSX : tsm.ScriptKind.TS
  );
  const counts = emptyCounts();
  const consumed = new Set<import("typescript").Node>();

  function visit(node: import("typescript").Node): void {
    if (node.kind === tsm.SyntaxKind.AnyKeyword) {
      counts.anyKeyword++;
    }

    if (tsm.isAsExpression(node) || tsm.isTypeAssertionExpression(node)) {
      if (!consumed.has(node)) {
        if (tsm.isConstTypeReference(node.type)) {
          // ignore as const
        } else {
          let inner = node.expression;
          while (tsm.isParenthesizedExpression(inner)) {
            inner = inner.expression;
          }

          if (
            (tsm.isAsExpression(inner) || tsm.isTypeAssertionExpression(inner)) &&
            (inner.type.kind === tsm.SyntaxKind.UnknownKeyword || inner.type.kind === tsm.SyntaxKind.AnyKeyword)
          ) {
            counts.doubleCast++;
            consumed.add(inner);
          } else {
            counts.plainCast++;
          }
        }
      }
    }

    if (tsm.isNonNullExpression(node)) {
      counts.nonNull++;
    }

    if (tsm.isPropertyDeclaration(node) && node.exclamationToken) {
      if (tsm.canHaveDecorators(node) && (tsm.getDecorators(node)?.length ?? 0) > 0) {
        counts.definiteAssignmentDecorated++;
      } else {
        counts.definiteAssignment++;
      }
    }

    if (tsm.isVariableDeclaration(node) && node.exclamationToken) {
      counts.definiteAssignment++;
    }

    tsm.forEachChild(node, visit);
  }

  visit(sf);

  const seenComments = new Set<number>();

  function walk(node: import("typescript").Node): void {
    const start = node.getFullStart();
    const leading = tsm.getLeadingCommentRanges(text, start);
    if (leading) {
      for (const range of leading) {
        if (!seenComments.has(range.pos)) {
          processComment(text.slice(range.pos, range.end));
          seenComments.add(range.pos);
        }
      }
    }

    node.getChildren(sf).forEach(walk);

    const end = node.getEnd();
    const trailing = tsm.getTrailingCommentRanges(text, end);
    if (trailing) {
      for (const range of trailing) {
        if (!seenComments.has(range.pos)) {
          processComment(text.slice(range.pos, range.end));
          seenComments.add(range.pos);
        }
      }
    }
  }

  function processComment(c: string): void {
    if (c.includes("@ts-ignore")) counts.tsIgnore++;
    if (c.includes("@ts-expect-error")) counts.tsExpectError++;
    if (c.includes("@ts-nocheck")) counts.tsNocheck++;
    if (c.includes("eslint-disable")) counts.eslintDisable++;
    if (c.includes("NOSONAR")) counts.nosonar++;
  }

  walk(sf);

  return counts;
}

export type GuardVerdict = {
  verdict: "clean" | "B" | "BLOCKED";
  reasons: string[];
  base: GuardCounts;
  head: GuardCounts;
};

export function judgeGuard(base: GuardCounts, head: GuardCounts, maxPlainCastsForTierA: number): GuardVerdict {
  const reasons: string[] = [];
  const blocking: string[] = [];
  const tierB: string[] = [];

  const blockingFields: [keyof GuardCounts, string][] = [
    ["anyKeyword", "any"],
    ["tsIgnore", "@ts-ignore"],
    ["tsExpectError", "@ts-expect-error"],
    ["tsNocheck", "@ts-nocheck"],
    ["eslintDisable", "eslint-disable"],
    ["nosonar", "NOSONAR"],
  ];

  const tierBFields: [keyof GuardCounts, string][] = [
    ["doubleCast", "double cast (as unknown as)"],
    ["nonNull", "non-null assertion (!)"],
    ["definiteAssignment", "definite assignment (!:) without a decorator"],
  ];

  for (const [field, label] of blockingFields) {
    if (head[field] > base[field]) {
      blocking.push(`new ${label}: ${base[field]} -> ${head[field]}`);
    }
  }

  for (const [field, label] of tierBFields) {
    if (head[field] > base[field]) {
      tierB.push(`new ${label}: ${base[field]} -> ${head[field]}`);
    }
  }

  const newCasts = head.plainCast - base.plainCast;
  if (newCasts > maxPlainCastsForTierA) {
    tierB.push(`${newCasts} new plain casts (more than ${maxPlainCastsForTierA})`);
  }

  reasons.push(...blocking, ...tierB);

  let verdict: "clean" | "B" | "BLOCKED" = "clean";
  if (blocking.length > 0) {
    verdict = "BLOCKED";
  } else if (tierB.length > 0) {
    verdict = "B";
  }

  return { verdict, reasons, base, head };
}
