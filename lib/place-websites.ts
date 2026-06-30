// TODO: Replace with Google Places API website field when NEXT_PUBLIC_GOOGLE_PLACES_API_KEY is configured
export const OFFICIAL_WEBSITES: Record<string, string> = {
  // Tokyo
  shibuya: "https://www.shibuya-scramble-square.com/en/",
  meiji: "https://www.meijijingu.or.jp/en/",
  harajuku: "https://www.gotokyo.org/en/destinations/western-tokyo/harajuku/index.html",
  asakusa: "https://www.senso-ji.jp/",
  skytree: "https://www.tokyo-skytree.jp/en/",
  ueno: "https://www.tokyo-park.or.jp/park/format/index035.html",
  teamlab: "https://planets.teamlab.art/tokyo/",
  ginza: "https://www.ginza.jp/en/",
  tower: "https://www.tokyotower.co.jp/en.html",
  // Kyoto
  fushimi: "https://inari.jp/en/",
  kiyomizu: "https://www.kiyomizudera.or.jp/en/",
  arashiyama: "https://www.kyoto.travel/en/shrine_temple/138.html",
  gion: "https://www.kyoto.travel/en/areas/gion/",
  nishiki: "https://www.kyoto-nishiki.or.jp/",
  kinkaku: "https://www.shokoku-ji.jp/kinkakuji/",
  philosopher: "https://www.kyoto.travel/en/shrine_temple/area/temples/",
  nijo: "https://nijo-jocastle.city.kyoto.lg.jp/?lang=en",
  pontocho: "https://www.kyoto.travel/en/areas/pontocho/",
  // Paris
  eiffel: "https://www.toureiffel.paris/en",
  louvre: "https://www.louvre.fr/en",
  montmartre: "https://www.sacrecoeur-paris.com/en/",
  notredame: "https://www.notredamedeparis.fr/en/",
  champs: "https://www.champselysees-paris.com/en",
  marais: "https://www.parisinfo.com/decouvrir-paris/les-grands-quartiers-parisiens/le-marais",
  seine: "https://www.bateauxparisiens.com/en.html",
  orsay: "https://www.musee-orsay.fr/en",
  latin: "https://www.parisinfo.com/decouvrir-paris/les-grands-quartiers-parisiens/le-quartier-latin",
  // Bali
  monkey: "https://monkeyforestubud.com/",
  rice: "https://www.tegallalang.id/",
  tanah: "https://tanahlot.net/",
  seminyak: "https://www.balitourismboard.org/seminyak-beach",
  uluwatu: "https://bali.com/uluwatu-temple/",
  tirta: "https://www.puratirtaempul.com/",
  campuhan: "https://www.ubud.com/areas/campuhan-ridge-walk",
  jimbalan: "https://www.balitourismboard.org/jimbaran-bay",
  sacred: "https://monkeyforestubud.com/",
};

export function getOfficialWebsite(
  placeId: string,
  placeName: string,
  destination: string
): string {
  if (OFFICIAL_WEBSITES[placeId]) {
    return OFFICIAL_WEBSITES[placeId];
  }
  return `https://www.google.com/search?q=${encodeURIComponent(`${placeName} ${destination} official site`)}`;
}
