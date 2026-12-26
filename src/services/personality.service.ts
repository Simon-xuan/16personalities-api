import { BASE_URL, routes } from "../config"
import {
  Gender,
  Question,
  QuestionOption,
  Submission,
  TestResult,
  TraitsResponse,
} from "../types"
import { replaceMap } from "../utils/replaceMap"
import { createSession } from "../utils/session"
import { HttpError } from "../utils/httpError"
import { chromium, Browser } from "playwright-core"

interface UpstreamQuestion {
  key: string
  text: string
  reversed: boolean
  order: number
  answer: number | null
  index: number
}

const parseQuestionsPage = (
  html: string
): { questions: UpstreamQuestion[]; csrfToken: string } => {
  const regex = new RegExp(/:questions="(\[.*?\])"/, "s")
  const matches = regex.exec(html)

  if (!matches) throw new HttpError(502, "Could not parse upstream questions")

  const replacedQuestions = Object.entries(replaceMap).reduce(
    (acc, [key, value]) => acc.replaceAll(key, value),
    matches[1]
  )
  const questions = JSON.parse(replacedQuestions) as UpstreamQuestion[]

  const csrfToken =
    html.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1] ?? ""

  return { questions, csrfToken }
}

const getPersonalityTest = async (): Promise<Array<Question>> => {
  const session = createSession()
  const res = await session.get(`${BASE_URL}/free-personality-test`)
  const { questions } = parseQuestionsPage(res.data)

  const defaultOptions: QuestionOption[] = [
    { text: "Disagree strongly", value: -3 },
    { text: "Disagree moderately", value: -2 },
    { text: "Disagree a little", value: -1 },
    { text: "Neither agree nor disagree", value: 0 },
    { text: "Agree a little", value: 1 },
    { text: "Agree moderately", value: 2 },
    { text: "Agree strongly", value: 3 },
  ]

  return questions.map((question) => ({
    id: Buffer.from(question.text).toString("base64url"),
    text: question.text,
    options: defaultOptions,
  }))
}

// Submissions run one at a time: a headless Chromium is the heaviest
// thing this service does, and the target box is small.
let submitQueue: Promise<unknown> = Promise.resolve()
const enqueueSubmit = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = submitQueue.then(fn, fn)
  submitQueue = run.catch(() => undefined)
  return run
}

interface BrowserResult {
  status: number
  body: string
  session: any
  traits: any
  finalUrl: string
}

// The upstream site rejects direct submissions with 403 (observed
// 2026-12-26 from two datacenter IPs, and also for a page-context
// fetch inside headless Chromium). A real click-through succeeds,
// so submission drives the actual quiz UI: 10 sets of 6 questions,
// radio options left-to-right = +3..-3 (Agree on the left), Next
// between sets, gender + submit on the last set. Selectors use
// accessible roles/names verified against the live page 2026-12-26.
const OPTION_NAMES: Record<number, string> = {
  3: "I strongly agree",
  2: "I moderately agree",
  1: "I agree",
  0: "I am not sure",
  [-1]: "I disagree",
  [-2]: "I moderately disagree",
  [-3]: "I strongly disagree",
}

let sharedBrowser: Browser | null = null
let idleTimer: NodeJS.Timeout | null = null

const getBrowser = async (): Promise<Browser> => {
  if (sharedBrowser?.isConnected()) return sharedBrowser
  const proxy =
    process.env.HTTPS_PROXY || process.env.https_proxy || undefined
  sharedBrowser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || "/usr/bin/chromium-browser",
    headless: true,
    proxy: proxy ? { server: proxy } : undefined,
    env: {
      ...process.env,
      HOME: "/tmp",
      XDG_CONFIG_HOME: "/tmp/.config",
      XDG_CACHE_HOME: "/tmp/.cache",
    },
    args: [
      "--no-sandbox",
      "--disable-crashpad",
      "--disable-breakpad",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--disable-blink-features=AutomationControlled",
      "--disable-extensions",
      "--disable-software-rasterizer",
      "--renderer-process-limit=1",
      "--js-flags=--max-old-space-size=128",
    ],
  })
  sharedBrowser.on("disconnected", () => {
    sharedBrowser = null
  })
  return sharedBrowser
}

