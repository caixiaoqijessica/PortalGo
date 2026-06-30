"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Sparkles } from "lucide-react";
import { ItineraryCard } from "@/components/ItineraryCard";
import { ItineraryBoard } from "@/components/ItineraryBoard";
import { MapPreview } from "@/components/MapPreview";
import { ExportButtons } from "@/components/ExportButtons";
import { TimeEstimatePanel } from "@/components/TimeEstimatePanel";
import { ExtractionDebugPanel } from "@/components/ExtractionDebugPanel";
import { Toast, useToast } from "@/components/ui/Toast";
import { useItineraryEditor } from "@/hooks/useItineraryEditor";
import { getItinerary } from "@/lib/itinerary-store";
import { estimateItineraryTime, getMapRoutePlaces } from "@/lib/time-estimate";
import type { Itinerary } from "@/lib/types";

type ItineraryEditorViewProps = {
  initial: Itinerary;
};

function ItineraryEditorView({ initial }: ItineraryEditorViewProps) {
  const toast = useToast();
  const [isFinalised, setIsFinalised] = useState(false);
  const [showEstimates, setShowEstimates] = useState(false);

  const {
    itinerary,
    highlightedPlaceId,
    setHighlightedPlaceId,
    getPlacesForDay,
    getHotelForDay,
    updatePlaceName,
    deletePlace,
    addPlace,
    addActivity,
    updateActivityDuration,
    movePlaceToDay,
    reorderWithinDay,
    addDay,
    setDayHotel,
  } = useItineraryEditor(initial);

  const timeEstimates = useMemo(
    () => estimateItineraryTime(itinerary),
    [itinerary]
  );

  const mapPlaces = useMemo(
    () => getMapRoutePlaces(itinerary),
    [itinerary]
  );

  const handleFinalise = () => {
    setIsFinalised(true);
    setShowEstimates(true);
  };

  const handleEditAgain = () => {
    setIsFinalised(false);
  };

  return (
    <>
      <main className="flex-1 px-4 py-8 md:py-12 max-w-6xl mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 lg:gap-8">
          <div className="lg:col-span-3 space-y-6">
            <ItineraryCard itinerary={itinerary} />

            {itinerary.extractionDebug && (
              <ExtractionDebugPanel debug={itinerary.extractionDebug} />
            )}

            <div className="glass-card-strong rounded-2xl p-5 md:p-6 space-y-4">
              <h2 className="font-bold text-lg text-violet-950">Your route</h2>
              <ItineraryBoard
                itinerary={itinerary}
                highlightedPlaceId={highlightedPlaceId}
                onHighlight={setHighlightedPlaceId}
                onNameChange={updatePlaceName}
                onDelete={deletePlace}
                onAdd={addPlace}
                onAddActivity={addActivity}
                onUpdateDuration={updateActivityDuration}
                onMovePlaceToDay={movePlaceToDay}
                onReorderWithinDay={reorderWithinDay}
                onAddDay={addDay}
                onSetHotel={setDayHotel}
                onClearHotel={(day) => setDayHotel(day, null)}
                getPlacesForDay={getPlacesForDay}
                getHotelForDay={getHotelForDay}
                dragDisabled={false}
              />
            </div>

            <TimeEstimatePanel
              estimates={timeEstimates}
              isOpen={showEstimates}
              isFinalised={isFinalised}
              onFinalise={handleFinalise}
              onEditAgain={handleEditAgain}
            />

            <ExportButtons
              itinerary={itinerary}
              onCopyLinks={() => toast.show("Google Maps links copied!")}
              onCopyShare={() =>
                toast.show("Share link saved — opens in this browser.")
              }
            />
          </div>

          <div className="lg:col-span-2">
            <div className="lg:sticky lg:top-8 space-y-4">
              <MapPreview
                places={mapPlaces}
                destination={itinerary.destination}
                highlightedPlaceId={highlightedPlaceId}
                onPinClick={setHighlightedPlaceId}
              />
            </div>
          </div>
        </div>
      </main>

      <Toast message={toast.message} visible={toast.visible} onHide={toast.hide} />
    </>
  );
}

export default function ItineraryPage() {
  const params = useParams();
  const id = params.id as string;
  const [loaded, setLoaded] = useState<Itinerary | null>(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    getItinerary(id).then((data) => {
      if (data) {
        setLoaded(data);
      } else {
        setNotFound(true);
      }
    });
  }, [id]);

  if (notFound) {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-20">
        <div className="glass-card-strong rounded-2xl p-8 max-w-md text-center">
          <Sparkles className="h-10 w-10 text-violet-400 mx-auto mb-4" />
          <h1 className="text-xl font-bold text-violet-950 mb-2">
            Itinerary not found
          </h1>
          <p className="text-violet-600/80 mb-6 text-sm">
            This link may have expired or was opened in a new browser. Generate a
            fresh itinerary to get started.
          </p>
          <Link
            href="/"
            className="btn-primary inline-block rounded-full px-6 py-3 text-sm"
          >
            Start Over
          </Link>
        </div>
      </main>
    );
  }

  if (!loaded) {
    return (
      <main className="flex-1 flex items-center justify-center py-20">
        <div className="animate-pulse text-violet-500 font-medium">
          Opening your portal…
        </div>
      </main>
    );
  }

  return <ItineraryEditorView initial={loaded} />;
}
