import type { arrangementInfolet, stagedCourse } from './myInterface';

export const MIN_ICS_CALENDAR_ID = 120;
export const ICS_CALENDAR_SUPPORT_HINT = '仅支持 11 节制新学期（2025-2026 第 1 学期起）';

export const SECTION_TIMES_11 = [
    { start: '08:00', end: '08:45' },
    { start: '08:50', end: '09:35' },
    { start: '10:00', end: '10:45' },
    { start: '10:50', end: '11:35' },
    { start: '13:30', end: '14:15' },
    { start: '14:20', end: '15:05' },
    { start: '15:30', end: '16:15' },
    { start: '16:20', end: '17:05' },
    { start: '18:30', end: '19:15' },
    { start: '19:20', end: '20:05' },
    { start: '20:10', end: '20:55' }
] as const;

const TIME_ZONE = 'Asia/Shanghai';
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_MS = 24 * 60 * 60 * 1000;
const CRLF = '\r\n';
const utf8 = new TextEncoder();

export interface IcsOptions {
    calendarId: number | undefined;
    firstWeekMonday: string;
    reminderMinutes?: number;
    calendarName?: string;
    now?: Date;
}

export interface IcsEvent {
    uid: string;
    dtstart: string;
    dtend: string;
    rrule?: string;
    exdates: string[];
    summary: string;
    location: string;
    description: string;
}

interface ArrangementGroup {
    start: number;
    end: number;
    room: string;
    weeksByDay: Map<number, Set<number>>;
    teachers: Set<string>;
}

export function supportsIcsExport(calendarId: number | undefined): calendarId is number {
    return calendarId !== undefined && calendarId >= MIN_ICS_CALENDAR_ID;
}

function parseCalendarDate(dateStr: string): Date | undefined {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;

    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.toISOString().slice(0, 10) === dateStr) return date;
}

function addCalendarDays(date: Date, days: number): Date {
    return new Date(date.getTime() + days * DAY_MS);
}

export function alignToMonday(dateStr: string): string {
    const date = parseCalendarDate(dateStr);
    if (!date) return '';

    const daysSinceMonday = (date.getUTCDay() + 6) % 7;
    return addCalendarDays(date, -daysSinceMonday).toISOString().slice(0, 10);
}

// 传入钟点时，只使用 UTC 日期部分，拼接上海本地上课时间。
export function formatIcsDateTime(date: Date, time?: string): string {
    const iso = date.toISOString();
    if (time !== undefined) {
        return `${iso.slice(0, 10).replace(/-/g, '')}T${time.replace(':', '')}00`;
    }
    return iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

export function escapeIcsText(value: string): string {
    return value.replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r\n|\r|\n/g, '\\n');
}

export function foldIcsLine(line: string): string {
    let folded = '';
    let byteCount = 0;

    for (const char of line) {
        const charBytes = utf8.encode(char).length;
        if (byteCount + charBytes > 75) {
            folded += `${CRLF} `;
            byteCount = 1;
        }
        folded += char;
        byteCount += charBytes;
    }

    return folded;
}

export function buildRecurrenceRule(
    weeksByDay: ReadonlyMap<number, ReadonlySet<number>>,
    firstWeekMonday: Date,
    startTime: string
): { firstDate: Date; rrule?: string; exdates: string[] } {
    const days = [...weeksByDay.keys()].sort((a, b) => a - b);
    const occurrences = new Set<number>();
    for (const day of days) {
        for (const week of weeksByDay.get(day) ?? []) {
            occurrences.add((week - 1) * 7 + day - 1);
        }
    }

    const offsets = [...occurrences].sort((a, b) => a - b);
    const firstOffset = offsets[0];
    const lastOffset = offsets[offsets.length - 1];
    if (firstOffset === undefined || lastOffset === undefined) {
        throw new RangeError('缺少有效排课日期');
    }

    const firstDate = addCalendarDays(firstWeekMonday, firstOffset);
    const exdates: string[] = [];
    if (offsets.length === 1) return { firstDate, exdates };

    // 用从第 1 周周一起算的天数比较日期，周索引从 0 开始。
    const firstWeek = Math.floor(firstOffset / 7);
    const lastWeek = Math.floor(lastOffset / 7);
    const interval = firstWeek < lastWeek &&
        offsets.every(offset => (Math.floor(offset / 7) - firstWeek) % 2 === 0) ? 2 : 1;
    let count = 0;

    for (let week = firstWeek; week <= lastWeek; week += interval) {
        for (const day of days) {
            const offset = week * 7 + day - 1;
            if (offset < firstOffset || offset > lastOffset) continue;

            count++;
            if (!occurrences.has(offset)) {
                exdates.push(formatIcsDateTime(addCalendarDays(firstWeekMonday, offset), startTime));
            }
        }
    }

    const byday = days.map(day => WEEKDAYS[day - 1]).join(',');
    const rrule = `FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${byday};WKST=MO;COUNT=${count}`;
    return { firstDate, rrule, exdates };
}