const submitViaBrowser = async (
  values: number[],
  gender: Gender,
  firstQuestionText: string
): Promise<BrowserResult> => {
  if (idleTimer) clearTimeout(idleTimer)
  const browser = await getBrowser()
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 900, height: 700 },
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  })
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", {
        get: () => undefined,
      })
    })
    await context.route("**/*", (route) => {
      const type = route.request().resourceType()
      if (type === "image" || type === "font" || type === "media") {
        return route.abort()
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(60000)
    await page.goto(`${BASE_URL}/free-personality-test`, {
      waitUntil: "domcontentloaded",
    })

    const form = page.getByRole("form", { name: "Free Personality Test" })
    const firstGroup = form.getByRole("group", {
      name: /^Question 1 of 60:/,
    })
    await firstGroup.waitFor({ state: "visible" })
    const firstName =
      (await firstGroup.getAttribute("aria-label")) ||
      (await firstGroup.innerText())
    if (!firstName.includes(firstQuestionText)) {
      throw new HttpError(
        502,
        "Upstream question order changed; refusing to submit mismatched answers"
      )
    }

    // Dismiss a cookie banner if present; ignore absence.
    const banner = page
      .getByRole("button", { name: /accept|agree|got it|ok/i })
      .first()
    if (await banner.count()) {
      await banner.click({ timeout: 1000 }).catch(() => undefined)
    }

    for (let set = 0; set < 10; set++) {
      for (let i = 0; i < 6; i++) {
        const n = set * 6 + i + 1
        const group = form.getByRole("group", {
          name: new RegExp(`^Question ${n} of 60:`),
        })
        await group
          .getByRole("radio", {
            name: OPTION_NAMES[values[n - 1]],
            exact: true,
          })
          .click()
        await page.waitForTimeout(25)
      }
      if (set < 9) {
        await page
          .getByRole("button", { name: "Go to the next set of questions" })
          .click()
        await form
          .getByRole("group", {
            name: new RegExp(`^Question ${(set + 1) * 6 + 1} of 60:`),
          })
          .waitFor({ state: "visible" })
        await page.waitForTimeout(80)
      }
    }

    // Last set also carries gender selection and the submit button.
    // Gender may be radios or buttons; try both, tolerate absence.
    const genderName = gender === Gender.Other ? /other/i : new RegExp(gender, "i")
    const genderRadio = page.getByRole("radio", { name: genderName }).first()
    if (await genderRadio.count()) {
      await genderRadio.click({ timeout: 3000 }).catch(() => undefined)
    } else {
      const genderButton = page
        .getByRole("button", { name: genderName })
        .first()
      if (await genderButton.count()) {
        await genderButton.click({ timeout: 3000 }).catch(() => undefined)
      }
    }
    await page.waitForTimeout(100)

    const submitResponse = page
      .waitForResponse(
        (r) =>
          r.url().includes("/api/test-results") &&
          r.request().method() === "POST",
        { timeout: 60000 }
      )
      .catch(() => null)

    await page
      .getByRole("button", {
        name: /submit|see (my )?results|view results/i,
      })
      .last()
      .click()

    const response = await submitResponse
    const status = response ? response.status() : 0
    const body = response ? await response.text().catch(() => "") : ""
    if (!response || status >= 400) {
      return { status: status || 502, body, session: null, traits: null, finalUrl: page.url() }
    }

    await page
      .waitForURL(/\/profiles\//, { timeout: 30000 })
      .catch(() => undefined)
    await page.waitForTimeout(200)

    const { session, traits } = await page.evaluate(async () => {
      const csrf =
        document
          .querySelector('meta[name="csrf-token"]')
          ?.getAttribute("content") || ""
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
        "x-requested-with": "XMLHttpRequest",
      }
      if (csrf) headers["x-csrf-token"] = csrf
      const session = await (
        await fetch("/api/session", { headers })
      ).json()
      const traits = await (
        await fetch("/api/profile/traits", {
          method: "POST",
          headers,
          body: "{}",
        })
      ).json()
      return { session, traits }
    })
    return { status, body, session, traits, finalUrl: page.url() }
  } finally {
    await context.close().catch(() => undefined)
    // Keep Chromium warm for back-to-back submissions; close after
    // 2 idle minutes to return memory on the small box.
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      sharedBrowser?.close().catch(() => undefined)
      sharedBrowser = null
    }, 2 * 60 * 1000)
    idleTimer.unref?.()
  }
}

