"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { Copy, ExternalLink, Link2, RotateCcw } from "lucide-react";
import type { Itinerary } from "@/lib/types";
import {
  buildGoogleMapsDirectionsUrl,
  buildGoogleMapsSearchLinks,
} from "@/lib/url-utils";

type ExportButtonsProps = {
  itinerary: Itinerary;
  onCopyLinks: () => void;
  onCopyShare: () => void;
};

export function ExportButtons({
  itinerary,
  onCopyLinks,
  onCopyShare,
}: ExportButtonsProps) {
  const allPlaces = itinerary.days.flatMap((day) =>
    day.placeIds
      .map((id) => itinerary.places.find((p) => p.id === id))
      .filter(Boolean)
  ) as typeof itinerary.places;

  const handleOpenMaps = () => {
    const url = buildGoogleMapsDirectionsUrl(
      allPlaces,
      itinerary.destination
    );
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleCopyLinks = async () => {
    const links = buildGoogleMapsSearchLinks(
      allPlaces,
      itinerary.destination
    );
    await navigator.clipboard.writeText(links);
    onCopyLinks();
  };

  const handleCopyShare = async () => {
    await navigator.clipboard.writeText(window.location.href);
    onCopyShare();
  };

  const buttons = [
    {
      label: "Open in Google Maps",
      icon: ExternalLink,
      onClick: handleOpenMaps,
      primary: true,
    },
    {
      label: "Copy Google Maps Search Links",
      icon: Copy,
      onClick: handleCopyLinks,
      primary: false,
    },
    {
      label: "Copy Share Link",
      icon: Link2,
      onClick: handleCopyShare,
      primary: false,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {buttons.map((btn) => (
          <motion.button
            key={btn.label}
            type="button"
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.98 }}
            onClick={btn.onClick}
            className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition-shadow ${
              btn.primary ? "btn-primary sm:col-span-2" : "btn-secondary"
            }`}
          >
            <btn.icon className="h-4 w-4" />
            {btn.label}
          </motion.button>
        ))}
      </div>

      <Link
        href="/"
        className="flex items-center justify-center gap-2 w-full rounded-xl px-4 py-3 text-sm font-semibold text-violet-600 hover:text-violet-800 hover:bg-white/50 transition-colors"
      >
        <RotateCcw className="h-4 w-4" />
        Start Over
      </Link>
    </div>
  );
}
