export type LiveThemeMode = 'dark' | 'light';

export interface LiveThemeTokens {
  isDark: boolean;
  pageBg: string;
  sectionCard: string;
  subSurface: string;
  subSurfaceHover: string;
  inputBg: string;
  segmentedBg: string;
  border: string;
  divider: string;
  headingText: string;
  bodyText: string;
  mutedText: string;
  subtleText: string;
  positiveText: string;
  negativeText: string;
  warningText: string;
  accentText: string;
  accentButton: string;
  activeTab: string;
  inactiveTab: string;
  activeChip: string;
  inactiveChip: string;
  tableHeader: string;
  tableRowHover: string;
  barTrack: string;
  chartBg: string;
  chartText: string;
  chartGrid: string;
  chartBorder: string;
  modalOverlay: string;
  modalBg: string;
  badgeLive: string;
  badgeDelayed: string;
  badgeClosed: string;
  badgeHistorical: string;
}

export const LIVE_THEMES: Record<LiveThemeMode, LiveThemeTokens> = {
  dark: {
    isDark: true,
    pageBg: 'bg-[#080d1a] text-slate-100 border-slate-800/90',
    sectionCard: 'bg-slate-900/90 border-slate-800 text-slate-100',
    subSurface: 'bg-slate-950/80 border-slate-800',
    subSurfaceHover: 'hover:bg-slate-900/70 hover:border-slate-700',
    inputBg: 'bg-slate-950 border-slate-800 text-slate-100 placeholder:text-slate-500',
    segmentedBg: 'bg-slate-950 border-slate-800',
    border: 'border-slate-800',
    divider: 'divide-slate-800/70',
    headingText: 'text-slate-100',
    bodyText: 'text-slate-200',
    mutedText: 'text-slate-400',
    subtleText: 'text-slate-500',
    positiveText: 'text-emerald-400',
    negativeText: 'text-rose-400',
    warningText: 'text-amber-300',
    accentText: 'text-sky-400',
    accentButton: 'bg-blue-600 hover:bg-blue-500 text-white',
    activeTab: 'bg-blue-600 text-white',
    inactiveTab: 'text-slate-400 hover:text-slate-100 hover:bg-slate-900',
    activeChip: 'border-sky-500 bg-sky-950/60 text-sky-200 font-medium',
    inactiveChip: 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200',
    tableHeader: 'bg-slate-950 text-slate-400 border-slate-800',
    tableRowHover: 'hover:bg-slate-900/70',
    barTrack: 'bg-slate-800',
    chartBg: '#090d16',
    chartText: '#94a3b8',
    chartGrid: 'rgba(148, 163, 184, 0.08)',
    chartBorder: '#1e293b',
    modalOverlay: 'bg-slate-950/80',
    modalBg: 'bg-slate-900 border-slate-800 text-slate-100',
    badgeLive: 'text-emerald-400 border-emerald-800/80 bg-emerald-950/40',
    badgeDelayed: 'text-amber-300 border-amber-800/80 bg-amber-950/40',
    badgeClosed: 'text-sky-300 border-sky-800/80 bg-sky-950/40',
    badgeHistorical: 'text-slate-300 border-slate-700 bg-slate-900',
  },
  light: {
    isDark: false,
    pageBg: 'bg-slate-50 text-slate-900 border-slate-200',
    sectionCard: 'bg-white border-slate-200 text-slate-900',
    subSurface: 'bg-slate-50 border-slate-200',
    subSurfaceHover: 'hover:bg-slate-100 hover:border-slate-300',
    inputBg: 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400',
    segmentedBg: 'bg-slate-100 border-slate-200',
    border: 'border-slate-200',
    divider: 'divide-slate-200',
    headingText: 'text-slate-900',
    bodyText: 'text-slate-800',
    mutedText: 'text-slate-600',
    subtleText: 'text-slate-500',
    positiveText: 'text-emerald-700',
    negativeText: 'text-rose-700',
    warningText: 'text-amber-700',
    accentText: 'text-blue-700',
    accentButton: 'bg-blue-600 hover:bg-blue-700 text-white',
    activeTab: 'bg-blue-600 text-white',
    inactiveTab: 'text-slate-600 hover:text-slate-900 hover:bg-white',
    activeChip: 'border-blue-600 bg-blue-50 text-blue-700 font-medium',
    inactiveChip: 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:border-slate-300',
    tableHeader: 'bg-slate-50 text-slate-600 border-slate-200',
    tableRowHover: 'hover:bg-slate-50',
    barTrack: 'bg-slate-200',
    chartBg: '#ffffff',
    chartText: '#475569',
    chartGrid: 'rgba(15, 23, 42, 0.06)',
    chartBorder: '#cbd5e1',
    modalOverlay: 'bg-slate-900/50',
    modalBg: 'bg-white border-slate-200 text-slate-900',
    badgeLive: 'text-emerald-800 border-emerald-300 bg-emerald-50',
    badgeDelayed: 'text-amber-800 border-amber-300 bg-amber-50',
    badgeClosed: 'text-blue-800 border-blue-300 bg-blue-50',
    badgeHistorical: 'text-slate-700 border-slate-300 bg-slate-100',
  },
};
