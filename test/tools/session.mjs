// Loaded only by the isolated ConPTY runner, before the extension under test.
export default function fixture(pi) {
	const { log, now } = globalThis.quotaFixture;
	const realTime = Date.now;
	const monotonic = performance.now.bind(performance);
	const start = realTime();
	let elapsed = 0;
	pi.on("session_start", (event, ctx) => {
		const commands = pi.getCommands().filter(c => c.source === "extension").map(c => c.name).sort();
		if (ctx.mode !== "tui" || commands.join() !== "advance-fixture,quota") log("invalid");
		log(event.reason);
		if (event.reason === "startup" || event.reason === "reload") delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = "1";
		// Never rewind the host's frame clock across runtime replacement.
		if (event.reason === "startup") {
			Date.now = () => now + realTime() - start + elapsed;
			performance.now = () => monotonic() + elapsed;
		}
	});
	pi.on("input", () => { log("invalid"); return { action: "handled" }; });
	pi.on("session_shutdown", event => {
		process.env.PI_OFFLINE = "1";
		log(`shutdown-${event.reason}`);
	});
	pi.registerCommand("advance-fixture", { handler: async () => {
		elapsed = 70_000;
		pi.events.emit("pi-gpt-accounts:changed", undefined); // Unobserved legacy signal, not a companion plugin.
		log("advanced");
	} });
}
