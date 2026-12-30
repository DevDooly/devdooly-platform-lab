const icons = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  down: 'm6 9 6 6 6-6',
  search: 'M17 17l4 4M19 10.5a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  refresh: 'M3 11a9 9 0 0 1 15-5l3 3 M21 3v6h-6 M21 13a9 9 0 0 1-15 5l-3-3M3 21v-6h6',
  open: 'M6 18 18 6H7m11 0v11',
  stack: 'm2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  chart: 'M3 4v16h18M6 14l5-6 4 4 6-7',
  circle: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
  rows: 'M4 5h16M4 12h16M4 19h16',
  next: 'm9 6 6 6-6 6',
};
export function Icon({ name, size = 17 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
