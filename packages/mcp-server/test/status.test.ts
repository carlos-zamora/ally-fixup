/**
 * Goal 3: every finding ends in exactly one status. computeStatus derives it per
 * fix group from what happened in the run; these tests walk every combination of
 * run facts and check the result is always one of the six statuses, with a reason.
 */
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.js";
import { StatusSchema, type CheckResult, type FixCommit, type FixGroup, type Verification } from "../src/model.js";
import { computeStatus } from "../src/report/status.js";
import { emptyRun, type GroupState, type RunState } from "../src/runStore.js";

function group(over: Partial<FixGroup> = {}): FixGroup {
  return {
    id: "FG-01", ruleId: "button-name", ruleIds: ["button-name"], tool: "axe-core", component: "src/IconButton.jsx",
    files: ["src/IconButton.jsx"], findingIds: ["f1", "f2"], class: "auto", wcag: ["4.1.2"], mappingConfidence: 0.9, ...over,
  };
}
function run(state: GroupState | undefined, commit?: Partial<FixCommit>, final?: string[]): RunState {
  const r = emptyRun({ id: "r", root: "/repo", appDir: "", baseSha: "base", baseBranch: "main", dirtyAtStart: false, config: ConfigSchema.parse({}), overrides: {} });
  if (state) r.groupState["FG-01"] = state;
  if (commit) {
    r.commits.push({ groupId: "FG-01", standaloneSha: "c1", parentSha: "base", filesChanged: ["src/IconButton.jsx"], linesChanged: 2, review: [], subject: "fix", ...commit });
  }
  if (final) r.final = { at: "", remaining: final, regressions: [] };
  return r;
}
const verified = (over: Partial<Verification> = {}): Verification => ({ scope: "isolated", at: "", clean: true, remaining: [], introduced: [], ...over });
const check = (passed: boolean, preExisting = false): CheckResult => ({ name: "lint", command: "npm run lint", passed, preExisting, durationMs: 1, logRef: "x" });

describe("computeStatus", () => {
  it.each([
    ["committed, re-scanned on its own, checks pass", run({ notes: [], verification: verified(), checks: [check(true)] }, {}), group(), "fixed-verified", "isolated"],
    ["committed, verified on the combined branch only", run({ notes: [], verification: verified({ scope: "integration" }) }, {}), group(), "fixed-verified", "integration"],
    ["a check fails that also fails on the base", run({ notes: [], verification: verified(), checks: [check(false, true)] }, {}), group(), "fixed-verified", "isolated"],
    ["committed, never re-scanned", run({ notes: [] }, {}), group(), "fixed-unverified", undefined],
    ["re-scan still reports findings", run({ notes: [], verification: verified({ clean: false, remaining: ["f1"] }) }, {}), group(), "fixed-unverified", undefined],
    ["a check fails that passes on the base", run({ notes: [], verification: verified(), checks: [check(false)] }, {}), group(), "fixed-unverified", undefined],
    ["the final full scan still reports one", run({ notes: [], verification: verified() }, {}, ["f2"]), group(), "fixed-unverified", undefined],
    ["manual class", run(undefined), group({ class: "manual", classReason: "touches design tokens" }), "needs-manual", undefined],
    ["low-confidence mapping never confirmed", run(undefined), group({ mappingConfidence: 0.3 }), "needs-manual", undefined],
    ["visual change waiting for preview approval", run({ notes: [], worktree: "/tmp/wt" }), group({ ruleIds: ["color-contrast"], ruleId: "color-contrast" }), "needs-review", undefined],
    ["not attempted", run(undefined), group(), "deferred", undefined],
    ["marked false positive by the model", run({ notes: [], status: "false-positive", statusReason: "hidden from everyone" }), group(), "false-positive", undefined],
  ] as const)("%s → %s", (_name, r, g, status, verifiedIn) => {
    const s = computeStatus(r, g);
    expect(s.status).toBe(status);
    expect(s.verifiedIn).toBe(verifiedIn);
    expect(s.reason.length).toBeGreaterThan(0);
  });

  it("flags content and visual rules for review", () => {
    expect(computeStatus(run(undefined), group({ ruleIds: ["image-alt", "color-contrast"] })).review).toEqual(["content", "visual"]);
    expect(computeStatus(run(undefined, { review: ["visual"] }), group({ ruleIds: ["image-alt"] })).review).toEqual(["visual"]);
  });

  it("gives every combination of run facts exactly one of the six statuses", () => {
    const statuses = new Set(StatusSchema.options);
    const seen = new Set<string>();
    let cases = 0;
    for (const explicit of [undefined, "false-positive", "deferred", "needs-review"] as const)
      for (const committed of [false, true])
        for (const v of [undefined, verified(), verified({ clean: false, remaining: ["f1"] }), verified({ clean: false, introduced: ["n1"] }), verified({ scope: "integration" })])
          for (const checks of [undefined, [check(true)], [check(false)], [check(false, true)]])
            for (const final of [undefined, [], ["f1"]])
              for (const cls of ["auto", "assisted", "manual"] as const)
                for (const worktree of [undefined, "/tmp/wt"])
                  for (const previewApproved of [undefined, true])
                    for (const ruleIds of [["button-name"], ["color-contrast"], ["image-alt"]])
                      for (const mappingConfidence of [0.2, 0.9]) {
                        const r = run({ notes: [], status: explicit, statusReason: explicit ? "model decision" : undefined, verification: v, checks, worktree, previewApproved }, committed ? {} : undefined, final);
                        const s = computeStatus(r, group({ class: cls, ruleIds, ruleId: ruleIds[0], mappingConfidence }));
                        expect(statuses.has(s.status)).toBe(true);
                        expect(s.reason.length).toBeGreaterThan(0);
                        if (s.status === "fixed-verified") expect(committed && v?.clean).toBe(true);
                        if (explicit) expect(s.status).toBe(explicit);
                        seen.add(s.status);
                        cases++;
                      }
    expect(cases).toBeGreaterThan(10_000);
    expect([...seen].sort()).toEqual([...statuses].sort());
  });
});
