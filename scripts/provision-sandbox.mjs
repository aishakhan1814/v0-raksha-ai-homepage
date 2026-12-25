import { getPersistentDb, closeDatabaseConnection } from "../lib/mongodb.ts";
import { provisionSyntheticSandbox } from "../lib/sandbox/provision.ts";

async function main() {
  if (process.env.ENABLE_SYNTHETIC_SANDBOX !== "true") {
    console.error("Refusing to provision sandbox: ENABLE_SYNTHETIC_SANDBOX=true is required.");
    process.exit(1);
  }

  const db = await getPersistentDb();
  const result = await provisionSyntheticSandbox(db);
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  })
  .finally(() => {
    return closeDatabaseConnection();
  });
