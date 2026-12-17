// Accessibility audit with axe-core: node tests/e2e/a11y.cjs [baseUrl]
const { chromium } = require("playwright");
const axe = require("axe-core");
const base = process.argv[2] || "http://localhost:3000";
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, bypassCSP: true });
  let failed = 0;
  const audit = async (path) => {
    await page.goto(base + path); await page.waitForTimeout(700);
    await page.addScriptTag({ content: axe.source });
    const r = await page.evaluate(() => axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] }));
    for (const v of r.violations) { failed++; console.log(`✗ ${path} [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}) e.g. ${v.nodes[0].target}`); }
    if (!r.violations.length) console.log(`✓ ${path}`);
  };
  await audit("/"); await audit("/register");
  await page.goto(base + "/register");
  await page.getByLabel("What should we call you?").fill("A11y");
  await page.getByLabel("Email").fill(`a11y-${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("a long enough password");
  await page.getByRole("button", { name: "Create free account" }).click();
  await page.getByRole("button", { name: "Skip setup" }).click();
  await page.waitForURL(base + "/");
  await page.evaluate(() => fetch("/api/habits", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "ownit" }, body: JSON.stringify({ name: "Walk", schedule: { scheduleType: "daily" } }) }));
  for (const p of ["/", "/habits", "/habits/new", "/progress", "/review", "/goals", "/journal", "/settings"]) await audit(p);
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
