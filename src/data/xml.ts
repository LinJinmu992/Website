export const xml = (text: string) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const documentXml = (body: string) => new Response('<?xml version="1.0" encoding="UTF-8"?>' + body, {
	headers: { 'Content-Type': 'application/xml; charset=utf-8' },
});
