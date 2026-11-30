import type { IconName } from '@/components/ds/icon';

/**
 * story 5066 (K5) — the KIND icon of a card the server spread from a preset (services/chat_presets.py names the forms; the head tile of the card shows the icon). A form this build does not know (a newer server)
 * gets the default tile — never a missing card. The icons are the catalogue's own (the 30-card mock).
 */
export const PRESET_ICON: Record<string, IconName> = {
  progress_report: 'monitoring',
  status_report: 'fact_check',
  task_request: 'assignment',
  done_handoff: 'done_all',
  story_closed: 'assignment_turned_in',
  handoff: 'forward',
  standup: 'groups',
  decision_request: 'touch_app',
  decision_made: 'bookmark',
  pull_request: 'merge',
  ci_result: 'science',
  review_result: 'fact_check',
  deployment: 'rocket_launch',
  mutation_test: 'tune',
  metrics: 'monitoring',
  measurement: 'speed',
  comparison_table: 'table',
  chart: 'bar_chart',
  blocked: 'block',
  incident: 'warning',
  correction: 'edit_note',
  announcement: 'campaign',
  event: 'calendar_month',
};

export function presetIcon(preset: string | null | undefined): IconName | undefined {
  return preset && Object.prototype.hasOwnProperty.call(PRESET_ICON, preset) ? PRESET_ICON[preset] : undefined;
}