function groupArrangements(arrangements: readonly arrangementInfolet[]) {
    const groups = new Map<string, ArrangementGroup>();

    for (const arr of arrangements) {
        const { occupyDay: day, occupyTime, occupyWeek } = arr;
        if (!day || day < 1 || day > WEEKDAYS.length) continue;
        if (!occupyTime?.length || !occupyWeek?.length) continue;

        const start = Math.min(...occupyTime);
        const end = Math.max(...occupyTime);
        if (start < 1 || end > SECTION_TIMES_11.length) continue;

        const weeks = occupyWeek.filter(week => week > 0);
        if (weeks.length === 0) continue;

        const room = (arr.occupyRoom ?? '').trim();
        const key = `${start}-${end}-${room}`;
        let group = groups.get(key);
        if (!group) {
            group = { start, end, room, weeksByDay: new Map(), teachers: new Set() };
            groups.set(key, group);
        }

        const dayWeeks = group.weeksByDay.get(day) ?? new Set<number>();
        for (const week of weeks) dayWeeks.add(week);
        group.weeksByDay.set(day, dayWeeks);

        for (const item of (arr.teacherAndCode ?? '').split(',')) {
            const original = item.trim();
            if (!original) continue;
            const name = original.replace(/\([^)]*\)|（[^）]*）/g, '').trim();
            group.teachers.add(name || original);
        }
    }

    return [...groups.values()].sort((a, b) => a.start - b.start || a.end - b.end || a.room.localeCompare(b.room));
}

export function codesToIcsEvents(codes: readonly string[], rawList: readonly stagedCourse[], options: IcsOptions) {
    const { calendarId } = options;
    if (!supportsIcsExport(calendarId)) throw new RangeError(ICS_CALENDAR_SUPPORT_HINT);

    const firstWeekMonday = parseCalendarDate(options.firstWeekMonday);
    if (firstWeekMonday?.getUTCDay() !== 1) throw new RangeError('请选择有效的第 1 周周一日期');

    const events: IcsEvent[] = [];
    const skippedCourses = new Set<string>();

    for (const code of new Set(codes)) {
        const course = rawList.find(item => item.courseCode === code.slice(0, -2));
        const targetClass = course?.courseDetail.find(detail => detail.code === code);
        if (!course || !targetClass) {
            skippedCourses.add(course?.courseNameReserved || code);
            continue;
        }

        const groups = groupArrangements(targetClass.arrangementInfo ?? []);
        if (groups.length === 0) {
            skippedCourses.add(course.courseNameReserved);
            continue;
        }

        const campus = (targetClass.campus ?? '').trim();
        const fallbackTeachers = new Set((targetClass.teachers ?? [])
            .map(teacher => teacher.teacherName.trim() || teacher.teacherCode.trim())
            .filter(Boolean));
        groups.forEach((group, groupIndex) => {
            const startTime = SECTION_TIMES_11[group.start - 1].start;
            const endTime = SECTION_TIMES_11[group.end - 1].end;
            const { firstDate, rrule, exdates } = buildRecurrenceRule(group.weeksByDay, firstWeekMonday, startTime);
            const teachers = group.teachers.size > 0 ? group.teachers : fallbackTeachers;

            events.push({
                uid: `tjxk-${calendarId}-${code}-${groupIndex}@tongji-course-scheduler`,
                dtstart: formatIcsDateTime(firstDate, startTime),
                dtend: formatIcsDateTime(firstDate, endTime),
                rrule,
                exdates,
                summary: course.courseNameReserved,
                location: [campus, group.room].filter(Boolean).join(' '),
                description: `课号：${code}\n教师：${[...teachers].join('、')}\n学分：${course.credit}`
            });
        });
    }

    return { events, skippedCourses: [...skippedCourses] };
}

export function eventsToICS(
    events: readonly IcsEvent[],
    { calendarName, reminderMinutes = 5, now = new Date() }: Pick<IcsOptions, 'calendarName' | 'reminderMinutes' | 'now'> = {}
): string {
    const calName = ['同济排课助手-课程表', calendarName?.trim()].filter(Boolean).join('-');
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Tongji Course Scheduler//xkFrontendts//CN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:${escapeIcsText(calName)}`,
        `X-WR-TIMEZONE:${TIME_ZONE}`,
        'BEGIN:VTIMEZONE',
        `TZID:${TIME_ZONE}`,
        'BEGIN:STANDARD',
        'TZOFFSETFROM:+0800',
        'TZOFFSETTO:+0800',
        'DTSTART:19700101T000000',
        'TZNAME:CST',
        'END:STANDARD',
        'END:VTIMEZONE'
    ];

    const timestamp = formatIcsDateTime(now);
    const hasReminder = reminderMinutes > 0;
    for (const event of events) {
        lines.push(
            'BEGIN:VEVENT',
            `UID:${escapeIcsText(event.uid)}`,
            `DTSTAMP:${timestamp}`,
            `DTSTART;TZID=${TIME_ZONE}:${event.dtstart}`,
            `DTEND;TZID=${TIME_ZONE}:${event.dtend}`
        );
        if (event.rrule) lines.push(`RRULE:${event.rrule}`);
        for (const exdate of event.exdates) lines.push(`EXDATE;TZID=${TIME_ZONE}:${exdate}`);
        lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
        if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
        lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);

        if (hasReminder) {
            lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:上课提醒',
                `TRIGGER:-PT${reminderMinutes}M`, 'END:VALARM');
        }
        lines.push('END:VEVENT');
    }

    lines.push('END:VCALENDAR');
    return lines.map(foldIcsLine).join(CRLF) + CRLF;
}

export function generateICS(codes: readonly string[], rawList: readonly stagedCourse[], options: IcsOptions) {
    const { events, skippedCourses } = codesToIcsEvents(codes, rawList, options);
    return { events, skippedCourses, icsContent: eventsToICS(events, options) };
}

export function downloadICS(icsContent: string) {
    const shanghaiNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const timestamp = formatIcsDateTime(shanghaiNow).slice(0, -1).replace('T', '_');
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `同济排课助手-课程表-${timestamp}.ics`;
    link.href = url;

    try {
        document.body.append(link);
        link.click();
    } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}
