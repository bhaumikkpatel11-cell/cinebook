import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '@/lib/auth/store';

let sharedSocket: Socket | null = null;

export function getRealtimeSocket(): Socket {
  if (sharedSocket) return sharedSocket;

  sharedSocket = io({
    path: '/socket.io',
    transports: ['websocket'],
    autoConnect: true,
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 10_000,
    randomizationFactor: 0.5,
    auth: (cb) => {
      const token = useAuthStore.getState().accessToken;
      cb(token ? { token } : {});
    },
  });

  return sharedSocket;
}

export function disconnectRealtimeSocket(): void {
  if (!sharedSocket) return;
  sharedSocket.disconnect();
  sharedSocket = null;
}
