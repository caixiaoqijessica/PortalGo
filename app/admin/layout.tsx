import Link from "next/link";
import { getAdminSession, isAdminConfigured } from "@/lib/admin-auth";

const LINKS = [
  { href: "/admin/runs", label: "Runs & controls" },
  { href: "/admin/experiments", label: "Experiments" },
  { href: "/admin/feedback", label: "Feedback" },
  { href: "/admin/backlog", label: "Backlog" },
  { href: "/admin/decisions", label: "Decision gates" },
  { href: "/admin/economics", label: "Unit economics" },
];

/** Navigation across the admin pages; only shown once signed in. */
export default async function AdminLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = isAdminConfigured() ? await getAdminSession() : null;
  const signedIn = session !== null;

  return (
    <>
      {signedIn && (
        <nav
          aria-label="Admin"
          className="max-w-6xl w-full mx-auto px-4 md:px-6 pt-6 flex flex-wrap gap-2 text-sm"
        >
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="rounded-full border border-violet-200 bg-white/80 px-3 py-1.5 font-semibold text-violet-700 hover:bg-violet-50"
            >
              {l.label}
            </Link>
          ))}
          {session && (
            <span className="ml-auto self-center text-xs text-violet-700">
              Signed in as <strong>{session.name}</strong> ({session.role})
            </span>
          )}
        </nav>
      )}
      {children}
    </>
  );
}
