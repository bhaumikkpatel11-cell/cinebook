import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Menu, X } from 'lucide-react';
import { useThemeStore } from '@/lib/theme';
import { BookingsSection } from './BookingsSection';
import { HealthSection } from './HealthSection';
import { MoviesSection } from './MoviesSection';
import { OverviewSection } from './OverviewSection';
import { ShowsSection } from './ShowsSection';
import { TheatersSection } from './TheatersSection';

type SectionId = 'overview' | 'movies' | 'theaters' | 'shows' | 'bookings' | 'health';

const NAV_ITEMS: Array<{ id: SectionId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'movies', label: 'Movies' },
  { id: 'theaters', label: 'Theaters & screens' },
  { id: 'shows', label: 'Shows' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'health', label: 'System health' },
];

export default function AdminPage() {
  const { section: paramSection } = useParams();
  const navigate = useNavigate();
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [openNewShowModal, setOpenNewShowModal] = useState(false);

  const activeSection: SectionId =
    paramSection === 'movies' ||
    paramSection === 'theaters' ||
    paramSection === 'shows' ||
    paramSection === 'bookings' ||
    paramSection === 'health'
      ? paramSection
      : 'overview';

  const selectSection = (id: SectionId) => {
    setMobileNavOpen(false);
    navigate(id === 'overview' ? '/admin' : `/admin/${id}`);
  };

  const handleOpenNewShow = () => {
    setOpenNewShowModal(true);
    navigate('/admin/shows');
  };

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_minmax(0,1fr)]">
      {/* Desktop sidebar matching docs/design/Admin · dark.png */}
      <aside className="hidden border-r border-line bg-surface/60 p-5 lg:flex lg:min-h-screen lg:flex-col lg:justify-between">
        <div className="flex flex-col gap-8">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center gap-2.5 font-dot text-xl font-black uppercase tracking-wider text-text"
          >
            <span className="grid grid-cols-3 gap-[2px]" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => (
                <span key={i} className="h-[4px] w-[4px] rounded-full bg-text" />
              ))}
            </span>
            <span>ADMIN</span>
          </Link>

          <nav aria-label="Admin sections" className="flex flex-col gap-1">
            {NAV_ITEMS.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={[
                    'flex min-h-11 w-full cursor-pointer items-center rounded-[12px] px-3.5 text-left text-sm font-medium transition',
                    active
                      ? 'bg-surface-2 text-text font-semibold'
                      : 'text-muted hover:bg-surface-2/60 hover:text-text',
                  ].join(' ')}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          className="min-h-11 w-full cursor-pointer rounded-full border border-line-strong bg-bg px-4 text-xs font-medium text-text transition hover:bg-surface-2"
        >
          Switch theme ({theme === 'dark' ? 'light' : 'dark'})
        </button>
      </aside>

      {/* Mobile top bar */}
      <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 lg:hidden">
        <Link
          to="/"
          className="inline-flex min-h-11 items-center gap-2 font-dot text-lg font-black uppercase text-text"
        >
          ADMIN
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            className="min-h-11 cursor-pointer rounded-full border border-line px-3 text-xs text-text"
          >
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <button
            type="button"
            aria-label="Toggle admin menu"
            onClick={() => setMobileNavOpen((o) => !o)}
            className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-line bg-bg text-text"
          >
            {mobileNavOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {mobileNavOpen ? (
        <nav
          aria-label="Admin mobile sections"
          className="flex flex-col gap-1 border-b border-line bg-surface p-3 lg:hidden"
        >
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => selectSection(item.id)}
              className={[
                'min-h-11 cursor-pointer rounded-[12px] px-3 text-left text-sm font-medium',
                activeSection === item.id ? 'bg-surface-2 text-text' : 'text-muted',
              ].join(' ')}
            >
              {item.label}
            </button>
          ))}
        </nav>
      ) : null}

      {/* Main content */}
      <main className="min-w-0 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-[1200px]">
          {activeSection === 'overview' ? (
            <OverviewSection onNewShow={handleOpenNewShow} />
          ) : activeSection === 'shows' ? (
            <ShowsSection
              openNewInitially={openNewShowModal}
              onNewHandled={() => setOpenNewShowModal(false)}
            />
          ) : activeSection === 'movies' ? (
            <MoviesSection />
          ) : activeSection === 'theaters' ? (
            <TheatersSection />
          ) : activeSection === 'bookings' ? (
            <BookingsSection />
          ) : (
            <HealthSection />
          )}
        </div>
      </main>
    </div>
  );
}
