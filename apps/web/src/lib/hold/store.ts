import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export interface ActiveHoldSeat {
  code: string;
  tier: string;
  pricePaise: number;
}

export interface ActiveHold {
  bookingId: string;
  showId: string;
  seats: ActiveHoldSeat[];
  totalPaise: number;
  expiresAt: string;
  serverNow: string;
  note?: string;
}

interface HoldState {
  byShow: Record<string, ActiveHold>;
  expiredByShow: Record<string, boolean>;
  setHold: (hold: ActiveHold) => void;
  markExpired: (showId: string) => void;
  clearHold: (showId: string) => void;
}

export const useHoldStore = create<HoldState>()(
  persist(
    (set) => ({
      byShow: {},
      expiredByShow: {},

      setHold(hold) {
        set((state) => {
          const nextExpired = { ...state.expiredByShow };
          delete nextExpired[hold.showId];
          return {
            byShow: { ...state.byShow, [hold.showId]: hold },
            expiredByShow: nextExpired,
          };
        });
      },

      markExpired(showId) {
        set((state) => {
          const nextHolds = { ...state.byShow };
          delete nextHolds[showId];
          return {
            byShow: nextHolds,
            expiredByShow: { ...state.expiredByShow, [showId]: true },
          };
        });
      },

      clearHold(showId) {
        set((state) => {
          const nextHolds = { ...state.byShow };
          const nextExpired = { ...state.expiredByShow };
          delete nextHolds[showId];
          delete nextExpired[showId];
          return { byShow: nextHolds, expiredByShow: nextExpired };
        });
      },
    }),
    {
      name: 'cb-active-hold',
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
);
