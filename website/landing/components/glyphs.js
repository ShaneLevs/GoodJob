/**
 * 线性图标（24×24，stroke 1.6）。只收落地页用到的几个，避免引入图标库。
 */
export const GLYPHS = {
  dot: [{ tag: 'circle', attrs: { cx: 12, cy: 12, r: 2.4 } }],
  arrow: [
    { tag: 'path', attrs: { d: 'M5 12h13' } },
    { tag: 'path', attrs: { d: 'm12.5 6 6 6-6 6' } },
  ],
  download: [
    { tag: 'path', attrs: { d: 'M12 3v11' } },
    { tag: 'path', attrs: { d: 'm7.5 10 4.5 4.5L16.5 10' } },
    { tag: 'path', attrs: { d: 'M4 17.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1.5' } },
  ],
  book: [
    { tag: 'path', attrs: { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21z' } },
    { tag: 'path', attrs: { d: 'M8 7h8M8 11h6' } },
  ],
  github: [
    { tag: 'path', attrs: { d: 'M9 19c-4.3 1.3-4.3-2.2-6-2.7' } },
    { tag: 'path', attrs: { d: 'M15 21v-3.4a3 3 0 0 0-.8-2.3c2.7-.3 5.5-1.3 5.5-6a4.7 4.7 0 0 0-1.3-3.2 4.4 4.4 0 0 0-.1-3.3s-1.1-.3-3.5 1.3a12 12 0 0 0-6.4 0C6.2 2.5 5.1 2.8 5.1 2.8a4.4 4.4 0 0 0-.1 3.3 4.7 4.7 0 0 0-1.3 3.3c0 4.6 2.8 5.6 5.5 5.9a3 3 0 0 0-.8 2.3V21' } },
  ],
  check: [{ tag: 'path', attrs: { d: 'm4.5 12.5 5 5 10-11' } }],
  close: [
    { tag: 'path', attrs: { d: 'M6 6l12 12' } },
    { tag: 'path', attrs: { d: 'M18 6 6 18' } },
  ],
  shield: [
    { tag: 'path', attrs: { d: 'M12 3 5 6v5.5c0 4.4 3 7.8 7 9.5 4-1.7 7-5.1 7-9.5V6z' } },
    { tag: 'path', attrs: { d: 'm9 12 2 2 4-4.5' } },
  ],
  spark: [
    { tag: 'path', attrs: { d: 'M12 3.5 13.8 9l5.7 1.5-5.7 1.5L12 17.5 10.2 12 4.5 10.5 10.2 9z' } },
  ],
  terminal: [
    { tag: 'path', attrs: { d: 'm5 7 4.5 4.5L5 16' } },
    { tag: 'path', attrs: { d: 'M12 16h7' } },
  ],
  browser: [
    { tag: 'rect', attrs: { x: 3, y: 4.5, width: 18, height: 15, rx: 2.5 } },
    { tag: 'path', attrs: { d: 'M3 9h18' } },
    { tag: 'circle', attrs: { cx: 6.2, cy: 6.8, r: 0.7 } },
  ],
  lock: [
    { tag: 'rect', attrs: { x: 4.5, y: 10, width: 15, height: 10.5, rx: 2.5 } },
    { tag: 'path', attrs: { d: 'M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10' } },
  ],
}
