import { create } from 'zustand';

export const CITY_STORAGE_KEY = 'cb-city';
export const DEFAULT_CITY = 'bengaluru';

function readInitialCity(): string {
  try {
    const saved = localStorage.getItem(CITY_STORAGE_KEY);
    return saved && saved.trim().length > 0 ? saved.trim().toLowerCase() : DEFAULT_CITY;
  } catch {
    return DEFAULT_CITY;
  }
}

interface CityStore {
  city: string;
  setCity: (slug: string) => void;
}

export const useCityStore = create<CityStore>((set) => ({
  city: readInitialCity(),
  setCity(slug: string) {
    const normalized = slug.trim().toLowerCase() || DEFAULT_CITY;
    try {
      localStorage.setItem(CITY_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors (private browsing).
    }
    set({ city: normalized });
  },
}));
