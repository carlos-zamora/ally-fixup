/** Derives the single final status of each fix group (and so of each finding). Goal 3: nothing is silently dropped. */
import type { FixGroup, Status } from "../model.js";
import type { RunState } from "../runStore.js";
import { CONTENT_RULES, VISUAL_RULES } from "../rules.js";

export interface GroupStatus {
  status: Status;
  reason: string;
  verifiedIn?: "isolated" | "integration";
  review: ("content" | "visual")[];
}

export function computeStatus(run: RunState, g: FixGroup): GroupStatus {
  const st = run.groupState[g.id] ?? { notes: [] };
  const commit = run.commits.find((c) => c.groupId === g.id);
  const review = commit?.review ?? [
    ...(g.ruleIds.some((r) => CONTENT_RULES.has(r)) ? (["content"] as const) : []),
    ...(g.ruleIds.some((r) => VISUAL_RULES.has(r)) ? (["visual"] as const) : []),
  ];

  if (st.status) return { status: st.status, reason: st.statusReason ?? "", review: [...review] };

  if (commit) {
    const v = st.verification;
    const failedChecks = (st.checks ?? []).filter((c) => !c.passed && !c.preExisting);
    const finalRemaining = run.final ? g.findingIds.filter((id) => run.final!.remaining.includes(id)) : [];
    if (!v) return { status: "fixed-unverified", reason: "Committed but not re-scanned.", review: [...review] };
    if (!v.clean) {
      const parts = [];
      if (v.remaining.length) parts.push(`re-scan still reports ${v.remaining.length} of ${g.findingIds.length} findings`);
      if (v.introduced.length) parts.push(`${v.introduced.length} new violation(s) of the same rule`);
      return { status: "fixed-unverified", reason: v.note ?? (parts.join("; ") || "re-scan did not confirm the fix"), verifiedIn: undefined, review: [...review] };
    }
    if (failedChecks.length) {
      return { status: "fixed-unverified", reason: `Re-scan clean but project checks failed: ${failedChecks.map((c) => c.name).join(", ")}.`, review: [...review] };
    }
    if (finalRemaining.length) {
      return { status: "fixed-unverified", reason: `The final full scan of the combined branch still reports ${finalRemaining.length} finding(s).`, review: [...review] };
    }
    return {
      status: "fixed-verified",
      reason: v.scope === "isolated" ? "Verified on its own (base + this commit)." : "Verified on the combined branch only.",
      verifiedIn: v.scope,
      review: [...review],
    };
  }

  if (g.class === "manual") return { status: "needs-manual", reason: g.classReason ?? "Outside safe automation.", review: [...review] };
  if (st.worktree && review.includes("visual") && !st.previewApproved) {
    return { status: "needs-review", reason: "Visual change prepared; waiting for the user to approve the preview.", review: [...review] };
  }
  if (g.mappingConfidence < run.config.locate.minConfidence && !st.worktree) {
    return { status: "needs-manual", reason: "Source mapping below the confidence threshold and not confirmed.", review: [...review] };
  }
  return { status: "deferred", reason: "Not fixed in this run.", review: [...review] };
}
