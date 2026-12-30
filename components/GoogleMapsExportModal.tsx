"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Copy, Download, ExternalLink, X } from "lucide-react";
import { useDialog } from "@/hooks/useDialog";
import type { Place } from "@/lib/types";
import { trackEvent } from "@/lib/analytics";
import {
  exportCopyPlaceLinks,
  exportKmlAndMyMaps,
  exportOpenPlaceTabs,
  KML_IMPORT_INSTRUCTIONS,
} from "@/lib/google-maps-export";

export type ExportMethod = "kml" | "copy" | "tabs";

const EXPORT_OPTIONS: {
  id: ExportMethod;
  label: string;
  description: string;
  icon: typeof Download;
}[] = [
  {
    id: "kml",
    label: "Download KML + import to My Maps",
    description:
      "Creates a custom map that appears under Google Maps → Saved → Maps.",
    icon: Download,
  },
  {
    id: "copy",
    label: "Copy place links",
    description: "Place name + Google Maps URL for each selection.",
    icon: Copy,
  },
  {
    id: "tabs",
    label: "Open each place in Google Maps",
    description: "Opens a new tab for every selected place.",
    icon: ExternalLink,
  },
];

type GoogleMapsExportModalProps = {
  open: boolean;
  onClose: () => void;
  places: Place[];
  destination: string;
  listName: string;
  onSuccess?: (message: string) => void;
  /** Called once per successful export, so the page can record how many places were kept. */
  onExported?: (method: ExportMethod) => void;
};

export function GoogleMapsExportModal({
  open,
  onClose,
  places,
  destination,
  listName,
  onSuccess,
  onExported,
}: GoogleMapsExportModalProps) {
  const [method, setMethod] = useState<ExportMethod>("kml");
  const [kmlInstructions, setKmlInstructions] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog(open, onClose);

  const recordExport = () => {
    trackEvent("export_completed", { method, place_count: places.length });
    onExported?.(method);
  };

  const handleExport = async () => {
    if (places.length === 0) return;
    setRunning(true);
    setError(null);
    setKmlInstructions(null);

    try {
      switch (method) {
        case "kml": {
          const instructions = exportKmlAndMyMaps(
            places,
            listName,
            destination
          );
          setKmlInstructions(instructions);
          recordExport();
          onSuccess?.("KML downloaded — follow the steps below to import.");
          break;
        }
        case "copy":
          await exportCopyPlaceLinks(places, destination);
          recordExport();
          onSuccess?.("Place links copied to clipboard.");
          onClose();
          break;
        case "tabs": {
          const opened = exportOpenPlaceTabs(places, destination);
          if (opened) {
            recordExport();
            onSuccess?.(
              `Opening ${places.length} tab(s) — allow popups if some didn't open.`
            );
            onClose();
          }
          break;
        }
      }
    } catch {
      trackEvent("export_failed", { method });
      setError(
        method === "copy"
          ? "Your browser didn't let us copy. Allow clipboard access for this site, or choose another way."
          : "That didn't work. Try again, or choose another way."
      );
    } finally {
      setRunning(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-violet-950/40 backdrop-blur-sm px-4 pb-4 sm:pb-0"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="export-title"
            className="glass-card-strong rounded-2xl w-full max-w-lg p-6 space-y-5 outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="export-title" className="text-xl font-bold text-violet-950">
                  Save to Google Maps
                </h2>
                <p className="text-sm text-violet-600 mt-1">
                  {places.length} place{places.length !== 1 ? "s" : ""} selected
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-lg text-violet-500 hover:bg-violet-100 transition-colors"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2" role="radiogroup" aria-label="Export method">
              {EXPORT_OPTIONS.map((option) => {
                const Icon = option.icon;
                const selected = method === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setMethod(option.id);
                      setKmlInstructions(null);
                      setError(null);
                    }}
                    className={`w-full text-left flex gap-3 rounded-xl p-3 border-2 transition-all ${
                      selected
                        ? "border-violet-500 bg-violet-50/80"
                        : "border-transparent bg-white/50 hover:bg-white/80"
                    }`}
                  >
                    <Icon
                      className={`h-5 w-5 shrink-0 mt-0.5 ${
                        selected ? "text-violet-600" : "text-violet-400"
                      }`}
                    />
                    <div>
                      <p className="font-semibold text-violet-950 text-sm">
                        {option.label}
                      </p>
                      <p className="text-xs text-violet-600 mt-0.5">
                        {option.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {kmlInstructions && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900 whitespace-pre-line">
                {KML_IMPORT_INSTRUCTIONS}
              </div>
            )}

            {error && <p className="text-sm font-medium text-rose-600" role="alert">{error}</p>}

            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button
                type="button"
                onClick={onClose}
                className="btn-secondary rounded-xl px-4 py-3 text-sm font-semibold flex-1"
              >
                {kmlInstructions ? "Done" : "Cancel"}
              </button>
              {!kmlInstructions && (
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={running || places.length === 0}
                  className="btn-primary rounded-xl px-4 py-3 text-sm font-semibold flex-1"
                >
                  {running ? "Exporting…" : "Export"}
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
