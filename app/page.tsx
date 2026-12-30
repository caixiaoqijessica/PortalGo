"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Hero } from "@/components/Hero";
import { HowItWorks } from "@/components/HowItWorks";
import { LoadingPortal } from "@/components/LoadingPortal";
import { DemoDestinationCard } from "@/components/DemoDestinationCard";
import { EMAIL_STORAGE_KEY } from "@/components/EmailGateInput";
import { DEMO_DESTINATIONS, DEMO_VIDEO_URLS } from "@/lib/mock-data";
import { saveItinerary } from "@/lib/itinerary-store";
import { streamGenerate } from "@/lib/generate-stream-client";
import { withReference } from "@/lib/observability/run-ref";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import {
  detectVideoPlatform,
  isValidVideoUrl,
  normalizeVideoUrl,
} from "@/lib/url-utils";
import { trackEvent } from "@/lib/analytics";
import { submitLead } from "@/lib/leads-client";
import { getVisitorId } from "@/lib/visitor";
import { recordListCompleted } from "@/lib/survey/client";
import { useEmailGateVariant } from "@/hooks/useEmailGateVariant";
import { isVerifiedAccount, useSession } from "@/hooks/useSession";
import type { GenerationProgressEvent } from "@/lib/generation-progress";
import type { CityKey } from "@/lib/types";

const DEMO_URL = DEMO_VIDEO_URLS.tokyo;
/**
 * A real public video, filled in so a first visitor can press the button straight away: five
 * restaurants in Paris, so hours, price and visit length all have something to show.
 */
const EXAMPLE_VIDEO_URL = "https://www.tiktok.com/@limitlesssecrets/video/7563340150651047190";

const INVALID_URL_MESSAGE =
  "That doesn't look like a video link — try a TikTok, Instagram Reel, or YouTube Shorts URL.";

const INVALID_EMAIL_MESSAGE = "Please enter a valid email address.";

export default function HomePage() {
  const router = useRouter();
  // Email-gate experiment: control asks for the email first; treatment asks at export.
  const { variant: gateVariant, ready: gateReady } = useEmailGateVariant();
  const gateAfter = gateVariant === "treatment";
  // A signed-in person with a verified email is identified by their account: no email field, no lead
  // to submit, and the server takes the address from their session rather than from this page.
  const session = useSession();
  const signedIn = isVerifiedAccount(session);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [url, setUrl] = useState(EXAMPLE_VIDEO_URL);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<GenerationProgressEvent | null>(
    null
  );

  useEffect(() => {
    const stored = localStorage.getItem(EMAIL_STORAGE_KEY);
    // Read after mount on purpose: localStorage doesn't exist while rendering on the server, so
    // reading it during render would make the first client render differ from the server's.
    // eslint-disable-next-line react-hooks/set-state-in-effect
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
        // Visitors in the email-after-result arm may not have given one yet; signed-in people don't send one.
        !signedIn && isValidEmail(normalizedEmail) ? normalizedEmail : null,
        (event) => {
          if (!cancelled) setProgress(event);
        },
        getVisitorId()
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
        setUrlError(withReference(result.message, result.ref));
        return;
      }

      trackEvent("generation_succeeded", {
        platform,
        places_count: result.itinerary.places.length,
        geocoded_count: result.itinerary.places.filter((p) => p.lat != null)
          .length,
        duration_ms: durationMs,
      });
      recordListCompleted();
      if (result.savedToAccount) trackEvent("list_saved", { source: "auto" });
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
  }, [loading, pendingUrl, email, signedIn, router]);

  const validateAndPrepare = async (videoUrl: string): Promise<boolean> => {
    setUrlError(null);
    setEmailError(null);

    const normalizedEmail = normalizeEmail(email);
    const haveEmail = isValidEmail(normalizedEmail);
    // In the email-after-result arm nobody is asked for an email here; it is asked at export.
    if (!signedIn && !haveEmail && !gateAfter) {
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

    if (haveEmail && !signedIn) {
      const leadResult = await submitLead(
        normalizedEmail,
        gateAfter ? "gate_after" : "gate_before"
      );
      if (!leadResult.ok) {
        setEmailError(leadResult.message);
        return false;
      }

      trackEvent("email_submitted", { position: "before_result" });
      localStorage.setItem(EMAIL_STORAGE_KEY, normalizedEmail);
    }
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
        isExampleUrl={url === EXAMPLE_VIDEO_URL}
        onUrlChange={(v) => {
          setUrl(v);
          if (urlError) setUrlError(null);
        }}
        urlError={urlError}
        onGenerate={handleGenerate}
        onTryDemo={handleTryDemo}
        isGenerating={loading}
        showEmail={!gateAfter && !signedIn}
        emailPending={!gateReady || session.status === "loading"}
        signedInAs={signedIn ? session.user.email : undefined}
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
        <br />
        <Link href="/privacy" className="inline-block py-2 text-violet-700 underline">Privacy</Link>
      </footer>

      <LoadingPortal
        open={loading}
        sessionKey={pendingUrl ?? "demo"}
        progress={progress}
      />
    </main>
  );
}
