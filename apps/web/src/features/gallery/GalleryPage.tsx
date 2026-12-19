import { useMemo, useState } from 'react';
import {
  AsciiArt,
  Button,
  Card,
  Chip,
  DotHeading,
  DotPoster,
  EmptyState,
  ErrorState,
  Field,
  HoldTimer,
  Input,
  Modal,
  Pill,
  PixelCheck,
  Seat,
  SeatLegend,
  Skeleton,
  Spinner,
  StatusBadge,
  useToastStore,
} from '@/design/components';
import { DotBarChart } from '@/design/components/DotBarChart';
import { DotQR } from '@/design/components/DotQR';
import { RaceGrid, type RaceDotState } from '@/design/components/RaceGrid';

function GalleryColumn({ theme }: { theme: 'dark' | 'light' }) {
  const [selectedSeat, setSelectedSeat] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const pushToast = useToastStore((s) => s.push);
  const expiresAt = useMemo(() => new Date(Date.now() + 252_000).toISOString(), []);
  const raceStates = useMemo<RaceDotState[]>(
    () =>
      Array.from({ length: 1000 }, (_, i) =>
        i === 412 ? 'success' : i % 3 === 0 ? 'rejected' : 'idle',
      ),
    [],
  );

  return (
    <div
      data-theme={theme}
      className="cb-dot-grid rounded-[28px] border border-line-strong p-6 text-text flex flex-col gap-8"
    >
      <div className="flex items-center justify-between">
        <DotHeading as="h2" className="text-2xl">
          {theme} theme
        </DotHeading>
        <Pill>Gallery</Pill>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary">Primary</Button>
        <Button variant="accent">Accent</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="outline" onClick={() => pushToast(`Toast in ${theme}`, 'success')}>
          Toast
        </Button>
        <Button variant="outline" onClick={() => setModalOpen(true)}>
          Modal
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Chip selected>Selected</Chip>
        <Chip>Default</Chip>
        <Pill>★ 8.4</Pill>
        <StatusBadge status="CONFIRMED" />
        <StatusBadge status="PENDING" />
        <StatusBadge status="EXPIRED" />
        <StatusBadge status="CANCELLED" />
        <StatusBadge status="FAILED" />
      </div>

      <Card className="p-4 max-w-sm">
        <Field label="Email" error="Enter a valid email address">
          {(props) => <Input {...props} placeholder="you@example.com" hasError />}
        </Field>
      </Card>

      <div className="grid grid-cols-2 gap-4 max-w-md">
        <DotPoster movieId="monsoon-1" title="Monsoon Protocol" rating={8.4} />
        <DotPoster movieId="neon-2" title="Neon Kites" rating={7.9} />
      </div>

      <Card className="p-5 flex flex-col gap-4">
        <div className="flex items-center justify-center gap-3">
          <Seat code="F6" pricePaise={32000} state="available" />
          <Seat
            code="F7"
            pricePaise={32000}
            state={selectedSeat ? 'selected' : 'available'}
            onToggle={() => setSelectedSeat((v) => !v)}
          />
          <Seat code="F8" pricePaise={32000} state="held" />
          <Seat code="F9" pricePaise={32000} state="sold" />
        </div>
        <SeatLegend />
      </Card>

      <Card className="p-5 max-w-sm">
        <HoldTimer expiresAt={expiresAt} />
      </Card>

      <div className="flex flex-wrap items-center gap-6">
        <PixelCheck />
        <DotQR value="CB-7F3K-29QX" size={140} />
      </div>

      <DotBarChart
        ariaLabel="Sample hourly bookings"
        data={[
          { label: '09', value: 18 },
          { label: '12', value: 42 },
          { label: '15', value: 65 },
          { label: '18', value: 94 },
          { label: '21', value: 88 },
        ]}
      />

      <div className="overflow-x-auto">
        <RaceGrid states={raceStates} columns={50} />
      </div>

      <div className="flex items-center gap-4">
        <Skeleton className="h-8 w-32" />
        <Spinner />
      </div>

      <EmptyState title="No bookings" description="Your confirmed tickets will appear here." />
      <ErrorState message="Sample upstream failure" requestId="req-sample-123" />

      <div className="overflow-hidden">
        <AsciiArt variant="reel" className="text-[7px]" />
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Sample modal">
        <p className="text-sm text-muted">Press Escape or click outside to close.</p>
      </Modal>
    </div>
  );
}

export default function GalleryPage() {
  return (
    <div className="flex flex-col gap-6">
      <DotHeading as="h1" className="text-4xl">
        COMPONENT GALLERY
      </DotHeading>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <GalleryColumn theme="dark" />
        <GalleryColumn theme="light" />
      </div>
    </div>
  );
}
