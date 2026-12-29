import type { Film } from "./data";
import type { PartyFilm } from "./watchParty";
import { isSeries } from "./playbackCatalog";

export function filmToPartyFilm(f: Film): PartyFilm {
  return {
    id: f[0],
    title: f[1],
    original: f[8] || "",
    year: Number(f[2] || 0),
    serial: isSeries(f),
    season: 0,
    episode: 0,
    translation: "",
  };
}

