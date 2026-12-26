import chalk from "chalk"
import { z } from "zod"

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "staging", "test"])
      .default("development"),

    // Bind to loopback by default. Exposing this service publicly turns it
    // into an open proxy against 16personalities.com.
    HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().default(5000),
    CORS_ORIGIN: z.string().optional(),
  })

export type Env = z.infer<typeof envSchema>

const result = envSchema.safeParse(process.env)
if (!result.success) {
  console.error(
    chalk.red("Invalid environment variables Please check your .env file:")
  )
  console.error(
    chalk.red(
      result.error.errors
        .flatMap(
          (e) => `${chalk.redBright(`[${e.path?.join("][")}]`)}: ${e.message}`
        )
        .join("\n")
    )
  )

  process.exit(1)
}

export default result.data
