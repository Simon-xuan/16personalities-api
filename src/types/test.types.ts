export interface QuestionOption {
  text: string
  value: number
}

export interface Question {
  id: string
  text: string
  options: QuestionOption[]
}

export interface Submission {
  id: string
  value: number
}

export enum Gender {
  Male = "Male",
  Female = "Female",
  Other = "Other",
}

export interface TestResult {
  niceName: string
  personality: string
  variant: string
  role: string
  strategy: string

  avatarSrc: string
  avatarAlt: string
  avatarSrcStatic: string
  traits: Trait[]
  profileUrl: string
  scores?: number[]
  type?: string
  percentages?: {
    energy: { trait: string; pct: number }
    mind: { trait: string; pct: number }
    nature: { trait: string; pct: number }
    tactics: { trait: string; pct: number }
    identity: { trait: string; pct: number }
  }
}

export interface Trait {
  key: string
  label: string
  color: string
  score: number
  pct: number
  trait: string
  link: string
  reverse: boolean
  titles: string[]
  description: string
  snippet: string
  imageAlt: string
  imageSrc: string
}
