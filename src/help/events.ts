export const OPEN_HELP_EVENT = 'eleclyra:open-help';

/** Opens the user guide from anywhere (needs <HelpHost /> mounted). */
export function openHelp(sectionId?: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_HELP_EVENT, { detail: sectionId }));
}
