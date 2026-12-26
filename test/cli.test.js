const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts/check.cjs");
const fixture = path.join(root, "examples/ci");
function cli(t, change) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "prism-cli-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.cpSync(fixture, directory, { recursive: true });
  if (change) change(directory);
  const summaryFile = path.join(directory, "summary.md");
  const result = spawnSync(process.execPath, [script, directory], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile },
  });
  return { result, summaryFile };
}

test("example CLI passes and writes the same summary as stdout", (t) => {
  const { result, summaryFile } = cli(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Passed/);
  assert.match(result.stdout, /Human approvals are separate/);
  assert.equal(fs.readFileSync(summaryFile, "utf8"), result.stdout);
});

test("overloaded revision produces an unsuccessful CLI and failed-check report", (t) => {
  const { result, summaryFile } = cli(t, (directory) => {
    const bom = path.join(directory, "bom.csv");
    fs.writeFileSync(bom, fs.readFileSync(bom, "utf8").replace(",1800,", ",100,"));
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /Needs attention/);
  assert.match(result.stdout, /fail/);
  assert.equal(fs.readFileSync(summaryFile, "utf8"), result.stdout);
});

test("malformed constraints never produce a successful CLI clearance", (t) => {
  const { result } = cli(t, (directory) => {
    fs.writeFileSync(path.join(directory, "constraints.json"), "{invalid");
  });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /electrical checks · Passed/);
});
