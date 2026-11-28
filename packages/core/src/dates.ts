const DAY = 864e5;

export const toDate = (s: string) => new Date(s + 'T00:00:00Z');
export const isoDate = (t: number | Date) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => isoDate(toDate(s).getTime() + n * DAY);
/** The Monday of the week that contains this date. */
export const mondayOf = (s: string) => addDays(s, -((toDate(s).getUTCDay() + 6) % 7));
export const maxDate = (a: string, b: string) => (a > b ? a : b);
export const minDate = (a: string, b: string) => (a < b ? a : b);
export const todayIso = () => isoDate(Date.now());
