const { plan } = require("./release");
async function locked(kvs, id, operation) {
  const key = "prism-mutex:" + id;
  try {
    await kvs.set(key, true, {
      keyPolicy: "FAIL_IF_EXISTS",
      ttl: { value: 2, unit: "MINUTES" },
    });
  } catch {
    throw Error("Prism cannot reserve this issue. Please reload and retry.");
  }
  try {
    return await operation();
  } finally {
    await kvs.delete(key);
  }
}
async function createReviews({ id, current, request, route, op, kvs }) {
  if (!current || !current.version || op.version !== current.version)
    throw Error("Save or refresh the current board first.");
  const pending = plan(current);
  const chosen = pending.filter(
    (t) => Array.isArray(op.domains) && op.domains.includes(t.domain),
  );
  if (!chosen.length || chosen.length !== op.domains.length)
    throw Error("Select current open reviews.");
  const parent = await request(
    route`/rest/api/3/issue/${id}?fields=project,subtasks,issuetype`,
  );
  if (!parent.ok) throw Error("Cannot read parent issue.");
  const { fields } = await parent.json();
  if (fields.issuetype.subtask) throw Error("Open Prism on a parent issue.");
  const project = fields.project.id;
  const metadata = await request(
    route`/rest/api/3/issue/createmeta/${project}/issuetypes?maxResults=100`,
  );
  if (!metadata.ok) throw Error("Cannot read available Jira issue types.");
  const available = await metadata.json();
  const types = (available.issueTypes || available.values || []).filter(
    (t) => t.subtask,
  );
  if (types.length !== 1)
    throw Error(
      "This project needs one available subtask type for automatic creation.",
    );
  const results = [];
  for (const task of chosen) {
    const receipt = "prism-eco:" + id + ":" + task.revision + ":" + task.domain;
    const existing = (fields.subtasks || []).find(
      (child) => child.fields?.summary === task.title,
    );
    const known = await kvs.get(receipt);
    const uncertain =
      "Creation uncertain · Check the parent issue in Jira; no automatic retry";
    const report = (status, key) =>
      results.push({ title: task.title, ...(key ? { key } : {}), status });
    if (existing?.key || typeof known === "string") {
      const key = existing?.key || known;
      if (existing?.key && known !== key) {
        try {
          // A visible child reconciles an incomplete receipt.
          await kvs.set(receipt, key);
        } catch {
          report("Already created · Receipt could not be saved", key);
          continue;
        }
      }
      report("Already created", key);
      continue;
    }
    if (known != null) {
      report(uncertain);
      continue;
    }
    try {
      // Reserve before the external POST, so a lost response cannot trigger
      // a second creation while Jira's child listing catches up.
      await kvs.set(
        receipt,
        { pending: true },
        { keyPolicy: "FAIL_IF_EXISTS" },
      );
    } catch {
      report("Not sent · Could not reserve creation; reload and retry");
      continue;
    }
    const body = {
      fields: {
        project: { id: project },
        parent: { id: String(id) },
        issuetype: { id: types[0].id },
        summary: task.title,
        description: {
          type: "doc",
          version: 1,
          content: task.description.split("\n").map((text) => ({
            type: "paragraph",
            content: [{ type: "text", text }],
          })),
        },
      },
    };
    let result;
    try {
      result = await request(route`/rest/api/3/issue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      report(uncertain);
      continue;
    }
    if (!result.ok) {
      // Only clear the reservation on a definite validation/authorization
      // rejection. Timeouts and server errors cannot prove nothing was made.
      if ([400, 401, 403, 404, 422].includes(result.status)) {
        try {
          await kvs.delete(receipt);
          report("Creation failed · HTTP " + result.status);
        } catch {
          report(uncertain);
        }
      } else report(uncertain);
      continue;
    }
    let key;
    try {
      ({ key } = await result.json());
    } catch {
      report(uncertain);
      continue;
    }
    if (typeof key !== "string" || !/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(key)) {
      report(uncertain);
      continue;
    }
    try {
      await kvs.set(receipt, key);
      report("Created", key);
    } catch {
      report("Created · Receipt could not be saved; check Jira", key);
    }
  }
  return { results };
}
module.exports = { locked, createReviews };
