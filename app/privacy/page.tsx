import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy — PortalGo",
  description: "What PortalGo keeps, who can see it, and how to delete it.",
};

const usesAnalytics = Boolean(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID);

const SECTIONS: Array<{ title: string; points: string[] }> = [
  {
    title: "What we keep",
    points: [
      "Your email address, if you give it, to apply the daily limit and count how many people use PortalGo.",
      "If you sign in: your verified email, how you signed in, the name and profile you choose, and a private copy of the lists and plans you save. We never see your Google password.",
      "The video links you submit and the places found in them, so we can fix problems and make the same video faster next time. Don't submit a link you'd want to keep private.",
      "A log of each request, to fix problems. Your email and IP address appear in it only as one-way codes.",
      "If you send feedback or answer a survey, what you wrote.",
    ],
  },
  {
    title: "Who can see it",
    points: [
      "Shared list: anyone with the link sees the list. Your name and day plan appear only if you turn them on.",
      "Public profile: off until you turn it on. It shows your name, handle, bio, the month you joined and the lists you pick.",
      "Trips: people on a trip see your name, your votes and its videos. Someone with the invite link sees the trip's name, destination and how many people are on it.",
      "Your email address is never shown to other people.",
    ],
  },
  {
    title: "Services that help us run it",
    points: [
      "Google Firebase handles sign-in and stores accounts and lists. Supabase stores trips and the request log. Vercel hosts the site.",
      "Google Maps looks up places and shows maps and photos.",
      "An AI service reads the video's caption, and sometimes pictures from it, to find the places. We don't send it your name or email.",
      usesAnalytics
        ? "Google Analytics counts visits and key steps, such as “list created”. We don't send it emails or video links."
        : "We don't use an advertising or visitor tracking service.",
    ],
  },
  {
    title: "Kept in your browser",
    points: [
      "Lists and plans you make, the email you typed, and a random visitor number are stored in this browser. Clearing the site's data removes them.",
      "If you sign in, a cookie keeps you signed in.",
    ],
  },
  {
    title: "Seeing and deleting your data",
    points: [
      "In My lists you can download everything in your account as one file.",
      "Deleting your account there removes your saved lists, profile, email, votes and the trips you started. Your share links stop working at once. Copies other people saved stay with them.",
      "The link to a list made without an account stops working after 30 days.",
    ],
  },
];

export default function PrivacyPage() {
  return (
    <main className="flex-1 px-4 py-10 md:py-16">
      <article className="glass-card-strong mx-auto max-w-3xl space-y-6 rounded-3xl p-6 md:p-10">
        <header className="space-y-2">
          <h1 className="text-3xl font-bold text-violet-950">Privacy</h1>
          <p className="text-violet-800">What PortalGo keeps, who can see it, and how to delete it.</p>
        </header>
        {SECTIONS.map(({ title, points }) => (
          <section key={title} className="space-y-2">
            <h2 className="text-lg font-bold text-violet-950">{title}</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-violet-800">
              {points.map((point) => <li key={point}>{point}</li>)}
            </ul>
          </section>
        ))}
        <p className="flex flex-wrap gap-x-5 font-semibold text-violet-700">
          <Link href="/account" className="py-1 underline">My lists</Link>
          <Link href="/" className="py-1 underline">Back to PortalGo</Link>
        </p>
      </article>
    </main>
  );
}
