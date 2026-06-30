"use client";

import { MapPin, Route } from "lucide-react";
import type { GenerationGoal } from "@/lib/types";

type GoalSelectorProps = {
  value: GenerationGoal;
  onChange: (goal: GenerationGoal) => void;
};

const OPTIONS: {
  value: GenerationGoal;
  label: string;
  description: string;
  icon: typeof Route;
}[] = [
  {
    value: "itinerary",
    label: "Build an itinerary",
    description:
      "Best when all places are in the same country — we group them into days and routes.",
    icon: Route,
  },
  {
    value: "places",
    label: "Extract places for Google Maps",
    description:
      "Pull out spots with hours, tickets, and visit time — pick what to save.",
    icon: MapPin,
  },
];

export function GoalSelector({ value, onChange }: GoalSelectorProps) {
  return (
    <div
      className="grid grid-cols-1 sm:grid-cols-2 gap-3"
      role="radiogroup"
      aria-label="What do you want to achieve?"
    >
      {OPTIONS.map((option) => {
        const selected = value === option.value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`text-left rounded-2xl p-4 border-2 transition-all ${
              selected
                ? "border-violet-500 bg-violet-50/80 shadow-md ring-2 ring-violet-200"
                : "border-violet-100 bg-white/60 hover:border-violet-200 hover:bg-white/80"
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  selected
                    ? "bg-gradient-to-br from-violet-500 to-purple-500 text-white"
                    : "bg-violet-100 text-violet-600"
                }`}
              >
                <Icon className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="font-bold text-violet-950">{option.label}</p>
                <p className="mt-1 text-xs text-violet-600/90 leading-relaxed">
                  {option.description}
                </p>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
