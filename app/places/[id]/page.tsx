"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ExternalLink, MapPin, RotateCcw } from "lucide-react";
import { ExtractedPlaceRow } from "@/components/ExtractedPlaceRow";
import { GoogleMapsExportModal } from "@/components/GoogleMapsExportModal";
import { MapPreview } from "@/components/MapPreview";
import { Toast, useToast } from "@/components/ui/Toast";
import { getItineraryWithSource } from "@/lib/itinerary-store";
import { ProductSurvey } from "@/components/ProductSurvey";
import {
  fetchSurveyConfig,
  markSurveyShown,
  surveyOnCooldown,
} from "@/lib/survey/client";
import { trackEvent } from "@/lib/analytics";
import { EmailCaptureModal } from "@/components/EmailCaptureModal";
import { EMAIL_STORAGE_KEY } from "@/components/EmailGateInput";
import { SaveListButton } from "@/components/auth/SaveListButton";
import { FeedbackBar } from "@/components/FeedbackBar";
import { ReportPlaceModal } from "@/components/ReportPlaceModal";
import { useDemoMode } from "@/hooks/useDemoMode";
import { useEmailGateVariant } from "@/hooks/useEmailGateVariant";
import { isVerifiedAccount, useSession } from "@/hooks/useSession";
import { isValidEmail } from "@/lib/email-utils";
import { sendFeedback } from "@/lib/feedback/client";
import {
  isUnknownLocation,
  resolvePlacesPageTitle,
} from "@/lib/places-list-title";
import type { Itinerary, Place } from "@/lib/types";

function attractionPlaces(places: Place[]): Place[] {
  return places.filter((p) => !p.isHotel && !p.isActivity);
}

