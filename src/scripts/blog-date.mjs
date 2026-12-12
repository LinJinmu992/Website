export const blogTimeZone = 'Asia/Hong_Kong';

// Swedish short dates use the YYYY-MM-DD format required by date inputs.
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: blogTimeZone });
export const blogDate = (date = new Date()) => calendar.format(date);
