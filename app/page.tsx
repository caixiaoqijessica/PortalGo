"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Hero } from "@/components/Hero";
import { HowItWorks } from "@/components/HowItWorks";
import { LoadingPortal } from "@/components/LoadingPortal";
import { DemoDestinationCard } from "@/components/DemoDestinationCard";
import { EMAIL_STORAGE_KEY } from "@/components/EmailGateInput";
import { DEMO_DESTINATIONS, DEMO_VIDEO_URLS } from "@/lib/mock-data";
import { saveItinerary } from "@/lib/itinerary-store";
import { streamGenerate } from "@/lib/generate-stream-client";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import {
  detectVideoPlatform,
  isValidVideoUrl,
  normalizeVideoUrl,
} from "@/lib/url-utils";
import { trackEvent } from "@/lib/analytics";
import type { GenerationProgressEvent } from "@/lib/generation-progress";
import type { CityKey } from "@/lib/types";

const DEMO_URL = DEMO_VIDEO_URLS.tokyo;

const INVALID_URL_MESSAGE =
  "That doesn't look like a video link — try a TikTok, Instagram Reel, or YouTube Shorts URL.";

const INVALID_EMAIL_MESSAGE = "Please enter a valid email address.";

async function saveLead(email: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const response = await fetch("/api/leads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });

  if (response.ok) return { ok: true };

  try {
    const data = (await response.json()) as { error?: string };
    return { ok: false, message: data.error ?? "Could not save email" };
  } catch {
    return { ok: false, message: "Could not save email" };
  }
}

export default function HomePage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<GenerationProgressEvent | null>(
    null
  );

  useEffect(() => {
    const stored = localStorage.getItem(EMAIL_STORAGE_KEY);
    if (stored) setEmail(stored);
  }, []);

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
      const normalizedEmail = normalizeEmail(email);
      const platform = detectVideoPlatform(pendingUrl!);
      const startedAt = performance.now();
      trackEvent("generation_started", { platform });

      const result = await streamGenerate(
        pendingUrl!,
        normalizedEmail,
        (event) => {
          if (!cancelled) setProgress(event);
        }
      );

      if (cancelled) return;

      const durationMs = Math.round(performance.now() - startedAt);

      if (!result.ok) {
        trackEvent("generation_failed", {
          platform,
          error_code: result.code ?? "UNKNOWN",
          retryable: result.retryable,
          duration_ms: durationMs,
        });
        setLoading(false);
        setPendingUrl(null);
        setProgress(null);
        setUrlError(result.message);
        return;
      }

      trackEvent("generation_succeeded", {
        platform,
        places_count: result.itinerary.places.length,
        geocoded_count: result.itinerary.places.filter((p) => p.lat != null)
          .length,
        duration_ms: durationMs,
      });
      await saveItinerary(result.itinerary);
      setLoading(false);
      setPendingUrl(null);
      setProgress(null);
      router.push(`/places/${result.itinerary.id}`);
    }

    run();

    return () => {
      cancelled = true;
    };
  }, [loading, pendingUrl, email, router]);

  const validateAndPrepare = async (videoUrl: string): Promise<boolean> => {
    setUrlError(null);
    setEmailError(null);

    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      setEmailError(INVALID_EMAIL_MESSAGE);
      return false;
    }

    const normalizedUrl = normalizeVideoUrl(videoUrl);
    if (!isValidVideoUrl(normalizedUrl)) {
      setUrlError(INVALID_URL_MESSAGE);
      return false;
    }

    trackEvent("link_submitted", {
      platform: detectVideoPlatform(normalizedUrl),
      is_demo: Object.values(DEMO_VIDEO_URLS).includes(normalizedUrl),
    });

    const leadResult = await saveLead(normalizedEmail);
    if (!leadResult.ok) {
      setEmailError(leadResult.message);
      return false;
    }

    trackEvent("email_submitted");
    localStorage.setItem(EMAIL_STORAGE_KEY, normalizedEmail);
    await startGeneration(normalizedUrl);
    return true;
  };

  const handleGenerate = () => {
    void validateAndPrepare(url);
  };

  const handleTryDemo = () => {
    setUrl(DEMO_URL);
    setUrlError(null);
    void validateAndPrepare(DEMO_URL);
  };

  const handleDemoCard = (city: CityKey) => {
    const demoUrl = DEMO_VIDEO_URLS[city];
    setUrl(demoUrl);
    setUrlError(null);
    void validateAndPrepare(demoUrl);
  };

  return (
    <main className="flex-1">
      <Hero
        email={email}
        onEmailChange={(v) => {
          setEmail(v);
          if (emailError) setEmailError(null);
        }}
        emailError={emailError}
        url={url}
        onUrlChange={(v) => {
          setUrl(v);
          if (urlError) setUrlError(null);
        }}
        urlError={urlError}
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
        sessionKey={pendingUrl ?? "demo"}
        progress={progress}
      />
    </main>
  );
}
