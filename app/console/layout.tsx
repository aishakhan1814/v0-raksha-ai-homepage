import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifyAuth } from "@/lib/auth";

export default async function ConsoleLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const token = cookieStore.get("raksha_token")?.value;

  if (!token) {
    redirect("/signin?redirect=/console");
  }

  const auth = await verifyAuth(new Request("http://localhost/console", { headers: { cookie: `raksha_token=${token}` } }));
  if (!auth.authenticated || !auth.user) {
    redirect("/signin?redirect=/console");
    return null;
  }
  if (auth.user.role !== "coordinator") redirect("/signin?error=forbidden");

  return <>{children}</>;
}
