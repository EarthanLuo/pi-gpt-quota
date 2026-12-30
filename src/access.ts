import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const child = () => process.env.PI_SUBAGENT_CHILD === "1";
export const interactive = (ctx: ExtensionContext) => !child() && ctx.mode === "tui" && ctx.hasUI;
export const online = () => !child() && !/^(1|true|yes|on)$/i.test(process.env.PI_OFFLINE?.trim() ?? "");
