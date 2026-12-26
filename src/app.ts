import express, { Request, Response, NextFunction } from "express"
import cors from "cors"
import routes from "./routes"
import env from "./env"
import { HttpError } from "./utils/httpError"

const app = express()

app.disable("x-powered-by")

// CORS is off unless an explicit origin is configured. This service is
// meant to be called locally, not embedded by arbitrary websites.
if (env.CORS_ORIGIN) {
  app.use(cors({ origin: env.CORS_ORIGIN }))
}

app.use(express.json({ limit: "32kb" }))
app.use(express.urlencoded({ extended: false, limit: "32kb" }))

// Simple in-memory rate limit: enough for a private, local deployment.
// Put a real gateway in front if this is ever exposed publicly.
const WINDOW_MS = 60_000
const MAX_REQUESTS_PER_WINDOW = 30
const hits = new Map<string, { count: number; resetAt: number }>()

app.use((req: Request, res: Response, next: NextFunction) => {
  const now = Date.now()
  const key = req.ip ?? "unknown"
  const entry = hits.get(key)

  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return next()
  }

  entry.count += 1
  if (entry.count > MAX_REQUESTS_PER_WINDOW) {
    return res.status(429).json({ message: "Too Many Requests" })
  }

  return next()
})

app.use("/api", routes)

app.use((err: HttpError, req: Request, res: Response, next: NextFunction) => {
  res.status(err.status || 500).json({
    message: err.message,
  })
})

app.listen(env.PORT, env.HOST, () => {
  console.log(`Server running on http://${env.HOST}:${env.PORT}`)
})

export default app
