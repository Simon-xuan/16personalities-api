import { BASE_URL } from "../config"
import { HttpError } from "./httpError"

const defaultHeaders: Record<string, string> = {
  accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "accept-language": "en-US,en;q=0.9",
  "cache-control": "no-cache",
  pragma: "no-cache",
  "sec-ch-ua":
    '"Google Chrome";v="119", "Chromium";v="119", "Not?A_Brand";v="24"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Linux"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "same-origin",
  "sec-fetch-user": "?1",
  "sec-gpc": "1",
  "upgrade-insecure-requests": "1",
}

export interface SessionResponse<T = any> {
  status: number
  data: T
}

export interface SessionClient {
  get<T = any>(pathOrUrl: string): Promise<SessionResponse<T>>
  post<T = any>(
    pathOrUrl: string,
    body: unknown,
    extraHeaders?: Record<string, string>
  ): Promise<SessionResponse<T>>
  cookie(name: string): string | undefined
}

/**
 * Create an isolated upstream session backed by Node's native fetch.
 *
 * Each incoming request gets its own cookie store, so concurrent
 * submissions can never read each other's 16Personalities session or
 * results. Native fetch also honours HTTP(S)_PROXY environment variables
 * on Node >= 24 (NODE_USE_ENV_PROXY), which matters on networks where
 * direct egress is blocked; the previous axios-based client could not
 * traverse such proxies.
 */
export const createSession = (): SessionClient => {
  const cookies = new Map<string, string>()

  const request = async <T>(
    method: "GET" | "POST",
    pathOrUrl: string,
    body?: unknown,
    extraHeaders?: Record<string, string>
  ): Promise<SessionResponse<T>> => {
    const url = new URL(pathOrUrl, BASE_URL)

    const headers: Record<string, string> = { ...defaultHeaders, ...extraHeaders }
    if (cookies.size > 0) {
      headers.cookie = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ")
    }

    let payload: string | undefined
    if (body !== undefined) {
      headers["content-type"] = "application/json"
      payload = JSON.stringify(body)
    }

    const res = await fetch(url, {
      method,
      headers,
      body: payload,
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    })

    for (const setCookie of res.headers.getSetCookie()) {
      const pair = setCookie.split(";", 1)[0]
      const eq = pair.indexOf("=")
      if (eq > 0) {
        cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
      }
    }

    const text = await res.text()
    let data: unknown = text
    const contentType = res.headers.get("content-type") ?? ""
    if (contentType.includes("application/json") && text.length > 0) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }

    if (!res.ok) {
      throw new HttpError(
        502,
        `Upstream request failed with status ${res.status}`
      )
    }

    return { status: res.status, data: data as T }
  }

  return {
    get: (pathOrUrl) => request("GET", pathOrUrl),
    post: (pathOrUrl, body, extraHeaders) =>
      request("POST", pathOrUrl, body, extraHeaders),
    cookie: (name) => cookies.get(name),
  }
}

export default createSession
