// Static curves keep the background independent of the screen refresh rate.
export function LaunchpadWave() {
  return (
    <svg className="cf-ribbon" viewBox="0 0 1440 320" preserveAspectRatio="none" fill="none" aria-hidden="true">
      {Array.from({ length: 38 }, (_, i) => (
        <path
          key={i}
          d={`M-5 ${60 + i * 3.6} C190 ${46 + i * 7} 260 ${365 - i * 5} 660 230 S1110 ${-70 + i * 10} 1445 ${180 - i * 2.9}`}
          stroke="currentColor"
          strokeWidth=".9"
          opacity={0.12 + i * 0.003}
        />
      ))}
    </svg>
  );
}
