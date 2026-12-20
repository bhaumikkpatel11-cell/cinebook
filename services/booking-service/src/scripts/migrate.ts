import { loadBookingConfig } from '../config.js';
import { runBookingMigrations } from '../db/migrate.js';

const config = loadBookingConfig();
await runBookingMigrations(config.DATABASE_URL);
console.log('booking-service migrations completed.');
