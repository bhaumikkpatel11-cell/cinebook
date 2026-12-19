import { Link } from 'react-router';

export function Footer() {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-3 px-5 py-7 text-xs text-muted sm:flex-row sm:items-center sm:px-8">
        <p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
        <div className="flex items-center gap-4">
          <Link to="/about" className="hover:text-text underline-offset-4 hover:underline">
            About &amp; credits
          </Link>
          <span>CineBook · portfolio project</span>
        </div>
      </div>
    </footer>
  );
}
