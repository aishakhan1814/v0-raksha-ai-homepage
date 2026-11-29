const { MongoClient } = require("mongodb");

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("MONGODB_URI must be configured.");

async function main() {
  const client = new MongoClient(MONGODB_URI);
  try {
    await client.connect();
    const adminDb = client.db().admin();
    const dbs = await adminDb.listDatabases();
    console.log("Databases:", dbs.databases.map(d => d.name));
  } catch (e) {
    console.error(e);
  } finally {
    await client.close();
  }
}

main();

