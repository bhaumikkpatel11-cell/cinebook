import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://gateway:8080';

const catalogDuration = new Trend('catalog_duration', true);
const seatMapDuration = new Trend('seat_map_duration', true);

export const options = {
  stages: [
    { duration: '1m', target: 200 },
    { duration: '3m', target: 200 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    catalog_duration: ['p(95)<200'],
    seat_map_duration: ['p(95)<300'],
  },
};

function istDateOffset(days) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

export function setup() {
  const citiesRes = http.get(`${BASE_URL}/api/cities`);
  check(citiesRes, { 'cities 200': (r) => r.status === 200 });
  const cities = citiesRes.json() || [];
  const citySlugs = cities.map((c) => c.slug);

  const moviesRes = http.get(`${BASE_URL}/api/movies?limit=20`);
  check(moviesRes, { 'movies 200': (r) => r.status === 200 });
  const movies = (moviesRes.json() && moviesRes.json().items) || [];

  const dates = [istDateOffset(0), istDateOffset(1), istDateOffset(2)];
  const showIds = [];

  for (const city of citySlugs.slice(0, 3)) {
    for (const m of movies.slice(0, 5)) {
      const sRes = http.get(`${BASE_URL}/api/movies/${m.id}/shows?city=${city}&date=${dates[1]}`);
      if (sRes.status === 200) {
        const groups = sRes.json() || [];
        for (const g of groups) {
          for (const s of g.shows || []) {
            if (showIds.length < 40) showIds.push(s.id);
          }
        }
      }
    }
  }

  return {
    citySlugs: citySlugs.length > 0 ? citySlugs : ['bengaluru'],
    movies,
    dates,
    showIds,
  };
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export default function (data) {
  const city = pick(data.citySlugs);
  const date = pick(data.dates);
  const movie = pick(data.movies);
  const roll = Math.random();

  if (roll < 0.28) {
    const r = http.get(`${BASE_URL}/api/movies?city=${encodeURIComponent(city)}&limit=12`, {
      tags: { endpoint: 'movies_list' },
    });
    catalogDuration.add(r.timings.duration);
    check(r, { 'movies list 200': (res) => res.status === 200 });
  } else if (roll < 0.48) {
    const r = http.get(`${BASE_URL}/api/movies/${movie.id}`, {
      tags: { endpoint: 'movie_detail' },
    });
    catalogDuration.add(r.timings.duration);
    check(r, { 'movie detail 200': (res) => res.status === 200 });
  } else if (roll < 0.68) {
    const r = http.get(
      `${BASE_URL}/api/movies/${movie.id}/shows?city=${encodeURIComponent(city)}&date=${date}`,
      { tags: { endpoint: 'shows_by_date' } },
    );
    catalogDuration.add(r.timings.duration);
    check(r, { 'shows 200': (res) => res.status === 200 });
  } else if (roll < 0.8 && data.showIds.length > 0) {
    const showId = pick(data.showIds);
    const r = http.get(`${BASE_URL}/api/shows/${showId}`, {
      tags: { endpoint: 'show_detail' },
    });
    catalogDuration.add(r.timings.duration);
    check(r, { 'show detail 200': (res) => res.status === 200 });
  } else if (roll < 0.92 && data.showIds.length > 0) {
    const showId = pick(data.showIds);
    const r = http.get(`${BASE_URL}/api/shows/${showId}/seats`, {
      tags: { endpoint: 'seat_map' },
    });
    seatMapDuration.add(r.timings.duration);
    check(r, { 'seat map 200': (res) => res.status === 200 });
  } else if (data.showIds.length > 0) {
    const sample = data.showIds.slice(0, Math.min(5, data.showIds.length)).join(',');
    const r = http.get(`${BASE_URL}/api/availability?showIds=${encodeURIComponent(sample)}`, {
      tags: { endpoint: 'availability' },
    });
    seatMapDuration.add(r.timings.duration);
    check(r, { 'availability 200': (res) => res.status === 200 });
  }

  sleep(0.2 + Math.random() * 0.4);
}
