#!/usr/bin/env node
/** Publishes the data model and config as JSON Schema (from the zod definitions in dist/). */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { FindingSchema, FixGroupSchema, FixCommitSchema, StatusSchema, VerificationSchema } from "../dist/model.js";
import { ConfigSchema } from "../dist/config.js";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas");
mkdirSync(out, { recursive: true });
const schemas = {
  "finding.schema.json": FindingSchema,
  "fix-group.schema.json": FixGroupSchema,
  "fix-commit.schema.json": FixCommitSchema,
  "status.schema.json": StatusSchema,
  "verification.schema.json": VerificationSchema,
  "config.schema.json": ConfigSchema,
};
for (const [file, schema] of Object.entries(schemas)) {
  const json = z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" });
  writeFileSync(path.join(out, file), JSON.stringify(json, null, 2) + "\n");
}
console.log(`wrote ${Object.keys(schemas).length} schemas to ${path.relative(process.cwd(), out)}`);
