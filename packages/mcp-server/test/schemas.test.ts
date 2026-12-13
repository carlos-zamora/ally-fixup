/**
 * The published JSON Schemas (packages/mcp-server/schemas) are generated from the
 * zod definitions by `npm run build`. These tests keep them honest.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.js";
import { FindingSchema, FixCommitSchema, FixGroupSchema, StatusSchema, VerificationSchema } from "../src/model.js";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas");
const PUBLISHED: Record<string, z.ZodType> = {
  "finding.schema.json": FindingSchema,
  "fix-group.schema.json": FixGroupSchema,
  "fix-commit.schema.json": FixCommitSchema,
  "status.schema.json": StatusSchema,
  "verification.schema.json": VerificationSchema,
  "config.schema.json": ConfigSchema,
};
const load = (file: string) => JSON.parse(readFileSync(path.join(DIR, file), "utf8"));

describe("JSON Schemas", () => {
  it("publishes exactly one schema per public type", () => {
    expect(readdirSync(DIR).sort()).toEqual(Object.keys(PUBLISHED).sort());
  });

  it.each(Object.keys(PUBLISHED))("%s matches the zod definition in src/", (file) => {
    const expected = z.toJSONSchema(PUBLISHED[file]!, { io: "input", target: "draft-2020-12" });
    expect(load(file)).toEqual(JSON.parse(JSON.stringify(expected)));
  });

  it("lists the six final statuses", () => {
    expect(load("status.schema.json").enum).toEqual(["fixed-verified", "fixed-unverified", "needs-review", "needs-manual", "false-positive", "deferred"]);
  });

  it("shows editors the same defaults the server uses", () => {
    const schema = load("config.schema.json");
    const defaults = ConfigSchema.parse({}) as Record<string, unknown>;
    let leaves = 0;
    for (const [section, value] of Object.entries(defaults)) {
      const prop = schema.properties[section];
      if (value !== null && typeof value === "object" && prop.properties) {
        for (const [key, v] of Object.entries(value)) {
          expect(prop.properties[key].default, `${section}.${key}`).toEqual(v);
          leaves++;
        }
      } else {
        expect(prop.default, section).toEqual(value);
        leaves++;
      }
    }
    expect(leaves).toBeGreaterThan(10);
  });
});
