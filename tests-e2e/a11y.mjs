import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
const BASE = process.env.BASE_URL || "http://127.0.0.1:5180";
const b = await chromium.launch();
let failed = 0;
for (const [w, h, tab, theme] of [[1440, 1000, null], [390, 844, null], [1440, 1000, "underwrite"], [1440, 1000, "market"], [1440, 1000, "portfolio"], [1440, 1000, null, "light"], [390, 844, null, "light"], [1440, 1000, "underwrite", "light"], [1440, 1000, "market", "light"]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, reducedMotion: "reduce" });
  if (theme) await ctx.addInitScript(() => localStorage.setItem("tripwire.theme", "light"));
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/${tab ?? "insure"}`);
  if (!tab) await p.locator("[data-testid=live-price]:visible", { hasText: "$" }).first().waitFor({ timeout: 30000 }).catch(() => p.locator("#insure-form").waitFor());
  await p.waitForTimeout(1500);
  const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const v = r.violations.map((x) => `${x.id} (${x.nodes.length}): ${x.nodes[0]?.target} ${x.nodes[0]?.failureSummary?.split("\n")[1] ?? ""}`);
  console.log(`${w}px ${tab ?? "home"}${theme ? " (light)" : ""}: ${v.length ? v.join(" | ") : "0 violations"}`);
  failed += v.length;
}
await b.close();
process.exitCode = failed ? 1 : 0;
