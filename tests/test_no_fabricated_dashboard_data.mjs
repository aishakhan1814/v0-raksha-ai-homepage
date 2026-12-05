import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getDb } from "../lib/mongodb.ts";
import { GET as consoleDataGet } from "../app/api/console/data/route.ts";
import { GET as patientHistoryGet } from "../app/api/patient/[patientId]/history/route.ts";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("console stats panel, admin page, and donor dashboard contain no fabricated clinical or operational data", () => {
  const statsPanel = fs.readFileSync(path.join(repoRoot, "components/raksha/console/stats-panel.tsx"), "utf8");
  for (const forbidden of ["Arjun Sharma", "Ananya R.", "Priya S.", "SF-9872", "+919999999999", "482", "92s", "warm-start complete in 42ms"]) {
    assert.equal(statsPanel.includes(forbidden), false, `stats-panel.tsx must not contain fabricated string: ${forbidden}`);
  }
  assert.match(statsPanel, /No workflow execution records available yet\./);
  assert.match(statsPanel, /No live system log stream connected\./);

  const adminPage = fs.readFileSync(path.join(repoRoot, "app/admin/page.tsx"), "utf8");
  for (const forbidden of ["Dr. Meera Iyer", "Rainbow Thalassemia Centre", "Flat 302, Green Meadows", "fallback memory cache", 'lastHb || "7.6"', 'lastHb: "7.6"']) {
    assert.equal(adminPage.includes(forbidden), false, `admin/page.tsx must not contain fabricated string: ${forbidden}`);
  }
  assert.match(adminPage, /useState\(false\)/);
  assert.match(adminPage, /No donor records available yet\./);
  assert.match(adminPage, /No patient records available yet\./);

  const donorPage = fs.readFileSync(path.join(repoRoot, "app/dashboard/donor/page.tsx"), "utf8");
  assert.equal(donorPage.includes("2026-06-15T10:30:00"), false);
  assert.equal(donorPage.includes("Raksha Donors — Mumbai"), false);
});

test("empty scoped console and patient history accounts return zero/empty honest states and render real records accurately", async () => {
  const suffix = Date.now();
  const db = await getDb();
  const emptyOrg = `ORG-EMPTY-${suffix}`;
  const coordId = `COORD-EMPTY-${suffix}`;
  const emptyPatientId = `PAT-EMPTY-${suffix}`;

  await db.collection("coordinators").insertOne({ coordinatorId: coordId, role: "coordinator", organizationId: emptyOrg, email: `${coordId}@example.test` });
  await db.collection("patients").insertOne({ patientId: emptyPatientId, organizationId: emptyOrg, hemoglobinHistory: [] });

  const coordToken = signJWT({ userId: coordId, role: "coordinator", orgId: emptyOrg, email: `${coordId}@example.test` }, JWT_SECRET);
  const consoleRes = await consoleDataGet(new Request("http://local/api/console/data", {
    headers: { Authorization: `Bearer ${coordToken}` },
  }));
  assert.equal(consoleRes.status, 200);
  const consoleBody = await consoleRes.json();
  assert.equal(consoleBody.success, true);
  assert.equal(consoleBody.stats.activeMatchEvents, "0");
  assert.equal(consoleBody.stats.criticalPatients, "0");
  assert.equal(consoleBody.stats.activeDonorBridgePool, "0");
  assert.equal(consoleBody.stats.avgBridgeResponse, "—");
  assert.deepEqual(consoleBody.donors, []);
  assert.deepEqual(consoleBody.bloodRequests, []);

  const patToken = signJWT({ userId: emptyPatientId, role: "patient", email: `${emptyPatientId}@example.test` }, JWT_SECRET);
  const histRes = await patientHistoryGet(
    new Request(`http://local/api/patient/${emptyPatientId}/history`, { headers: { Authorization: `Bearer ${patToken}` } }),
    { params: Promise.resolve({ patientId: emptyPatientId }) }
  );
  assert.equal(histRes.status, 200);
  const histBody = await histRes.json();
  assert.deepEqual(histBody.records, []);
  assert.deepEqual(histBody.hemoglobinHistory, []);

  // Now insert a real transfusion record and confirm it is returned accurately
  await db.collection("transfusions").insertOne({
    transfusionId: `TX-REAL-${suffix}`,
    patientId: emptyPatientId,
    date: "2026-04-10T00:00:00.000Z",
    units: 2,
    hemoglobinBefore: 6.9,
    hemoglobinAfter: 9.2,
    source: "coordinator_entered",
    verified: true,
  });

  const histWithRecord = await patientHistoryGet(
    new Request(`http://local/api/patient/${emptyPatientId}/history`, { headers: { Authorization: `Bearer ${patToken}` } }),
    { params: Promise.resolve({ patientId: emptyPatientId }) }
  );
  assert.equal(histWithRecord.status, 200);
  const withRecBody = await histWithRecord.json();
  assert.equal(withRecBody.records.length, 1);
  assert.equal(withRecBody.records[0].id, `TX-REAL-${suffix}`);
  assert.equal(withRecBody.records[0].hemoglobinBefore, 6.9);
  assert.equal(withRecBody.records[0].hemoglobinAfter, 9.2);
});
