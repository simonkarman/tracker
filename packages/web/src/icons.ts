const SV = (p: string) => `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

export const IC: Record<string, string> = {
  car: SV('<path d="M2.5 11V8.3L4 5.2c.2-.4.6-.7 1.1-.7h5.8c.5 0 .9.3 1.1.7l1.5 3.1V11z"/><path d="M4 11v1.5M12 11v1.5M2.8 8.2h10.4"/>'),
  desk: SV('<rect x="2" y="2.5" width="12" height="8.5" rx="1.2"/><path d="M6 13.5h4M8 11v2.5"/>'),
  clock: SV('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>'),
  in: SV('<path d="M13 8H4M7 5 4 8l3 3"/>'),
  out: SV('<path d="M3 8h9M9 5l3 3-3 3"/>'),
  chev: SV('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  plus: SV('<path d="M8 3v10M3 8h10"/>'),
  x: SV('<path d="M4 4l8 8M12 4l-8 8"/>'),
  play: SV('<path d="M5 3.5v9l7-4.5z" fill="currentColor"/>'),
  ordered: SV('<path d="M7 4h7M7 8h7M7 12h7"/><path d="M2.5 3.3h1v2.4M2.4 7.4h1.6l-1.6 2.3h1.6" stroke-width="1.1"/>'),
  warn: SV('<path d="M8 2.5 14 13H2z"/><path d="M8 7v2.5M8 11.3v.2"/>'),
  gear: SV('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
  menu: SV('<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>'),
  restore: SV('<path d="M3 8a5 5 0 1 0 1.5-3.5L3 6"/><path d="M3 2.5V6h3.5"/>'),
  sun: SV('<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>'),
  moon: SV('<path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z"/>'),
  done: SV('<circle cx="8" cy="8" r="6.3"/><path d="M5.3 8.2l1.8 1.8 3.6-3.8"/>'),
  doing: SV('<circle cx="8" cy="8" r="6.3"/><path d="M8 1.7a6.3 6.3 0 0 1 0 12.6z" fill="currentColor" stroke="none"/>'),
  ready: SV('<circle cx="8" cy="8" r="6.3" stroke-width="2"/>'),
  wait: SV('<circle cx="8" cy="8" r="6.3" stroke-dasharray="2.4 2.2"/>'),
};
