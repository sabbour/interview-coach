import type { ReactNode } from 'react';

export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#a4e5cf"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 15v-4m4 7V8m4 13V4m4 14V8m4 7v-4" />
    </svg>
  );
}

export function Icon({
  name,
  size = 18,
}: {
  name: 'add' | 'arrow' | 'arrow-left' | 'check' | 'chevron' | 'close' | 'document' | 'file' | 'globe' | 'keyboard' | 'mic' | 'pause' | 'play' | 'search' | 'sparkles' | 'stop' | 'wrench';
  size?: number;
}) {
  const paths: Record<typeof name, ReactNode> = {
    add: <path d="M12 5v14M5 12h14" />,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    'arrow-left': <path d="M19 12H5m7 7-7-7 7-7" />,
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m7 10 5 5 5-5" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    document: <path d="M6 3h8l4 4v14H6zM14 3v5h5M9 12h6M9 16h6" />,
    file: <path d="M6 3h8l4 4v14H6zM14 3v5h5" />,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
    keyboard: <path d="M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10" />,
    mic: <path d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />,
    pause: <path d="M8 5v14M16 5v14" />,
    play: <path d="m8 5 11 7-11 7z" />,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    sparkles: <><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="1" />,
    wrench: <path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4L14 13l-3-3z" />,
  };

  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