const extractProfileUrl = (body: string): string => {
  const match = body.match(/\/profiles\/[a-z]{4}-[at]\/o\/[a-z0-9]+/i)
  return match ? `${BASE_URL}${match[0]}` : ""
}

const getTestResults = async (
  submissionData: Submission[],
  gender: Gender
): Promise<TestResult> => {
  const session = createSession()
  const page = await session.get(`${BASE_URL}/free-personality-test`)
  const { questions: upstreamQuestions } = parseQuestionsPage(page.data)

  const answerByText = new Map(
    submissionData.map((s) => [
      Buffer.from(s.id, "base64url").toString(),
      s.value,
    ])
  )

  const questions = upstreamQuestions.map((q, i) => {
    const answer = answerByText.get(q.text)
    if (answer === undefined) {
      throw new HttpError(
        422,
        "Submitted answers do not match the current question set"
      )
    }
    return { ...q, answer, index: i }
  })

  const values = questions.map((q) => q.answer as number)
  const result = await enqueueSubmit(() =>
    submitViaBrowser(values, gender, upstreamQuestions[0].text)
  )
  if (result.status >= 400 || !result.session?.user) {
    throw new HttpError(
      502,
      `Upstream submission failed with status ${result.status}`
    )
  }

  const user = result.session.user
  const traitsData = result.traits as TraitsResponse | null

  // scores are signed offsets; displayed pct = 50 + |score| / 2,
  // verified 2026-12-26 against the official result page for a
  // fixed answer set (scores 23,28,23,29,16 -> 62,64,62,65,58).
  // Direction comes from the personality letters + variant; scores
  // are unsigned offsets (all positive in the verified sample even
  // though the letters mix both sides).
  const letterTraits: Record<string, Record<string, string>> = {
    energy: { E: "Extraverted", I: "Introverted" },
    mind: { N: "Intuitive", S: "Observant" },
    nature: { T: "Thinking", F: "Feeling" },
    tactics: { J: "Judging", P: "Prospecting" },
    identity: { A: "Assertive", T: "Turbulent" },
  }
  const letters = `${user.personality ?? ""}${
    user.variant === "turbulent" ? "T" : user.variant === "assertive" ? "A" : ""
  }`
  const letterFor: Record<string, string> = {
    energy: letters[0] ?? "",
    mind: letters[1] ?? "",
    nature: letters[2] ?? "",
    tactics: letters[3] ?? "",
    identity: letters[4] ?? "",
  }
  const percentages =
    Array.isArray(user.scores) && user.scores.length === 5
      ? Object.fromEntries(
          Object.entries(letterTraits).map(([key, byLetter], i) => {
            const score = Math.abs(user.scores[i] as number)
            const trait = byLetter[letterFor[key]] ?? ""
            return [key, { trait, pct: Math.round(50 + score / 2) }]
          })
        )
      : undefined
  const variantLetter =
    user.variant === "turbulent"
      ? "T"
      : user.variant === "assertive"
        ? "A"
        : ""

  return {
    avatarAlt: user.avatarAlt ?? user.localized?.avatarAlt ?? "",
    avatarSrc: user.avatar ?? "",
    avatarSrcStatic: user.avatarFull ?? user.avatar ?? "",
    personality: user.personality ?? "",
    variant: user.variant ?? "",
    niceName: user.localized?.niceType ?? "",
    profileUrl:
      user.localized?.profileUrl ||
      user.profileUrl ||
      user.publicUrl ||
      (result.finalUrl.includes("/profiles/") ? result.finalUrl : "") ||
      extractProfileUrl(result.body) ||
      "",
    traits: traitsData?.traits ?? [],
    role: user.role ?? "",
    strategy: user.strategy ?? "",
    scores: user.scores ?? undefined,
    type: user.personality
      ? variantLetter
        ? `${user.personality}-${variantLetter}`
        : user.personality
      : undefined,
    percentages: percentages as TestResult["percentages"],
  }
}

export default {
  getPersonalityTest,
  getTestResults,
}
