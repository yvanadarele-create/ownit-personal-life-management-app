// End-to-end smoke test against a running server: node tests/e2e/smoke.cjs [baseUrl] [screenshotDir]
const { chromium } = require("playwright");
const base = process.argv[2] || "http://localhost:3000";
const shots = process.argv[3] || null;
const email = `e2e-${Date.now()}@example.com`;
const step = (m) => console.log("✓", m);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "Africa/Lagos" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/401|402|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  const snap = async (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: false });

  await page.goto(base);
  await page.getByRole("heading", { name: /president of yourself/i }).waitFor();
  await snap("01-landing-mobile");
  step("landing");

  await page.getByRole("link", { name: "Start free" }).click();
  await page.getByLabel("What should we call you?").fill("Amara");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long enough password");
  await page.getByRole("button", { name: "Create free account" }).click();
  await page.getByRole("heading", { name: /This is yours to own/ }).waitFor();
  step("registered → onboarding");

  await page.getByRole("button", { name: "Let's begin" }).click();
  await page.getByLabel("Your main personal goals").fill("Get stronger and read more");
  await page.getByLabel("One goal to track (optional)").fill("Improve physical fitness");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Physical" }).click();
  await page.getByRole("button", { name: "Mental" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Exercise/ }).click();
  await page.getByRole("button", { name: /Read 20 pages/ }).click();
  await page.getByLabel("Your own habit").fill("Drink 2L of water");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await snap("02-onboarding-habits");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Morning" }).click();
  await page.getByLabel("Daily reminder time (optional)").fill("07:30");
  await page.getByRole("button", { name: "Open my dashboard" }).click();
  await page.getByRole("heading", { name: /Amara/ }).waitFor();
  step("onboarding → personalised dashboard");

  const ring = page.getByRole("img", { name: /of 3 habits done today/ });
  await ring.waitFor();
  await page.getByRole("button", { name: "Mark Read 20 pages as done" }).click();
  await page.getByRole("img", { name: "1 of 3 habits done today" }).waitFor();
  await page.getByRole("status").filter({ hasText: "First step" }).waitFor();
  await snap("03-today-mobile");
  step("one-tap completion updates the ring + milestone toast");

  await page.getByRole("button", { name: "Mark Drink 2L of water as done" }).click();
  await page.getByRole("button", { name: "Mark Exercise as done" }).click();
  await page.getByRole("img", { name: "3 of 3 habits done today" }).waitFor();
  await page.waitForTimeout(800);
  await snap("04-today-owned");
  step("all done → crown filled");

  await page.goto(`${base}/habits/new`);
  await page.getByLabel("Habit", { exact: true }).fill("Gym");
  await page.getByRole("button", { name: "Specific days" }).click();
  await page.getByRole("button", { name: "Sat" }).click();
  await page.getByRole("button", { name: "Create habit" }).click();
  await page.getByRole("heading", { name: /Amara/ }).waitFor();
  step("create habit with specific days");

  await page.goto(`${base}/habits`);
  await page.getByRole("link", { name: /Gym/ }).click();
  await page.getByRole("button", { name: "Pause habit" }).click();
  await page.getByRole("button", { name: "Resume habit" }).waitFor();
  await page.getByRole("button", { name: "Resume habit" }).click();
  await page.getByRole("button", { name: "Pause habit" }).waitFor();
  step("habit detail pause/resume");

  await page.goto(`${base}/progress`);
  await page.getByText("commitments kept").first().waitFor();
  await snap("05-progress-mobile");
  await page.getByRole("button", { name: /Year/ }).click();
  await page.getByText(/part of OWNIT Premium/).waitFor();
  step("progress; year view gated on free plan");

  await page.goto(`${base}/journal`);
  await page.getByRole("button", { name: "Good" }).click();
  await page.getByLabel("Thoughts").fill("First day. Felt good to finish everything.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.getByText("First day. Felt good").nth(0).waitFor();
  step("journal entry");

  await page.goto(`${base}/goals`);
  await page.getByRole("heading", { name: "Improve physical fitness" }).waitFor();
  step("goal from onboarding with linked habits");

  await page.goto(`${base}/settings`);
  await page.getByText("Premium isn't open for purchase yet").waitFor();
  await snap("06-settings-plan");
  step("billing honestly unavailable without provider keys");

  await page.goto(`${base}/review`);
  await page.getByRole("heading", { name: "Weekly review" }).waitFor();
  step("weekly review");

  // Desktop layout
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto(base);
  await page.getByRole("heading", { name: /Amara/ }).waitFor();
  await page.waitForTimeout(800);
  await snap("07-today-desktop");
  await page.goto(`${base}/progress`);
  await page.getByText("commitments kept").first().waitFor();
  await snap("08-progress-desktop");
  step("desktop layout");

  if (errors.length) { console.error("Browser errors:", errors); process.exit(1); }
  await browser.close();
  console.log("E2E OK");
})().catch((e) => { console.error(e); process.exit(1); });
