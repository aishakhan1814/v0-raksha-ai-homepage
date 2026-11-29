import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifyAuth } from "../../../lib/auth.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PatientDashboardLayout({ children }: { children: React.ReactNode }) {
  const token = (await cookies()).get("raksha_token")?.value;
  if (!token) redirect("/signin?redirect=/dashboard/patient");
  const auth = await verifyAuth(new Request("http://localhost/dashboard/patient", { headers: { cookie: `raksha_token=${token}` } }));
  if (!auth.authenticated || !auth.user) { redirect("/signin?redirect=/dashboard/patient"); return null; }
  if (auth.user.role !== "patient") redirect(auth.user.role === "donor" ? "/dashboard/donor" : "/console");
  return children;
}
