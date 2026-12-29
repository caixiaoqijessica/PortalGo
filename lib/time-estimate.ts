import type { DayPlan, DayTimeEstimate, Itinerary, Place, TimelineItem } from "./types";
import { getPlaceDetails } from "./place-details";
import { buildGoogleMapsLegUrl } from "./url-utils";

const RUSH_THRESHOLD_MINUTES = 11 * 60;
const DAY_START_HOUR = 8;
const DAY_START_MINUTE = 30;

function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// TODO: Replace with Google Directions API for real travel times and transit modes
export function estimateTravelMinutes(from: Place, to: Place): number {
  if (
    from.lat != null &&
    from.lng != null &&
    to.lat != null &&
    to.lng != null
  ) {
    const km = haversineKm(from.lat, from.lng, to.lat, to.lng);
    // A walk when it is close, then city transport, then a train or car between cities.
    if (km <= 1.2) return Math.max(5, Math.round(km * 16));
    if (km <= 30) return Math.round(16 + km * 3);
    return Math.round(106 + (km - 30) * 0.7);
  }
  return 20;
}

export function formatTime(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60) % 24;
  const m = totalMinutes % 60;
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${hour12}:${m.toString().padStart(2, "0")} ${period}`;
}

export function formatTimeRange(startMinutes: number, endMinutes: number): string {
  const startH = Math.floor(startMinutes / 60);
  const endH = Math.floor(endMinutes / 60);
  const startPeriod = startH >= 12 ? "PM" : "AM";
  const endPeriod = endH >= 12 ? "PM" : "AM";

  const fmt = (mins: number, includePeriod: boolean) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const period = h >= 12 ? "PM" : "AM";
    const hour12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
    const time = `${hour12}:${m.toString().padStart(2, "0")}`;
    return includePeriod ? `${time} ${period}` : time;
  };

  if (startPeriod === endPeriod) {
    return `${fmt(startMinutes, false)}–${fmt(endMinutes, true)}`;
  }
  return `${fmt(startMinutes, true)}–${fmt(endMinutes, true)}`;
}

function getPlaceById(itinerary: Itinerary, id: string): Place | undefined {
  return itinerary.places.find((p) => p.id === id);
}

function hasCoords(place: Place): boolean {
  return place.lat != null && place.lng != null;
}

function getStopDuration(place: Place, destination: string): number {
  if (place.isHotel) return 0;
  if (place.customDurationMinutes != null) return place.customDurationMinutes;
  if (place.isActivity) return 60;
  return (
    (place.details ?? getPlaceDetails(place, destination)).typicalDurationMinutes ??
    60
  );
}

function pushTimelineItem(
  timeline: TimelineItem[],
  item: Omit<TimelineItem, "startTime" | "endTime" | "timeRange"> & {
    startMinutes: number;
    endMinutes: number;
  }
) {
  timeline.push({
    ...item,
    startTime: formatTime(item.startMinutes),
    endTime: formatTime(item.endMinutes),
    timeRange: formatTimeRange(item.startMinutes, item.endMinutes),
  });
}

export function getDayRoutePlaces(
  itinerary: Itinerary,
  dayPlan: DayPlan
): Place[] {
  const attractions = dayPlan.placeIds
    .map((id) => getPlaceById(itinerary, id))
    .filter((p): p is Place => Boolean(p))
    .filter((p) => !p.isActivity && hasCoords(p));

  const hotel = dayPlan.hotelPlaceId
    ? getPlaceById(itinerary, dayPlan.hotelPlaceId)
    : null;

  if (!hotel) return attractions;
  if (attractions.length === 0) return hotel ? [hotel] : [];

  const first = attractions[0];
  const last = attractions[attractions.length - 1];
  if (first.id === last.id) {
    return [hotel, first, hotel];
  }
  return [hotel, ...attractions, hotel];
}

export function estimateDayTime(
  itinerary: Itinerary,
  dayPlan: DayPlan
): DayTimeEstimate {
  const timeline: TimelineItem[] = [];
  let travelMinutes = 0;
  let visitMinutes = 0;
  let clock = DAY_START_HOUR * 60 + DAY_START_MINUTE;

  const hotel = dayPlan.hotelPlaceId
    ? getPlaceById(itinerary, dayPlan.hotelPlaceId)
    : null;

  const stops = dayPlan.placeIds
    .map((id) => getPlaceById(itinerary, id))
    .filter((p): p is Place => Boolean(p));

  let lastGeo: Place | null = hotel ?? null;

  const addTravel = (from: Place, to: Place) => {
    const travel = estimateTravelMinutes(from, to);
    const startMinutes = clock;
    clock += travel;
    const endMinutes = clock;
    travelMinutes += travel;

    pushTimelineItem(timeline, {
      type: "travel",
      startMinutes,
      endMinutes,
      label: `Travel from ${from.name} to ${to.name}`,
      mapsUrl: buildGoogleMapsLegUrl(from, to, itinerary.destination),
      fromName: from.name,
      toName: to.name,
      durationMinutes: travel,
    });
  };

  const addBlock = (place: Place) => {
    const duration = getStopDuration(place, itinerary.destination);
    if (duration <= 0) return;

    const startMinutes = clock;
    clock += duration;
    const endMinutes = clock;
    visitMinutes += duration;

    const isActivity = place.isActivity;
    pushTimelineItem(timeline, {
      type: isActivity ? "activity" : "visit",
      startMinutes,
      endMinutes,
      label: isActivity ? place.name : `Explore ${place.name}`,
      durationMinutes: duration,
    });
  };

  for (const stop of stops) {
    if (stop.isActivity && !hasCoords(stop)) {
      addBlock(stop);
      continue;
    }

    if (hasCoords(stop)) {
      if (lastGeo && lastGeo.id !== stop.id) {
        addTravel(lastGeo, stop);
      }
      if (!stop.isHotel) {
        addBlock(stop);
      }
      lastGeo = stop;
      continue;
    }

    addBlock(stop);
  }

  if (hotel && lastGeo && lastGeo.id !== hotel.id) {
    addTravel(lastGeo, hotel);
  }

  const totalMinutes = travelMinutes + visitMinutes;

  return {
    day: dayPlan.day,
    timeline,
    visitMinutes,
    travelMinutes,
    totalMinutes,
    isRushed: totalMinutes > RUSH_THRESHOLD_MINUTES,
  };
}

export function estimateItineraryTime(itinerary: Itinerary): DayTimeEstimate[] {
  return itinerary.days.map((day) => estimateDayTime(itinerary, day));
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function getMapRoutePlaces(itinerary: Itinerary): Place[] {
  return itinerary.days.flatMap((day) => getDayRoutePlaces(itinerary, day));
}
