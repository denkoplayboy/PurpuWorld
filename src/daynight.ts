// Время суток игрока. Ночь — с 17:00 до 7:00 по его часовому поясу.
// Закат 16:30–17:00 (перед ним «золотой час» с 15:30), рассвет 7:00–7:30 (тёплый свет держится до 8:30).
export const TIMEZONES = { pupu: 'Asia/Tashkent', denko: 'Asia/Jerusalem' } as const;

export function hourIn(timeZone: string | undefined, date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') + get('minute') / 60 + get('second') / 3600;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface Sky {
  day: number; // 1 — день, 0 — ночь
  gold: number; // 0..1 — тёплый закатный свет
}

export function skyAt(h: number): Sky {
  const evening = 1 - smooth(16.5, 17, h);
  const morning = smooth(7, 7.5, h);
  const day = h >= 12 ? evening : morning;
  const gold = h >= 12 ? smooth(15.5, 16.5, h) * (1 - smooth(17, 17.25, h)) : (1 - smooth(7.5, 8.5, h)) * smooth(6.75, 7, h);
  return { day, gold };
}
