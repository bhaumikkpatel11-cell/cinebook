import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export const MAX_SELECTED_SEATS = 6;

interface SeatSelectionState {
  byShow: Record<string, string[]>;
  toggleSeat: (
    showId: string,
    code: string,
    maxSeats?: number,
  ) => { status: 'added' | 'removed' | 'limit' };
  removeSeats: (showId: string, codes: string[]) => void;
  setSeats: (showId: string, codes: string[]) => void;
  clearShow: (showId: string) => void;
}

export const useSeatSelectionStore = create<SeatSelectionState>()(
  persist(
    (set, get) => ({
      byShow: {},

      toggleSeat(showId, code, maxSeats = MAX_SELECTED_SEATS) {
        const current = get().byShow[showId] ?? [];
        if (current.includes(code)) {
          set((state) => ({
            byShow: {
              ...state.byShow,
              [showId]: current.filter((s) => s !== code),
            },
          }));
          return { status: 'removed' };
        }
        if (current.length >= maxSeats) {
          return { status: 'limit' };
        }
        const next = [...current, code].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        set((state) => ({
          byShow: {
            ...state.byShow,
            [showId]: next,
          },
        }));
        return { status: 'added' };
      },

      removeSeats(showId, codes) {
        if (codes.length === 0) return;
        const removeSet = new Set(codes);
        const current = get().byShow[showId] ?? [];
        const next = current.filter((s) => !removeSet.has(s));
        if (next.length === current.length) return;
        set((state) => ({
          byShow: {
            ...state.byShow,
            [showId]: next,
          },
        }));
      },

      setSeats(showId, codes) {
        const sorted = Array.from(new Set(codes)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        set((state) => ({
          byShow: {
            ...state.byShow,
            [showId]: sorted,
          },
        }));
      },

      clearShow(showId) {
        set((state) => {
          if (!(showId in state.byShow)) return state;
          const rest = { ...state.byShow };
          delete rest[showId];
          return { byShow: rest };
        });
      },
    }),
    {
      name: 'cb-seat-selection',
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
);
