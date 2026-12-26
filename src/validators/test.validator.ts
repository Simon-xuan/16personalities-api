import { z } from "zod"

const submission = z.object({
  answers: z
    .array(
      z.object({
        id: z.string().min(1).max(512),
        value: z.number().int().min(-3).max(3),
      })
    )
    .length(60),
  gender: z.enum(["Male", "Female", "Other"]),
})

export default {
  submission,
}
