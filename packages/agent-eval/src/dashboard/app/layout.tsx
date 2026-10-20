import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import ProjectScope from './components/ProjectScope';
import BranchScope from './components/BranchScope';
import LiveJobsStrip from './components/LiveJobsStrip';
import AddonNav from './components/AddonNav';
import HallLogo from './components/HallLogo';

export const metadata: Metadata = {
  title: 'Hall of Trials',
  description: 'Hall of Trials: evaluation results and agent map dashboard (agent-eval + atlas)',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        suppressHydrationWarning
        style={{
          margin: 0,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          backgroundColor: '#0f172a',
          color: '#e2e8f0',
          minHeight: '100vh',
        }}
      >
        <nav
          style={{
            padding: '1rem 2rem',
            borderBottom: '1px solid #1e293b',
            display: 'flex',
            gap: '1.5rem',
            alignItems: 'center',
          }}
        >
          <a href="/" title="Hall of Trials" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', textDecoration: 'none' }}>
            <HallLogo />
            <strong style={{ fontSize: '1.2rem', color: '#38bdf8' }}>Hall of Trials</strong>
          </a>
          <a href="/" style={{ color: '#94a3b8', textDecoration: 'none' }}>Overview</a>
          <a href="/runs" style={{ color: '#94a3b8', textDecoration: 'none' }}>Runs</a>
          <a href="/archived" style={{ color: '#94a3b8', textDecoration: 'none' }}>Archived</a>
          <a href="/run" style={{ color: '#94a3b8', textDecoration: 'none' }}>Run</a>
          <a href="/editor" style={{ color: '#94a3b8', textDecoration: 'none' }}>Editor</a>
          <a href="/compare" style={{ color: '#94a3b8', textDecoration: 'none' }}>Compare</a>
          <a href="/trends" style={{ color: '#94a3b8', textDecoration: 'none' }}>Trends</a>
          <a href="/map" style={{ color: '#94a3b8', textDecoration: 'none' }}>Map</a>
          <a href="/sessions" style={{ color: '#94a3b8', textDecoration: 'none' }}>Sessions</a>
          <AddonNav />
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <ProjectScope />
            <BranchScope />
            <a href="/settings/addons" title="Settings: optional add-ons per project" style={{ color: '#94a3b8', textDecoration: 'none', fontSize: '0.85rem' }}>Add-ons</a>
            <a href="/settings/providers" title="Settings: LLM providers and roles" aria-label="Settings" style={{ color: '#94a3b8', textDecoration: 'none', fontSize: '1.3rem', lineHeight: 1 }}>⚙</a>
          </div>
        </nav>
        <LiveJobsStrip />
        <main style={{ padding: '2rem' }}>{children}</main>
      </body>
    </html>
  );
}
