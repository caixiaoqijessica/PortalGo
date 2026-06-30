"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Hero } from "@/components/Hero";
import { HowItWorks } from "@/components/HowItWorks";
import { LoadingPortal } from "@/components/LoadingPortal";
import { DemoDestinationCard } from "@/components/DemoDestinationCard";
import { DEMO_DESTINATIONS, DEMO_VIDEO_URLS } from "@/lib/mock-data";
import { saveItinerary } from "@/lib/itinerary-store";
import { streamGenerate } from "@/lib/generate-stream-client";
import { isValidVideoUrl, normalizeVideoUrl } from "@/lib/url-utils";
import type { GenerationProgressEvent } from "@/lib/generation-progress";
import type { CityKey, GenerationGoal } from "@/lib/types";

const DEMO_URL = DEMO_VIDEO_URLS.tokyo;

const INVALID_URL_MESSAGE =
  "That doesn't look like a video link — try a TikTok, Instagram Reel, or YouTube Shorts URL.";

export default function HomePage() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [goal, setGoal] = useState<GenerationGoal>("itinerary");
  const [loading, setLoading] = useState(false);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<GenerationProgressEvent | null>(
    null
  );

  const startGeneration = useCallback(async (videoUrl: string) => {
    setPendingUrl(videoUrl);
    setProgress({
      step: "caption",
      message: "Starting…",
      progress: 0,
    });
    setLoading(true);
  }, []);

  useEffect(() => {
    if (!loading || !pendingUrl) return;

    let cancelled = false;

    async function run() {
      const result = await streamGenerate(pendingUrl!, goal, (event) => {
        if (!cancelled) setProgress(event);
      });

      if (cancelled) return;

      if (!result.ok) {
        setLoading(false);
        setPendingUrl(null);
        setProgress(null);
        setUrlError(result.message);
        return;
      }

      await saveItinerary(result.itinerary);
      setLoading(false);
      setPendingUrl(null);
      setProgress(null);
      const path =
        result.itinerary.goal === "places"
          ? `/places/${result.itinerary.id}`
          : `/itinerary/${result.itinerary.id}`;
      router.push(path);
    }

    run();

    return () => {
      cancelled = true;
    };
  }, [loading, pendingUrl, goal, router]);

  const handleGenerate = () => {
    setUrlError(null);
    const normalized = normalizeVideoUrl(url);

    if (!isValidVideoUrl(normalized)) {
      setUrlError(INVALID_URL_MESSAGE);
      return;
    }

    startGeneration(normalized);
  };

  const handleTryDemo = () => {
    setUrl(DEMO_URL);
    setUrlError(null);
    startGeneration(DEMO_URL);
  };

  const handleDemoCard = (city: CityKey) => {
    const demoUrl = DEMO_VIDEO_URLS[city];
    setUrl(demoUrl);
    setUrlError(null);
    startGeneration(demoUrl);
  };

  return (
    <main className="flex-1">
      <Hero
        url={url}
        onUrlChange={(v) => {
          setUrl(v);
          if (urlError) setUrlError(null);
        }}
        urlError={urlError}
        goal={goal}
        onGoalChange={setGoal}
        onGenerate={handleGenerate}
        onTryDemo={handleTryDemo}
        isGenerating={loading}
      />

      <HowItWorks />

      <section className="px-4 pb-20 max-w-5xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-2xl md:text-3xl font-bold text-violet-950">
            Explore demo destinations
          </h2>
          <p className="mt-2 text-violet-600/80">
            Jump into a sample — no link needed
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {DEMO_DESTINATIONS.map((dest, i) => (
            <DemoDestinationCard
              key={dest.city}
              {...dest}
              index={i}
              onSelect={handleDemoCard}
            />
          ))}
        </div>
      </section>

      <footer className="text-center pb-8 text-sm text-violet-500/70">
        PortalGo — open a portal into your next adventure ✨
      </footer>

      <LoadingPortal
        open={loading}
        sessionKey={`${pendingUrl ?? "demo"}-${goal}`}
        goal={goal}
        progress={progress}
      />
    </main>
  );
}
