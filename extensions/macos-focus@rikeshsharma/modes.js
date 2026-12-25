// SPDX-License-Identifier: GPL-2.0-or-later
// The Focus modes and their hours, shared by the shell and the settings window.
export const MODES = [
    {id: 'dnd', name: 'Do Not Disturb', icon: 'macos-focus-dnd-symbolic'},
    {id: 'work', name: 'Work', icon: 'macos-focus-work-symbolic'},
    {id: 'sleep', name: 'Sleep', icon: 'macos-focus-sleep-symbolic'},
];

// minute: since midnight; day: 1 Monday … 7 Sunday. Hours past midnight belong to
// the day they started on, so a weekday night ends on Saturday morning.
export function inHours({from, to, weekdays}, minute, day) {
    const works = d => !weekdays || d <= 5;
    const yesterday = day === 1 ? 7 : day - 1;
    if (from === to)
        return false;
    if (from < to)
        return minute >= from && minute < to && works(day);
    return minute >= from && works(day) || minute < to && works(yesterday);
}

export function clockTime(minute) {
    const pad = n => String(n).padStart(2, '0');
    return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}
