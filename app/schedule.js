/** "17:05,23:05" -> [[17, 5], [23, 5]] */
export function parseTimes(value) {
    return value.split(',').map((part) => {
        const match = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$/.exec(part);
        if (!match) throw new Error(`CHECK_TIMES invalide : "${part}" (format attendu HH:MM,HH:MM)`);
        return [Number(match[1]), Number(match[2])];
    });
}

/** Next occurrence strictly after `now`, in the process time zone (TZ). */
export function nextRun(times, now = new Date()) {
    const candidates = [0, 1].flatMap((dayOffset) => times.map(([hours, mins]) => {
        const date = new Date(now);
        date.setDate(date.getDate() + dayOffset);
        date.setHours(hours, mins, 0, 0);
        return date;
    }));
    return new Date(Math.min(...candidates.filter((date) => date > now)));
}
