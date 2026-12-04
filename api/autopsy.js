// Vercel serverless function: POST /api/autopsy
// Uses Claude (ANTHROPIC_API_KEY) or OpenAI (OPENAI_API_KEY) if configured; otherwise local rules.
import { diagnoseLocal, KB } from "../public/js/diagnose.js";

const SYSTEM = `You are "Frankenstein Serial Autopsy", an embedded-systems debugging expert.
You receive a structured anomaly report from a UART binary protocol analyzer.
Respond ONLY with JSON: {"what": string, "why": string[], "fix": string}
- what: one or two sentences, what broke.
- why: 2-5 root causes ranked by likelihood, at physical/protocol level (baud error, noise, ISR, buffer, blocking code).
- fix: a unified-diff style patch (lines starting with - / +) for the user's C/C++/MicroPython firmware. If firmware was provided, patch THAT code.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const ctx = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const grounding = KB[ctx.anomaly?.kind];
  const user = JSON.stringify({ report: ctx, knownCauses: grounding?.why }, null, 1).slice(0, 12000);
  try {
    let text;
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 1200, system: SYSTEM, messages: [{ role: "user", content: user }] }),
      });
      const j = await r.json();
      text = j.content?.[0]?.text;
    } else if (process.env.OPENAI_API_KEY) {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", response_format: { type: "json_object" }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }] }),
      });
      const j = await r.json();
      text = j.choices?.[0]?.message?.content;
    }
    if (text) {
      const m = text.match(/\{[\s\S]*\}/);
      const d = JSON.parse(m ? m[0] : text);
      if (d.what && Array.isArray(d.why) && d.fix) return res.status(200).json({ source: "llm", ...d });
    }
  } catch (e) { console.error("LLM failed, falling back:", e.message); }
  return res.status(200).json(diagnoseLocal(ctx));
}
