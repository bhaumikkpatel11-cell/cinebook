import { useEffect, useRef, useState } from 'react';
import type { SeatMap as SeatMapDto } from '@cinebook/contracts/booking';
import { useQueryClient } from '@tanstack/react-query';
import { getRealtimeSocket } from './socket';

export interface SeatRealtimePayload {
  showId: string;
  seats: string[];
  at: string;
}

export interface ViewerCountPayload {
  showId: string;
  count: number;
}

export interface LiveFeedEntry {
  id: string;
  type: 'seat.locked' | 'seat.released' | 'seat.booked';
  seats: string[];
  at: string;
}

export interface UseSeatSocketOptions {
  showId: string;
  onSeatLocked?: (seats: string[]) => void;
  onReconnect?: () => void;
}

export interface UseSeatSocketResult {
  connected: boolean;
  viewers: number | null;
  feed: LiveFeedEntry[];
  fadingSeats: ReadonlySet<string>;
}

const MAX_FEED_ITEMS = 5;
const FADE_DURATION_MS = 650;

export function useSeatSocket({
  showId,
  onSeatLocked,
  onReconnect,
}: UseSeatSocketOptions): UseSeatSocketResult {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState<boolean>(false);
  const [viewers, setViewers] = useState<number | null>(null);
  const [feed, setFeed] = useState<LiveFeedEntry[]>([]);
  const [fadingSeats, setFadingSeats] = useState<ReadonlySet<string>>(() => new Set());

  const onSeatLockedRef = useRef(onSeatLocked);
  onSeatLockedRef.current = onSeatLocked;
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;
  const hadConnectedOnceRef = useRef(false);
  const fadeTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    setFeed([]);
    setViewers(null);
    setFadingSeats(new Set());
  }, [showId]);

  useEffect(() => {
    if (!showId) return;
    const socket = getRealtimeSocket();
    const queryKey = ['show-seats', showId] as const;

    const markFading = (seats: string[]) => {
      if (seats.length === 0) return;
      setFadingSeats((prev) => {
        const next = new Set(prev);
        for (const s of seats) next.add(s);
        return next;
      });
      for (const s of seats) {
        const existing = fadeTimersRef.current.get(s);
        if (existing) window.clearTimeout(existing);
        const id = window.setTimeout(() => {
          fadeTimersRef.current.delete(s);
          setFadingSeats((prev) => {
            if (!prev.has(s)) return prev;
            const next = new Set(prev);
            next.delete(s);
            return next;
          });
        }, FADE_DURATION_MS);
        fadeTimersRef.current.set(s, id);
      }
    };

    const pushFeed = (type: LiveFeedEntry['type'], payload: SeatRealtimePayload) => {
      const entry: LiveFeedEntry = {
        id: `${type}:${payload.at}:${payload.seats.join(',')}:${Math.random().toString(36).slice(2, 7)}`,
        type,
        seats: payload.seats,
        at: payload.at,
      };
      setFeed((prev) => [entry, ...prev].slice(0, MAX_FEED_ITEMS));
    };

    const joinRoom = () => {
      socket.emit('show:join', { showId });
    };

    const handleConnect = () => {
      setConnected(true);
      joinRoom();
      if (hadConnectedOnceRef.current) {
        if (onReconnectRef.current) {
          onReconnectRef.current();
        } else {
          void queryClient.invalidateQueries({ queryKey });
        }
      }
      hadConnectedOnceRef.current = true;
    };

    const handleDisconnect = () => {
      setConnected(false);
    };

    const handleServerShutdown = () => {
      // Server hinted graceful shutdown; force quick reconnect so client lands on healthy instance.
      if (socket.connected) {
        socket.disconnect().connect();
      }
    };

    const handleLocked = (payload: SeatRealtimePayload) => {
      if (!payload || payload.showId !== showId || !Array.isArray(payload.seats)) return;
      queryClient.setQueryData<SeatMapDto>(queryKey, (old) => {
        if (!old) return old;
        const mineSet = new Set(old.mine ?? []);
        const bookedSet = new Set(old.booked ?? []);
        const heldSet = new Set(old.held ?? []);
        for (const code of payload.seats) {
          if (!mineSet.has(code) && !bookedSet.has(code)) {
            heldSet.add(code);
          }
        }
        return { ...old, held: Array.from(heldSet) };
      });
      pushFeed('seat.locked', payload);
      markFading(payload.seats);
      onSeatLockedRef.current?.(payload.seats);
    };

    const handleReleased = (payload: SeatRealtimePayload) => {
      if (!payload || payload.showId !== showId || !Array.isArray(payload.seats)) return;
      const releasedSet = new Set(payload.seats);
      queryClient.setQueryData<SeatMapDto>(queryKey, (old) => {
        if (!old) return old;
        return {
          ...old,
          held: (old.held ?? []).filter((c) => !releasedSet.has(c)),
          booked: (old.booked ?? []).filter((c) => !releasedSet.has(c)),
        };
      });
      pushFeed('seat.released', payload);
      markFading(payload.seats);
    };

    const handleBooked = (payload: SeatRealtimePayload) => {
      if (!payload || payload.showId !== showId || !Array.isArray(payload.seats)) return;
      const newlyBooked = new Set(payload.seats);
      queryClient.setQueryData<SeatMapDto>(queryKey, (old) => {
        if (!old) return old;
        const bookedSet = new Set(old.booked ?? []);
        for (const code of payload.seats) bookedSet.add(code);
        return {
          ...old,
          held: (old.held ?? []).filter((c) => !newlyBooked.has(c)),
          booked: Array.from(bookedSet),
        };
      });
      pushFeed('seat.booked', payload);
      markFading(payload.seats);
    };

    const handleViewers = (payload: ViewerCountPayload) => {
      if (!payload || payload.showId !== showId || typeof payload.count !== 'number') return;
      setViewers(payload.count);
    };

    setConnected(socket.connected);
    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('server:shutdown', handleServerShutdown);
    socket.on('seat.locked', handleLocked);
    socket.on('seat.released', handleReleased);
    socket.on('seat.booked', handleBooked);
    socket.on('show.viewers', handleViewers);

    if (socket.connected) {
      hadConnectedOnceRef.current = true;
      joinRoom();
    }

    return () => {
      socket.emit('show:leave', { showId });
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('server:shutdown', handleServerShutdown);
      socket.off('seat.locked', handleLocked);
      socket.off('seat.released', handleReleased);
      socket.off('seat.booked', handleBooked);
      socket.off('show.viewers', handleViewers);
      for (const timer of fadeTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      fadeTimersRef.current.clear();
    };
  }, [showId, queryClient]);

  return { connected, viewers, feed, fadingSeats };
}
