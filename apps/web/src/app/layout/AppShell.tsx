import { Outlet } from 'react-router';
import type { NavItem } from '@/app/registry';
import { Footer } from './Footer';
import { Header } from './Header';

export function AppShell({ navItems }: { navItems: NavItem[] }) {
  return (
    <div className="flex min-h-screen flex-col">
      <Header navItems={navItems} />
      <main className="mx-auto w-full max-w-[1200px] flex-1 px-5 py-8 sm:px-8">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}
