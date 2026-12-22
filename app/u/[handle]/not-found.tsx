import Link from "next/link";
import { UserRound } from "lucide-react";

/**
 * One message for every "no": a profile that is turned off, a handle that was changed or released, a
 * deleted account, and a handle that never existed. Telling them apart would tell a stranger who has an
 * account.
 */
export default function ProfileNotFound() {
  return (
    <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
      <UserRound className="h-12 w-12 text-violet-300 mb-4" aria-hidden />
      <h1 className="text-2xl font-bold text-violet-950 mb-2">This profile isn&apos;t available</h1>
      <p className="text-violet-600 mb-6 max-w-md">
        Its owner may have turned it off or changed its address, or the link may be incomplete.
      </p>
      <Link href="/" className="btn-primary rounded-full px-6 py-3">
        Make your own list
      </Link>
    </main>
  );
}
