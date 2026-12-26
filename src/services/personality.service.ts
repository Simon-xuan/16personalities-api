import { BASE_URL, routes } from "../config"
import {
  Gender,
  Question,
  QuestionOption,
  SessionData,
  Submission,
  TestResult,
  TraitsResponse,
} from "../types"
import { replaceMap } from "../utils/replaceMap"
import { createSession, SessionClient } from "../utils/session"
import { HttpError } from "../utils/httpError"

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

const getSession = async (session: SessionClient): Promise<SessionData> => {
  const res = await session.get(routes["api.session"])

  return res.data
}

const getTraits = async (
  session: SessionClient,
  headers: Record<string, string>
): Promise<TraitsResponse> => {
  const res = await session.post(routes["api.profile.traits"], {}, headers)

  return res.data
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

const getTestResults = async (
  submissionData: Submission[],
  gender: Gender
): Promise<TestResult> => {
  // One isolated upstream session per submission: no shared cookie jar.
  const session = createSession()

  // The current upstream flow (observed 2026-12-26) requires loading the
  // test page first for session cookies + CSRF token, then POSTing the
  // full question objects to /api/test-results. The old POST
  // /test-results endpoint now returns 405.
  const page = await session.get(`${BASE_URL}/free-personality-test`)
  const { questions: upstreamQuestions, csrfToken } = parseQuestionsPage(
    page.data
  )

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
  }

  const xsrfCookie = session.cookie("XSRF-TOKEN")
  const headers: Record<string, string> = {
    "x-requested-with": "XMLHttpRequest",
    referer: `${BASE_URL}/free-personality-test`,
    origin: BASE_URL,
  }
  if (csrfToken) headers["x-csrf-token"] = csrfToken
  if (xsrfCookie) {
    headers["x-xsrf-token"] = decodeURIComponent(xsrfCookie)
  }

  await session.post(routes["api.test-results"], payload, headers)

  const sess = await getSession(session)
  const traitsData = await getTraits(session, headers)

  return {
    avatarAlt: sess.user.avatarAlt,
    avatarSrc: sess.user.avatar,
    avatarSrcStatic: sess.user.avatarFull,
    personality: sess.user.personality,
    variant: sess.user.variant,
    niceName: sess.user.localized.niceType,
    profileUrl: sess.user.localized.profileUrl,
    traits: traitsData.traits,
    role: sess.user.role,
    strategy: sess.user.strategy,
  }
}

export default {
  getPersonalityTest,
  getTestResults,
}
