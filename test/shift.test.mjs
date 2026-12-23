import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  chooseResumeStep,
  classify,
  parseSemver,
  renderReport,
  renderTirionTask,
  safeCandidates,
} from "../src/shift.mjs";

test("parseSemver strips range prefixes", () => {
  assert.deepEqual(parseSemver("^4.17.20"), [4, 17, 20]);
  assert.deepEqual(parseSemver("~1.2.3"), [1, 2, 3]);
  assert.equal(parseSemver("latest"), null);
});

test("classify separates patch, minor, major, current, unknown", () => {
  assert.equal(classify("4.17.20", "4.17.21"), "patch");
  assert.equal(classify("4.17.20", "4.18.0"), "minor");
  assert.equal(classify("4.17.20", "5.0.0"), "major");
  assert.equal(classify("^4.17.21", "4.17.21"), "current");
  assert.equal(classify("4.17.21", "4.17.20"), "current");
  assert.equal(classify("latest", "1.0.0"), "unknown");
});

test("chooseResumeStep resumes after inspector checkpoint", () => {
  assert.equal(chooseResumeStep(null), "collect");
  assert.equal(chooseResumeStep({}), "collect");
  assert.equal(chooseResumeStep({ evidence: [] }), "inspect");
  assert.equal(chooseResumeStep({ evidence: [], inspectorText: "ok" }), "review");
  assert.equal(
    chooseResumeStep({ evidence: [], inspectorText: null, reviewerText: "ok" }),
    "report",
  );
});

test("checkpoint round-trip preserves resume step", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "shift-test-"));
  const file = path.join(dir, "state.json");
  const state = {
    shiftId: "t",
    passCount: 2,
    currentPass: { n: 3, evidence: [], inspectorText: "done" },
  };
  await writeFile(file + ".tmp", JSON.stringify(state));
  const { rename } = await import("node:fs/promises");
  await rename(file + ".tmp", file);
  const loaded = JSON.parse(await readFile(file, "utf8"));
  assert.equal(chooseResumeStep(loaded.currentPass), "review");
});

const rows = [
  { name: "lodash", declared: "4.17.20", latest: "4.17.21", kind: "patch" },
  { name: "chalk", declared: "4.1.2", latest: "5.6.2", kind: "major" },
  { name: "commander", declared: "9.4.0", latest: "14.0.0", kind: "major" },
];
const state = {
  shiftId: "demo",
  startedAt: "2026-12-23T12:00:00.000Z",
  passCount: 1,
  targetDir: "sample-target",
  lastPassAt: "2026-12-23T12:15:00.000Z",
};

test("report contains candidates and agent sections", () => {
  const report = renderReport(state, rows, "inspector says hi", "reviewer ok");
  assert.match(report, /lodash 4\.17\.20 -> 4\.17\.21/);
  assert.match(report, /inspector says hi/);
  assert.match(report, /reviewer ok/);
  assert.match(report, /chalk/);
});

test("tirion task only lists safe candidates", () => {
  assert.deepEqual(safeCandidates(rows).map((r) => r.name), ["lodash"]);
  const task = renderTirionTask(state, rows);
  assert.match(task, /lodash/);
  assert.doesNotMatch(task, /chalk/);
  assert.match(task, /Do not merge/);
});
