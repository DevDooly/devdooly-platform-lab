import { memo } from 'react';

// A decorative wireframe landscape. Measurement data is plotted separately below.
export default memo(function Signal() {
  const height = (x: number, z: number) => {
    const hill = (cx: number, cz: number, w: number) =>
      Math.exp(-(((x - cx) / w) ** 2 + ((z - cz) / 0.42) ** 2));
    return (
      190 +
      84 * z -
      114 * hill(249 + z * 125, 0.44, 86) -
      191 * hill(568 - z * 65, 0.65, 91) -
      90 * hill(742, 0.4, 98) +
      8 * Math.sin(x / 42 + z * 5)
    );
  };
  const curves = Array.from({ length: 37 }, (_, i) => {
    const z = i / 36;
    return Array.from({ length: 111 }, (_, j) => {
      const x = j * 7;
      return x + ',' + height(x, z).toFixed(1);
    }).join(' ');
  });
  return (
    <svg className="signal" viewBox="0 0 740 260" aria-hidden="true" preserveAspectRatio="none">
      <defs>
        <linearGradient id="wave" x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#3bceb5" stopOpacity="0" />
          <stop offset=".47" stopColor="#67ffcc" />
          <stop offset="1" stopColor="#3edcbc" />
        </linearGradient>
        <pattern id="dots" width="19" height="19" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r=".9" fill="#90efd8" opacity=".32" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#dots)" />
      {curves.map((points, i) => (
        <polyline
          key={i}
          points={points}
          fill="none"
          stroke="url(#wave)"
          strokeWidth={i === 23 ? 2 : 0.85}
          opacity={i === 23 ? 1 : 0.24 + i * 0.012}
        />
      ))}
      {[182, 306, 415, 527, 632, 702].map((x, i) => {
        const y = height(x, 23 / 36);
        return (
          <g key={x}>
            <path d={'M' + x + ' ' + y + 'V260'} stroke="#75fcdc" opacity=".4" strokeDasharray="3 4" />
            <circle cx={x} cy={y} r={i % 2 ? 11 : 7} fill="#55ffd4" opacity=".2" />
            <circle cx={x} cy={y} r={i % 2 ? 4 : 2.7} fill="#bdffed" />
          </g>
        );
      })}
    </svg>
  );
});
