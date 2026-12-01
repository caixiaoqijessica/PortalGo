/** Server-only guard for admin pages other than the sign-in page (/admin/runs hosts that). */
import { notFound, redirect } from "next/navigation";
import { hasAdminSession, isAdminConfigured } from "./admin-auth";

/**
 * Call at the top of every admin page, AFTER reading request data (e.g. `await searchParams`)
 * so the route is rendered per request rather than prerendered at build time.
 * Not configured -> 404 (the console doesn't exist). Not signed in -> back to the sign-in form.
 */
export async function requireAdminPage(): Promise<void> {
  if (!isAdminConfigured()) notFound();
  if (!(await hasAdminSession())) redirect("/admin/runs");
}
