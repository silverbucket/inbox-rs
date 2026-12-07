export const SECTION_IDS = [
  'appearance',
  'account',
  'links',
  'calendars',
  'notifications',
  'columns',
  'tags',
  'data',
  'apps',
  'about',
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export interface SettingsSection {
  id: SectionId;
  title: string;
  icon:
    | 'palette'
    | 'link'
    | 'calendar'
    | 'bell'
    | 'database'
    | 'apps'
    | 'user'
    | 'columns'
    | 'tag'
    | 'info';
  wide?: boolean;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'appearance', title: 'Appearance', icon: 'palette', wide: true },
  { id: 'account', title: 'Account', icon: 'user' },
  { id: 'links', title: 'Link previews', icon: 'link' },
  { id: 'calendars', title: 'Calendars', icon: 'calendar' },
  { id: 'notifications', title: 'Notifications', icon: 'bell' },
  { id: 'columns', title: 'Boards', icon: 'columns', wide: true },
  { id: 'tags', title: 'Tags', icon: 'tag' },
  { id: 'data', title: 'Your data', icon: 'database' },
  { id: 'apps', title: 'Capture tools', icon: 'apps' },
  { id: 'about', title: 'About', icon: 'info' },
];
