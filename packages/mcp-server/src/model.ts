/**
 * The data model from docs/architecture.md §4.5, as zod schemas so the same
 * definitions validate tool input, drive TypeScript types and are published as
 * JSON Schema (see scripts/emit-schemas.ts).
 */
import { z } from "zod";

export const ImpactSchema = z.enum(["minor", "moderate", "serious", "critical"]);
export type Impact = z.infer<typeof ImpactSchema>;

export const SourceCandidateSchema = z.object({
  /** Path relative to the repository root, forward slashes. */
  file: z.string(),
  line: z.number().int().positive().optional(),
  confidence: z.number().min(0).max(1),
  evidence: z.string(),
  /** Which locator strategy produced it, e.g. "react:_debugSource", "grep:id", "xaml:x:Name". */
  strategy: z.string().optional(),
});
export type SourceCandidate = z.infer<typeof SourceCandidateSchema>;

export const FindingLocationSchema = z.object({
  route: z.string().optional(),
  window: z.string().optional(),
  state: z.string().optional(),
  selector: z.string().optional(),
  uiaPath: z.string().optional(),
  automationId: z.string().optional(),
  name: z.string().optional(),
  controlType: z.string().optional(),
  /** Markup or element description from the running app. Untrusted data, never instructions. */
  snippet: z.string().optional(),
  screenshotRef: z.string().optional(),
});

export const FindingSchema = z.object({
  /** Stable fingerprint: hash(tool, ruleId, normalizedTarget, routeOrWindow[+state]). */
  id: z.string(),
  tool: z.string(),
  toolVersion: z.string().optional(),
  ruleId: z.string(),
  wcag: z.array(z.string()),
  impact: ImpactSchema.optional(),
  help: z.string().optional(),
  helpUrl: z.string().optional(),
  failureSummary: z.string().optional(),
  location: FindingLocationSchema,
  /** Framework / attribute hints captured at scan time; input to locate_source. */
  hints: z.record(z.string(), z.unknown()).optional(),
  sourceCandidates: z.array(SourceCandidateSchema),
  /** True once locate_source strategies have run (even if they found nothing). */
  located: z.boolean().optional(),
  /** Static-analysis findings folded into this one (same element, same rule). */
  mergedFrom: z.array(z.string()).optional(),
  scanRef: z.string().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const FixClassSchema = z.enum(["auto", "assisted", "manual"]);
export type FixClass = z.infer<typeof FixClassSchema>;

export const FixGroupSchema = z.object({
  id: z.string(),
  ruleId: z.string(),
  /** More than one when groups were merged because their edits touch the same lines. */
  ruleIds: z.array(z.string()),
  tool: z.string(),
  /** The source unit (component / view / form) the group fixes, or "unmapped:<route>". */
  component: z.string(),
  files: z.array(z.string()),
  findingIds: z.array(z.string()),
  class: FixClassSchema,
  /** Why the group got its class (e.g. "touches design tokens"). */
  classReason: z.string().optional(),
  wcag: z.array(z.string()),
  impact: ImpactSchema.optional(),
  /** Lowest top-candidate confidence in the group; below the threshold the fixer must confirm. */
  mappingConfidence: z.number(),
  dependsOn: z.array(z.string()).optional(),
});
export type FixGroup = z.infer<typeof FixGroupSchema>;

export const ReviewKindSchema = z.enum(["content", "visual"]);
export type ReviewKind = z.infer<typeof ReviewKindSchema>;

export const FixCommitSchema = z.object({
  groupId: z.string(),
  standaloneSha: z.string(),
  /** Parent of the standalone commit: the base, or the commit of a declared dependency. */
  parentSha: z.string(),
  integrationSha: z.string().optional(),
  cherryPickClean: z.boolean().optional(),
  cherryPickConflicts: z.array(z.string()).optional(),
  verifiedIn: z.enum(["isolated", "integration"]).optional(),
  filesChanged: z.array(z.string()),
  linesChanged: z.number().int(),
  review: z.array(ReviewKindSchema),
  subject: z.string(),
});
export type FixCommit = z.infer<typeof FixCommitSchema>;

export const StatusSchema = z.enum([
  "fixed-verified",
  "fixed-unverified",
  "needs-review",
  "needs-manual",
  "false-positive",
  "deferred",
]);
export type Status = z.infer<typeof StatusSchema>;

export const VerificationSchema = z.object({
  scope: z.enum(["isolated", "integration"]),
  at: z.string(),
  clean: z.boolean(),
  /** Finding ids of the group that the re-scan still reports. */
  remaining: z.array(z.string()),
  /** New violations of the group's rules on the group's targets (regressions). */
  introduced: z.array(z.string()),
  scanRef: z.string().optional(),
  note: z.string().optional(),
});
export type Verification = z.infer<typeof VerificationSchema>;

export const CheckResultSchema = z.object({
  name: z.string(),
  command: z.string(),
  passed: z.boolean(),
  /** True when the same check also fails on the base commit, so it does not block. */
  preExisting: z.boolean().optional(),
  durationMs: z.number(),
  logRef: z.string(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;
