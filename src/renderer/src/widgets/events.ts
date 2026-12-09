/** Fired on window when a widget reports an error, so the tutor hears about it with the card's result. */
export const WIDGET_ERROR_EVENT = 'anamnesis:widget-error'
export interface WidgetErrorDetail {
  title: string | null
  message: string
}

/** Fired on window when the learner runs a run block, so the tutor hears what they ran with the card's result. */
export const CODE_RUN_EVENT = 'anamnesis:code-run'
export type { LearnerRun as CodeRunDetail } from '@shared/codeRun'
