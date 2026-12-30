// Plain text in host tests; actual ANSI widths are exercised by the separate Pi CLI check.
export const getCapabilities = () => ({ hyperlinks: false });
export const hyperlink = text => text;
export const visibleWidth = text => [...text].reduce((sum, c) => sum + (c.codePointAt(0) >= 0x3000 ? 2 : 1), 0);
export function truncateToWidth(text, width) {
	while (visibleWidth(text) > width && text.length) text = text.slice(0, -1);
	return text;
}
export function wrapTextWithAnsi(text, width) {
	const lines = [];
	while (text) {
		const head = truncateToWidth(text, width) || text[0];
		lines.push(head);
		text = text.slice(head.length);
	}
	return lines;
}
