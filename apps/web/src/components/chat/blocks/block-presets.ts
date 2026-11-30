import type { IconName } from '@/components/ds/icon';

/**
 * story 5066 (K5) — the KIND icon of a card the server spread from a preset (services/chat_presets.py names the forms; the head tile of the card shows the icon). A form this build does not know (a newer server)
 * gets the default tile — never a missing card. The icons are the catalogue's own (the 30-card mock).
 */
export const PRESET_ICON: Record<string, IconName> = {
  progress_report: 'monitoring',
  pull_request: 'merge',
  decision_request: 'touch_app',
};

export function presetIcon(preset: string | null | undefined): IconName | undefined {
  return preset && Object.prototype.hasOwnProperty.call(PRESET_ICON, preset) ? PRESET_ICON[preset] : undefined;
}
