// the story's own status word style (one place, read by the work list AND by the second computer's / phone's stories screen — the same words look the same):
// done = done colour · in review = stronger than the rest (the UI-3 rule for «other attention» is ink, not a warning colour) · the rest neutral (`text-ds-ink-3` where it is used)
export const STORY_STATUS_STYLE: Record<string, string> = {
  done: 'font-semibold text-ds-done',
  'in-review': 'font-semibold text-ds-ink-2',
};
