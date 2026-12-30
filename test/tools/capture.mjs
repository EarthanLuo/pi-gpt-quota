// Rasterize only the selected Pi terminal cells. Never save the session or the raw ANSI stream.
import assert from "node:assert/strict";
import { join } from "node:path";
import { createRequire } from "node:module";

export function screen(term) {
	const buffer = term.buffer.active;
	return Array.from({ length: term.rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true).trim() ?? "");
}

export function capture(term, first, last = first) {
	const lines = screen(term);
	const start = lines.findLastIndex(row => first.test(row));
	const end = lines.findIndex((row, i) => i >= start && last.test(row));
	assert.ok(start >= 0 && end >= start && end - start < 20, "Invalid screenshot bounds");
	process.env.DISABLE_SYSTEM_FONTS_LOAD = "1";
	const { GlobalFonts, createCanvas } = createRequire(import.meta.url)("@napi-rs/canvas");
	for (const [name, file] of [["Mono", "consola.ttf"], ["CJK", "msyh.ttc"], ["Symbol", "seguisym.ttf"]]) {
		assert.ok(GlobalFonts.registerFromPath(join(process.env.SystemRoot, "Fonts", file), name));
	}
	const canvas = createCanvas((term.cols * 10 + 32) * 2, ((end - start + 1) * 26 + 28) * 2);
	const g = canvas.getContext("2d");
	g.fillStyle = "#16191f";
	g.fillRect(0, 0, canvas.width, canvas.height);
	g.scale(2, 2);
	for (let i = start; i <= end; i++) {
		const line = term.buffer.active.getLine(term.buffer.active.viewportY + i);
		assert.ok(!/[\\@\x00-\x1f]|[a-z]:[\\/]|fixture|dummy|synthetic|eyJ|Bearer|auth\.json/i.test(line.translateToString()));
		for (let j = 0; j < term.cols; j++) {
			const c = line.getCell(j), text = c.getChars();
			if (!text || !c.getWidth() || c.isInvisible()) continue;
			const family = /[\u3000-\uffff]/u.test(text) ? "CJK" : /[↻↑↓→›─]/u.test(text) ? "Symbol" : "Mono";
			g.font = `${c.isBold() ? "bold " : ""}16px ${family}`;
			g.fillStyle = c.isFgRGB() ? `#${c.getFgColor().toString(16).padStart(6, "0")}` : "#e0e5ec";
			g.fillText(text, 16 + j * 10, 32 + (i - start) * 26, c.getWidth() * 10);
		}
	}
	return canvas.toBuffer("image/png");
}
