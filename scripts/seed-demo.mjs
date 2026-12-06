import { MongoClient } from "mongodb";
import { selectMongoDatabase } from "../lib/mongodb.ts";
import { assertIsolatedDemoDatabaseTarget, seedDemoData } from "../lib/demo/seed.ts";

async function main() {
  const { databaseName } = assertIsolatedDemoDatabaseTarget();
  const uri = process.env.MONGODB_URI?.trim();
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  await client.connect();
  try {
    const db = selectMongoDatabase(client, { uri, databaseName });
    const result = await seedDemoData({ db, uri, databaseName });
    console.log(
      JSON.stringify({
        success: result.success,
        databaseName: result.databaseName,
        organizationId: result.organizationId,
        siteId: result.siteId,
        requestId: result.requestId,
        accounts: {
          coordinator: result.credentials.coordinator.email,
          bloodCentre: result.credentials.bloodCentre.email,
          lab: result.credentials.lab.email,
          patient: result.credentials.patient.email,
        },
      })
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Demo seed blocked or failed:", err?.message || err);
  process.exit(1);
});
