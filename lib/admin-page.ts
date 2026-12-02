/** Server-only guard for admin pages other than the sign-in page (/admin/runs hosts that). */
import { notFound, redirect } from "next/navigation";
import { getAdminSession, isAdminConfigured } from "./admin-auth";
import type { AdminUser } from "./admin-users";

/**
 * Call at the top of every admin page, AFTER reading request data (e.g. `await searchParams`)
 * so the route is rendered per request rather than prerendered at build time.
 * Not configured -> 404 (the console doesn't exist). Not signed in -> back to the sign-in form.
 * Returns who is signed in, so the page can show only what their role may do.
 */
export async function requireAdminPage(): Promise<AdminUser> {
  if (!isAdminConfigured()) notFound();
  const session = await getAdminSession();
  if (!session) redirect("/admin/runs");
  return session;
}
