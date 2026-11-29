const { MongoClient } = require("mongodb");

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("MONGODB_URI must be configured.");

async function main() {
  const client = new MongoClient(MONGODB_URI);
  try {
    await client.connect();
    const db = client.db("raksha");
    
    console.log("--- DONORS COLLECTION ---");
    const donors = await db.collection("donors").find({}).limit(5).toArray();
    console.log("Donors count:", await db.collection("donors").countDocuments());
    console.log("Donors samples:", JSON.stringify(donors, null, 2));

    console.log("--- PATIENTS COLLECTION ---");
    const patients = await db.collection("patients").find({}).limit(5).toArray();
    console.log("Patients count:", await db.collection("patients").countDocuments());
    console.log("Patients samples:", JSON.stringify(patients, null, 2));
  } catch (e) {
    console.error(e);
  } finally {
    await client.close();
  }
}

main();

