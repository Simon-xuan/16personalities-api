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
import { chromium } from "playwright-core"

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
}

// The upstream site rejects plain HTTP-client submissions with 403
// (observed 2026-12-26 from two datacenter IPs, while a real browser
// succeeds). So submission happens inside a real headless Chromium:
// load the test page, then POST from page context so the request
// carries a genuine browser TLS fingerprint and session cookies.
const submitViaBrowser = async (
  payload: unknown
): Promise<BrowserResult> => {
  const proxy =
    process.env.HTTPS_PROXY || process.env.https_proxy || undefined
  const browser = await chromium.launch({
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
    ],
  })
  try {
    const page = await browser.newPage({
      locale: "en-US",
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    })
    page.setDefaultTimeout(60000)
    await page.goto(`${BASE_URL}/free-personality-test`, {
      waitUntil: "domcontentloaded",
    })
    // Give page scripts a moment to settle session cookies.
    await page.waitForTimeout(1500)

    return await page.evaluate(async (payload) => {
      const csrf =
        document
          .querySelector('meta[name="csrf-token"]')
          ?.getAttribute("content") || ""
      const xsrf = document.cookie
        .split("; ")
        .find((c) => c.startsWith("XSRF-TOKEN="))
        ?.slice("XSRF-TOKEN=".length)
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
        "x-requested-with": "XMLHttpRequest",
      }
      if (csrf) headers["x-csrf-token"] = csrf
      if (xsrf) headers["x-xsrf-token"] = decodeURIComponent(xsrf)

      const submit = await fetch("/api/test-results", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
      const body = await submit.text()
      if (!submit.ok) {
        return { status: submit.status, body, session: null, traits: null }
      }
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
      return { status: submit.status, body, session, traits }
    }, payload)
  } finally {
    await browser.close().catch(() => undefined)
  }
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

  const payload = {
    questions,
    email: "",
    newsletter: false,
    gender: gender.toLowerCase(),
    reportChoice: "type",
  }

  const result = await enqueueSubmit(() => submitViaBrowser(payload))
  if (result.status >= 400 || !result.session?.user) {
    throw new HttpError(
      502,
      `Upstream submission failed with status ${result.status}`
    )
  }

  const user = result.session.user
  const traitsData = result.traits as TraitsResponse | null

  return {
    avatarAlt: user.avatarAlt ?? user.localized?.avatarAlt ?? "",
    avatarSrc: user.avatar ?? "",
    avatarSrcStatic: user.avatarFull ?? user.avatar ?? "",
    personality: user.personality ?? "",
    variant: user.variant ?? "",
    niceName: user.localized?.niceType ?? "",
    profileUrl: user.localized?.profileUrl ?? user.profileUrl ?? "",
    traits: traitsData?.traits ?? [],
    role: user.role ?? "",
    strategy: user.strategy ?? "",
    scores: user.scores ?? undefined,
  }
}

export default {
  getPersonalityTest,
  getTestResults,
}
