import Link from "next/link";
import { Link2Off } from "lucide-react";

/**
 * One message for every "no": a link whose owner stopped sharing, removed the list or deleted their
 * account, and a link that never existed. Telling them apart would tell a stranger which links were real.
 */
export default function SharedListNotFound() {
  return (
    <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
      <Link2Off className="h-12 w-12 text-violet-300 mb-4" aria-hidden />
      <h1 className="text-2xl font-bold text-violet-950 mb-2">This link isn&apos;t working</h1>
      <p className="text-violet-600 mb-6 max-w-md">
        The person who shared it may have stopped sharing it, or the link may be incomplete. Ask them
        to send it again.
      </p>
      <Link href="/" className="btn-primary rounded-full px-6 py-3">
        Make your own list
      </Link>
    </main>
  );
}