export default function PlacesPage() {
  const params = useParams();
  const id = params.id as string;
  const toast = useToast();

  const [loaded, setLoaded] = useState<Itinerary | null>(null);
  const demoMode = useDemoMode();
  // Sample data normally collects no feedback; in demo mode it does, so the loop can be shown live.
  const sampleOnly = Boolean(loaded?.isDemo) && !demoMode;
  const [loading, setLoading] = useState(true);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [highlightedPlaceId, setHighlightedPlaceId] = useState<string | null>(
    null
  );
  // Email-gate experiment: in the "treatment" arm the email is asked for here, at export.
  const { variant: gateVariant } = useEmailGateVariant();
  // A signed-in person is already identified by their account, so the gate never applies to them.
  const signedIn = isVerifiedAccount(useSession());
  const [emailGateOpen, setEmailGateOpen] = useState(false);
  const [reportName, setReportName] = useState<string | null>(null);
  // Research survey: offered once, right after a successful export (see ProductSurvey).
  const exportedRef = useRef(false);
  const [survey, setSurvey] = useState<{
    open: boolean;
    pricePointUsd: number | null;
  }>({ open: false, pricePointUsd: null });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const found = await getItineraryWithSource(id);
      const data = found?.itinerary ?? null;
      if (cancelled) return;

      if (!data || data.goal !== "places") {
        setLoaded(null);
      } else {
        setLoaded(data);
        const attractions = attractionPlaces(data.places);
        setCheckedIds(new Set(attractions.map((p) => p.id)));
        trackEvent("places_viewed", {
          is_demo: Boolean(data.isDemo),
          places_count: attractions.length,
          geocoded_count: attractions.filter((p) => p.lat != null).length,
        });
        // `server` / `supabase` = the list was not in this browser: opened on another device,
        // from a shared link, or after clearing storage. Evidence for needing saved lists.
        trackEvent("list_opened", {
          source: found?.source ?? "unknown",
          is_demo: Boolean(data.isDemo),
        });
      }
      setLoading(false);
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const places = useMemo(
    () => (loaded ? attractionPlaces(loaded.places) : []),
    [loaded]
  );

  const selectedPlaces = useMemo(
    () => places.filter((p) => checkedIds.has(p.id)),
    [places, checkedIds]
  );

  const allSelected =
    places.length > 0 && places.every((p) => checkedIds.has(p.id));

  const toggleAll = () => {
    trackEvent("place_selection_changed", {
      action: "toggle_all",
      selected_count: allSelected ? 0 : places.length,
      total_count: places.length,
    });
    if (allSelected) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(places.map((p) => p.id)));
    }
  };

  const togglePlace = (placeId: string, checked: boolean) => {
    trackEvent("place_selection_changed", {
      action: "toggle_one",
      selected_count: checkedIds.size + (checked ? 1 : -1),
      total_count: places.length,
    });
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(placeId);
      else next.delete(placeId);
      return next;
    });
  };

  const pageTitle = useMemo(
    () => (loaded ? resolvePlacesPageTitle(loaded) : ""),
    [loaded]
  );

  /** Offer the survey after an export, if it is running, not on cooldown, and not sample data. */
  const maybeStartSurvey = async () => {
    if (loaded?.isDemo || surveyOnCooldown()) return;
    const config = await fetchSurveyConfig();
    if (!config.enabled) return;
    markSurveyShown();
    trackEvent("survey_shown");
    setSurvey({ open: true, pricePointUsd: config.pricePointUsd });
  };

  const handleExportClose = () => {
    setExportOpen(false);
    if (exportedRef.current) {
      exportedRef.current = false;
      // Let the export dialog finish closing before the next one opens.
      setTimeout(() => void maybeStartSurvey(), 500);
    }
  };

  const openExport = () => {
    trackEvent("export_opened", { selected_count: selectedPlaces.length });
    setExportOpen(true);
  };

  const handleExportClick = () => {
    let storedEmail = "";
    try {
      storedEmail = localStorage.getItem(EMAIL_STORAGE_KEY) ?? "";
    } catch {
      // Storage blocked: treat as "no email yet".
    }
    if (gateVariant === "treatment" && !signedIn && !isValidEmail(storedEmail)) {
      trackEvent("email_gate_shown", { position: "at_export" });
      setEmailGateOpen(true);
      return;
    }
    openExport();
  };

  if (loading) {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[50vh]">
        <p className="text-violet-600 animate-pulse font-medium">
          Loading places…
        </p>
      </main>
    );
  }

  if (!loaded) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
        <MapPin className="h-12 w-12 text-violet-300 mb-4" />
        <h1 className="text-2xl font-bold text-violet-950 mb-2">
          Places not found
        </h1>
        <p className="text-violet-600 mb-6 max-w-md">
          This link may have expired or was created as an itinerary instead.
        </p>
        <Link href="/" className="btn-primary rounded-full px-6 py-3">
          Back to home
        </Link>
      </main>
    );
  }

  return (
    <main className="flex-1 pb-28">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-8 space-y-6">
        <div className="glass-card-strong rounded-2xl p-5 md:p-6 space-y-3">
          <div className="flex items-center gap-2 text-violet-500 text-sm font-semibold">
            <MapPin className="h-4 w-4" />
            Extracted places
          </div>
          <h1 className="text-2xl md:text-3xl font-bold text-violet-950">
            {pageTitle}
          </h1>
          {!isUnknownLocation(loaded.destination) && (
            <p className="text-violet-600">{loaded.destination}</p>
          )}
          {loaded.isDemo && (
            <p
              role="status"
              className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900"
            >
              Demo data — this is a sample list, not places extracted from a real link.
            </p>
          )}
          <a
            href={loaded.videoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-violet-600 hover:text-violet-800 transition-colors truncate max-w-full"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{loaded.videoUrl}</span>
          </a>
        </div>

        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-violet-700">
            {places.length} place{places.length !== 1 ? "s" : ""} found
          </p>
          <button
            type="button"
            onClick={toggleAll}
            className="text-sm font-semibold text-violet-600 hover:text-violet-800 transition-colors"
          >
            {allSelected ? "Deselect all" : "Select all"}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_0.85fr] gap-6 lg:gap-8">
            <div className="space-y-3 min-w-0">
              {places.map((place, index) => (
                <ExtractedPlaceRow
                  key={place.id}
                  place={place}
                  index={index}
                  destination={loaded.destination}
                  checked={checkedIds.has(place.id)}
                  onCheckedChange={(checked) => togglePlace(place.id, checked)}
                  onSelect={() => setHighlightedPlaceId(place.id)}
                  onReport={
                    sampleOnly ? undefined : () => setReportName(place.name)
                  }
                />
              ))}
              {/* No feedback on sample data: it would pollute the quality signals. Demo mode is the
                  exception: its data is throwaway, and the feedback loop is worth showing. */}
              {!sampleOnly && <FeedbackBar itineraryId={loaded.id} />}
            </div>

            <div className="lg:sticky lg:top-8 h-fit space-y-4 min-w-0">
            <MapPreview
              places={places}
              destination={loaded.destination}
              highlightedPlaceId={highlightedPlaceId}
              onPinClick={setHighlightedPlaceId}
            />
              <SaveListButton itineraryId={loaded.id} isDemo={Boolean(loaded.isDemo)} />
              <Link
                href="/"
                onClick={() => trackEvent("start_over_clicked")}
                className="flex items-center justify-center gap-2 w-full rounded-xl px-4 py-3 text-sm font-semibold text-violet-600 hover:text-violet-800 hover:bg-white/50 transition-colors"
              >
                <RotateCcw className="h-4 w-4" />
                Start Over
              </Link>
            </div>
        </div>
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 border-t border-violet-200/60 bg-white/90 backdrop-blur-md py-4">
        <div className="max-w-6xl mx-auto px-4 md:px-6 flex flex-col sm:flex-row items-center justify-between gap-3">
          <p className="text-sm font-semibold text-violet-800">
            {selectedPlaces.length} selected
          </p>
          <button
            type="button"
            onClick={handleExportClick}
            disabled={selectedPlaces.length === 0}
            className="btn-primary rounded-full px-8 py-3 w-full sm:w-auto disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Save to Google Maps
          </button>
        </div>
      </div>

      <GoogleMapsExportModal
        open={exportOpen}
        onClose={handleExportClose}
        places={selectedPlaces}
        destination={loaded.destination}
        listName={pageTitle}
        onSuccess={(msg) => toast.show(msg)}
        onExported={(method) => {
          // How many of the extracted places the user kept: our extraction-quality proxy.
          if (sampleOnly) return;
          exportedRef.current = true;
          void sendFeedback({
            type: "export_outcome",
            itineraryId: loaded.id,
            keptCount: selectedPlaces.length,
            totalCount: places.length,
            method,
          });
        }}
      />

      <EmailCaptureModal
        open={emailGateOpen}
        onClose={() => {
          trackEvent("email_gate_dismissed", { position: "at_export" });
          setEmailGateOpen(false);
        }}
        onSubmitted={() => {
          trackEvent("email_submitted", { position: "at_export" });
          setEmailGateOpen(false);
          openExport();
        }}
      />

      <ProductSurvey
        open={survey.open}
        itineraryId={loaded.id}
        pricePointUsd={survey.pricePointUsd}
        onClose={() => setSurvey((s) => ({ ...s, open: false }))}
      />

      <ReportPlaceModal
        placeName={reportName}
        itineraryId={loaded.id}
        onClose={() => setReportName(null)}
        onSent={() => {
          setReportName(null);
          toast.show("Thanks — we'll use this to improve extraction.");
        }}
      />

      <Toast
        message={toast.message}
        visible={toast.visible}
        onHide={toast.hide}
      />
    </main>
  );
}
