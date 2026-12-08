'use strict';

function getKolkataTimestamp(dateInput = new Date()) {
    const now = dateInput instanceof Date ? dateInput : new Date(dateInput);
    try {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        }).formatToParts(now);

        const map = {};
        parts.forEach((p) => {
            map[p.type] = p.value;
        });
        return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} IST`;
    } catch {
        const istDate = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
        return istDate.toISOString().replace('T', ' ').substring(0, 19) + ' IST';
    }
}

module.exports = {
    getKolkataTimestamp
};
