/** Minimal 1.6px line icon set (24 × 24) used by the navigation. */
const P: Record<string, string> = {
  overview: 'M4 13h6V4H4zM14 20h6v-9h-6zM14 4h6v4h-6zM4 20h6v-3H4z',
  monitor: 'M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7',
  vehicles: 'M3 13l2-5.5A2 2 0 0 1 6.9 6h10.2a2 2 0 0 1 1.9 1.5L21 13v4a1 1 0 0 1-1 1h-1.5M3 13v4a1 1 0 0 0 1 1h1.5M3 13h18M7.5 18a1.5 1.5 0 1 0 0-.01M16.5 18a1.5 1.5 0 1 0 0-.01M9 18h6',
  manual: 'M7 4v16l13-8z',
  sessions: 'M8 3h8M9 3v3M15 3v3M5 6h14v15H5zM9 11h6M9 15h4',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  'cnc-import': 'M12 15V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  'cnc-compare': 'M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3',
  analytics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  performance: 'M3 17l5-5 4 4 8-8M14 8h6v6',
  failures: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  stations: 'M6 21V7l6-4 6 4v14M6 21h12M10 21v-5h4v5M9 10h6M9 13h6',
  timeline: 'M12 3v18M12 7h6M12 12H6M12 17h5M18 7a1 1 0 1 0 0-.01M6 12a1 1 0 1 0 0-.01M17 17a1 1 0 1 0 0-.01',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  user: 'M20 21a8 8 0 0 0-16 0M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
}

export function Icon({ name, size = 17 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] ?? P.overview} />
    </svg>
  )
}

/** 6DS mark: a hexagonal cell with an energy core. */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="mk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#e7ecf2" /><stop offset="1" stopColor="#7d8896" /></linearGradient>
      </defs>
      <path d="M16 2.5l11.7 6.75v13.5L16 29.5 4.3 22.75V9.25z" fill="#11151a" stroke="url(#mk)" strokeWidth="1.4" />
      <path d="M16 9l6 3.5v7L16 23l-6-3.5v-7z" fill="none" stroke="#3fd0e8" strokeWidth="1.2" opacity=".85" />
      <circle cx="16" cy="16" r="2.2" fill="#3fd0e8" />
    </svg>
  )
}
