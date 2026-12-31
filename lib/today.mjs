// Pi does not tell the model what day it is, so relative dates ("yesterday's
// mail") were resolved against a guess. The date goes in without the time, so the
// prompt, and the provider cache with it, holds all day.
const pad = (n) => String(n).padStart(2, "0");

export default function today(pi, { now = () => new Date() } = {}) {
	pi.on("before_agent_start", (event) => {
		const date = now();
		const spoken = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
		const iso = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
		event.systemPromptOptions.sections.current_date = `Today is ${spoken} (${iso}).`;
	});
}
