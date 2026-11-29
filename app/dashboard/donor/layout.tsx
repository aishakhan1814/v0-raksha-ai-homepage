import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifyAuth } from "../../../lib/auth.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DonorDashboardLayout({ children }: { children: React.ReactNode }) {
  const token = (await cookies()).get("raksha_token")?.value;
  if (!token) redirect("/signin?redirect=/dashboard/donor");
  const auth = await verifyAuth(new Request("http://localhost/dashboard/donor", { headers: { cookie: `raksha_token=${token}` } }));
  if (!auth.authenticated || !auth.user) { redirect("/signin?redirect=/dashboard/donor"); return null; }
  if (auth.user.role !== "donor") redirect(auth.user.role === "patient" ? "/dashboard/patient" : "/console");
  return children;
}
